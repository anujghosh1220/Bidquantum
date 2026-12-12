#!/usr/bin/env node
// Applies supabase/migrations/*.sql to the Supabase database, in order.
// Tracks applied files in schema_migrations. Safe to re-run.
//
// Usage:
//   node scripts/migrate.js --status     # list applied/pending (read-only)
//   node scripts/migrate.js --dry-run    # show what would run, no writes
//   node scripts/migrate.js --yes        # actually apply migrations
//
// Real migrations REQUIRE --yes. Unknown arguments are rejected.

const fs = require('fs');
const path = require('path');

try { require('dotenv').config({ path: path.join(__dirname, '..', '.env') }); } catch (_) {}

const MIGRATIONS_DIR = path.join(__dirname, '..', '..', 'supabase', 'migrations');

const { getPool, isConfigured } = require('../config/db');

// Pure argument parser — exported for tests. Never touches the DB.
const parseArgs = (argv) => {
  const args = argv.slice(2);
  const known = new Set(['--status', '--dry-run', '--yes']);
  const unknown = args.filter((a) => !known.has(a));
  if (unknown.length) {
    return { error: `Unknown argument(s): ${unknown.join(', ')}` };
  }
  const status = args.includes('--status');
  const dryRun = args.includes('--dry-run');
  const yes = args.includes('--yes');
  if ([status, dryRun, yes].filter(Boolean).length > 1) {
    return { error: 'Choose only one of --status, --dry-run, --yes' };
  }
  if (!status && !dryRun && !yes) {
    return { error: 'Refusing to migrate without an explicit flag. Use --status, --dry-run, or --yes.' };
  }
  return { mode: status ? 'status' : dryRun ? 'dry-run' : 'apply' };
};

const listMigrationFiles = () =>
  fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();

const main = async () => {
  const parsed = parseArgs(process.argv);
  if (parsed.error) {
    console.error(parsed.error);
    console.error('Usage: node scripts/migrate.js --status | --dry-run | --yes');
    process.exit(1);
  }

  if (!isConfigured()) {
    console.error('SUPABASE_DB_URL (or SUPABASE_DB_URL_DIRECT) is required.');
    process.exit(1);
  }

  const client = await getPool().connect();
  try {
    // Ensure the tracking table exists (idempotent, safe for --status too).
    await client.query(`
      create table if not exists public.schema_migrations (
        name       text primary key,
        applied_at timestamptz not null default now()
      )
    `);
    const { rows } = await client.query('select name, applied_at from public.schema_migrations order by name');
    const applied = new Map(rows.map((r) => [r.name, r.applied_at]));
    const files = listMigrationFiles();
    const pending = files.filter((f) => !applied.has(f));

    if (parsed.mode === 'status') {
      console.log('Applied migrations:');
      for (const f of files) {
        console.log(applied.has(f) ? `  [x] ${f}  (${applied.get(f)})` : `  [ ] ${f}  (pending)`);
      }
      return;
    }

    if (!pending.length) {
      console.log('Nothing to migrate — all files already applied.');
      return;
    }

    if (parsed.mode === 'dry-run') {
      console.log('DRY RUN — would apply:');
      for (const f of pending) {
        const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8');
        console.log(`  ${f}  (${sql.split('\n').length} lines)`);
      }
      console.log('No changes were written. Re-run with --yes to apply.');
      return;
    }

    for (const file of pending) {
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      console.log(`> applying ${file} ...`);
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('insert into public.schema_migrations (name) values ($1)', [file]);
        await client.query('COMMIT');
        console.log(`  done`);
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }
    console.log('Migrations complete.');
  } finally {
    client.release();
    await getPool().end().catch(() => {});
  }
};

if (require.main === module) {
  main().catch((err) => {
    console.error('Migration failed:', err.message);
    process.exit(1);
  });
}

module.exports = { parseArgs, listMigrationFiles };
