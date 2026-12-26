#!/usr/bin/env node
/**
 * How many accounts still sign in with a password that was handed out to many people?
 * Read only. Prints counts by role, never a password or an email.
 *
 *   CHECK_PASSWORDS='first,second' DATABASE_URL=... node scripts/count-shared-passwords.js
 *
 * Give the passwords to look for in CHECK_PASSWORDS (comma separated). The company's
 * own default password (Company Settings) and 'default' are always looked for too.
 */
const bcrypt = require('bcryptjs');
const { Pool } = require('pg');

(async () => {
  if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1, options: '-c default_transaction_read_only=on' });
  const company = (await pool.query('SELECT default_password FROM training_provider LIMIT 1')).rows[0];
  const words = [...new Set([...(process.env.CHECK_PASSWORDS || '').split(','), company && company.default_password, 'default']
    .map((w) => String(w || '').trim()).filter(Boolean))];
  const users = (await pool.query(
    `SELECT u.password_hash, u.password,
            COALESCE((SELECT string_agg(r.role::text, '+' ORDER BY r.role::text) FROM user_role_map r WHERE r.user_id = u.id), 'no role') AS roles
       FROM app_user u
      WHERE u.account_status = 'active' AND (u.password_hash LIKE '$2%' OR u.password IS NOT NULL)`
  )).rows;
  await pool.end();
  const shared = {};
  let readable = 0;
  for (const u of users) {
    if (u.password) readable += 1;
    for (const w of words) {
      if (u.password_hash && u.password_hash.startsWith('$2') && (await bcrypt.compare(w, u.password_hash))) {
        shared[u.roles] = (shared[u.roles] || 0) + 1;
        break;
      }
    }
  }
  console.log(`Active accounts with a password: ${users.length}`);
  console.log(`Accounts whose password is also kept as readable text (old column): ${readable}`);
  console.log(`Accounts still on one of the ${words.length} shared passwords, by role:`);
  console.table(shared);
})().catch((e) => { console.error(e.message); process.exit(1); });
