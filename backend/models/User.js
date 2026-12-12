const { query } = require('../config/db');
const { serializeProfile } = require('../lib/serialize');

const PROFILE_COLS = `id, legacy_id, username, email, city, phone, profile_picture,
  is_admin, role, verification_status, verified_at, stripe_account_id,
  seller_status, is_demo, created_at, updated_at`;
// Never select password_hash for API responses.

class User {
  static async upsertProfile({ id, username, email, city, phone, profilePicture, isAdmin, role, verificationStatus }) {
    const rows = await query(
      `insert into public.profiles (id, username, email, city, phone, profile_picture,
         is_admin, role, verification_status)
       values ($1,$2,$3,$4,$5,$6, coalesce($7,false), coalesce($8,'user'), coalesce($9,'none'))
       on conflict (id) do update set
         username = excluded.username,
         email = excluded.email,
         city = coalesce(excluded.city, profiles.city),
         phone = coalesce(excluded.phone, profiles.phone),
         profile_picture = coalesce(excluded.profile_picture, profiles.profile_picture),
         is_admin = case when $7::boolean is not null then excluded.is_admin else profiles.is_admin end,
         role = case when $8::text is not null then excluded.role else profiles.role end,
         verification_status = case when $9::text is not null then excluded.verification_status else profiles.verification_status end
       returning ${PROFILE_COLS}`,
      [id, username, email, city ?? null, phone ?? null, profilePicture ?? null,
       isAdmin ?? null, role ?? null, verificationStatus ?? null]
    );
    return serializeProfile(rows[0]);
  }

  static async findById(id) {
    const rows = await query(`select ${PROFILE_COLS} from public.profiles where id = $1 limit 1`, [id]);
    return rows[0] ? serializeProfile(rows[0]) : null;
  }

  static async findByEmail(email) {
    const rows = await query(`select ${PROFILE_COLS} from public.profiles where lower(email) = lower($1) limit 1`, [email]);
    return rows[0] ? serializeProfile(rows[0]) : null;
  }

  static async findByUsername(username) {
    const rows = await query(
      `select id from public.profiles where lower(username) = lower($1) limit 1`,
      [username]
    );
    return rows[0] || null;
  }

  // Auth-only lookup: includes the password hash.
  static async findAuthByEmail(email) {
    const rows = await query(
      `select ${PROFILE_COLS}, password_hash, email_verified_at from public.profiles
       where lower(email) = lower($1) limit 1`,
      [email]
    );
    return rows[0] || null;
  }

  static async findAll() {
    const rows = await query(`select ${PROFILE_COLS} from public.profiles order by created_at desc`);
    return rows.map(serializeProfile);
  }

  static async updateProfile(id, updateData) {
    const { username, city, phone, profilePicture } = updateData;
    const sets = [];
    const params = [id];
    const push = (col, val) => { params.push(val); sets.push(`${col} = $${params.length}`); };
    if (username !== undefined) push('username', username);
    if (city !== undefined) push('city', city);
    if (phone !== undefined) push('phone', phone);
    if (profilePicture !== undefined) push('profile_picture', profilePicture);
    if (!sets.length) return true;
    await query(`update public.profiles set ${sets.join(', ')} where id = $1`, params);
    return true;
  }

  static async updatePrivileged(id, fields) {
    const allowed = ['is_admin', 'role', 'verification_status', 'verified_at',
      'stripe_account_id', 'seller_status', 'password_hash', 'email_verified_at'];
    const sets = [];
    const params = [id];
    for (const [k, v] of Object.entries(fields)) {
      if (!allowed.includes(k)) continue;
      params.push(v);
      sets.push(`${k} = $${params.length}`);
    }
    if (!sets.length) return;
    await query(`update public.profiles set ${sets.join(', ')} where id = $1`, params);
  }

  static async createAuthUser({ username, email, passwordHash, city, phone }) {
    const rows = await query(
      `insert into public.profiles (username, email, password_hash, city, phone, email_verified_at)
       values ($1,$2,$3,$4,$5, now())
       returning ${PROFILE_COLS}`,
      [username, email, passwordHash, city ?? null, phone ?? null]
    );
    return serializeProfile(rows[0]);
  }

  static async delete(id) {
    await query(`delete from public.profiles where id = $1`, [id]);
    return true;
  }
}

module.exports = User;
