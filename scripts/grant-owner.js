'use strict';
/*
 * Bind the owner role to one account id.
 *
 *   DATABASE_URL=... node scripts/grant-owner.js <email|id>
 *
 * Run it once, after the owner has signed up on the site. It prints the account id;
 * set that id as OWNER_USER_ID on the service so the role is re-asserted on every login.
 */
const { Pool } = require('pg');

const target = (process.argv[2] || '').trim();
if (!target) {
  console.error('usage: node scripts/grant-owner.js <email|id>');
  process.exit(1);
}
if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set');
  process.exit(1);
}

const url = process.env.DATABASE_URL;
const pool = new Pool({
  connectionString: url,
  ssl: /localhost|127\.0\.0\.1/.test(url) ? undefined : { rejectUnauthorized: false }
});

(async () => {
  const byId = /^\d+$/.test(target) ? Number(target) : null;
  const r = await pool.query(
    'SELECT id, email, display_name, role, created_at, last_seen FROM users WHERE email = $1 OR id = $2',
    [target.toLowerCase(), byId]
  );
  if (!r.rowCount) {
    console.error('no account matches ' + target + ' — the owner has to sign up on the site first');
    process.exit(2);
  }
  const u = r.rows[0];
  if (u.role === 'owner') {
    console.log('already owner: id=' + u.id + ' ' + u.email);
  } else {
    await pool.query("UPDATE users SET role='owner' WHERE id=$1", [u.id]);
    console.log('granted owner: id=' + u.id + ' ' + u.email + ' (was ' + u.role + ')');
  }
  const others = await pool.query("SELECT count(*)::int AS n FROM users WHERE role='owner' AND id<>$1", [u.id]);
  if (others.rows[0].n > 0) {
    console.log('WARNING: ' + others.rows[0].n + ' other account(s) still hold the owner role');
  }
  console.log('set OWNER_USER_ID=' + u.id + ' on the service so the role is re-asserted at every login');
  await pool.end();
})().catch((e) => { console.error(e.message); process.exit(1); });
