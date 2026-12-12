const { Pool } = require('pg');

// Supabase PostgreSQL connection layer.
// Connection string comes from SUPABASE_DB_URL (pooler) or SUPABASE_DB_URL_DIRECT (direct).
// Never expose this to the frontend — server side only.

const connectionString = process.env.SUPABASE_DB_URL ||
                         process.env.SUPABASE_DB_URL_DIRECT;

let pool = null;

const getPool = () => {
  if (!connectionString) {
    throw new Error('SUPABASE_DB_URL is not configured');
  }
  if (!pool) {
    pool = new Pool({
      connectionString,
      // Supabase uses standard PostgreSQL SSL; pg uses sslmode in the URL.
      // Keep max small for serverless (Vercel) where each instance gets its own pool.
      max: Number(process.env.PG_POOL_MAX || 5),
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 10000
    });
    pool.on('error', (err) => console.error('PG pool error:', err));
  }
  return pool;
};

// True when a database URL is configured (used to degrade gracefully in tests).
const isConfigured = () => Boolean(connectionString);

// Run a parameterized query. Returns { rows }.
const query = async (text, params) => {
  const result = await getPool().query(text, params);
  return result.rows;
};

// Run fn(client) inside a transaction; commits on success, rolls back on throw.
const transaction = async (fn) => {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
};

module.exports = { getPool, isConfigured, query, transaction };
