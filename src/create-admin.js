// Makes the first admin account from the command line, so that nobody else can claim an online copy.
import crypto from 'node:crypto';
import { hash } from './auth.js';
import { one, pool, query } from './db.js';
import { APP_ENV } from './env.js';

if (await one('SELECT id FROM users LIMIT 1')) {
  console.error(`There is already an account in ${APP_ENV}.`);
  process.exitCode = 1;
} else {
  const password = crypto.randomBytes(9).toString('base64url');
  await query('INSERT INTO users SET ?', [{ username: 'admin', name: 'Demo Admin', role: 'admin', password_hash: await hash(password) }]);
  console.log(`Admin account for ${APP_ENV}:\n  user name: admin\n  password:  ${password}\nIt is not shown again. Change it in Settings > My password.`);
}
await pool.end();
