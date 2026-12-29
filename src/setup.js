import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { APP_ENV, ENV, ENV_FILE, SERVER_DIR } from './env.js';

if (!fs.existsSync(ENV_FILE)) {
  const put = (text, name, value) => text.replace(new RegExp(`^${name}=.*$`, 'm'), `${name}=${value}`);
  let text = fs.readFileSync(path.join(SERVER_DIR, '.env.example'), 'utf8');
  text = put(text, 'JWT_SECRET', crypto.randomBytes(48).toString('hex'));
  text = put(text, 'DB_NAME', ENV.db);
  text = put(text, 'PORT', ENV.port);
  fs.writeFileSync(ENV_FILE, text);
  console.log(`Created ${ENV.file}`);
  (await import('dotenv')).default.config({ path: ENV_FILE });
}
const { createDatabase } = await import('./schema.js');
const { pool, DB_NAME } = await import('./db.js');
try {
  await createDatabase();
  console.log(`Database "${DB_NAME}" is ready for ${APP_ENV}.`);
} catch (err) {
  console.error(`Could not set up the database: ${err.message}\nCheck that MySQL is running and that the DB_ values in ${ENV.file} are right.`);
  process.exitCode = 1;
}
await pool.end();
