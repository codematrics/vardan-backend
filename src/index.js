import fs from 'node:fs';
import path from 'node:path';
import { createApp } from './app.js';
import { startBackups } from './backup.js';
import { CLIENT_DIST } from './db.js';
import { APP_ENV, ENV } from './env.js';
import { createDatabase } from './schema.js';

const serveClient = process.argv.includes('--serve-client');
const port = Number(process.env.PORT || ENV.port);
const host = process.env.HOST || '127.0.0.1';
process.env.WEB_URL ||= serveClient ? `http://127.0.0.1:${port}` : 'http://localhost:5173';

if (!process.env.JWT_SECRET) {
  console.error(`Run "${ENV.setup}" first.`);
  process.exit(1);
}
if (serveClient && !fs.existsSync(path.join(CLIENT_DIST, 'index.html'))) {
  console.error(`No built client in ${CLIENT_DIST}. Run "npm run build" in the client folder, or set CLIENT_DIST in ${ENV.file}.`);
  process.exit(1);
}
try {
  await createDatabase();
} catch (err) {
  console.error(`Could not reach the database: ${err.message}\nCheck that MySQL is running and that ${ENV.file} is right.`);
  process.exit(1);
}
startBackups();
createApp({ serveClient }).listen(port, host, (err) => {
  if (err) { console.error(err.message); process.exit(1); }
  console.log(serveClient ? `Vardan Audiology (${APP_ENV}): http://localhost:${port}` : `API (${APP_ENV}) on port ${port}`);
});
