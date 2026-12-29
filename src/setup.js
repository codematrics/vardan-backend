import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envFile = path.join(dir, '.env');
if (!fs.existsSync(envFile)) {
  const secret = crypto.randomBytes(48).toString('hex');
  fs.writeFileSync(envFile, fs.readFileSync(path.join(dir, '.env.example'), 'utf8').replace(/^JWT_SECRET=.*$/m, `JWT_SECRET=${secret}`));
  console.log('Created .env');
}
const { createDatabase } = await import('./schema.js');
const { pool, DB_NAME } = await import('./db.js');
try {
  await createDatabase();
  console.log(`Database "${DB_NAME}" is ready.`);
} catch (err) {
  console.error(`Could not set up the database: ${err.message}\nCheck that MySQL is running and that the DB_ values in .env are right.`);
  process.exitCode = 1;
}
await pool.end();
