// Picks the environment and loads its settings file. Imported before anything that reads process.env.
// It comes from --env=<name>, then APP_ENV, and is production otherwise.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

// Each environment has its own file, database, port, sign-in cookie and backup folder, so they can never mix.
export const ENVIRONMENTS = {
  production: { file: '.env', db: 'vardan_audiology', port: 4100, setup: 'npm run setup' },
  staging: { file: '.env.staging', db: 'vardan_audiology_staging', port: 4102, setup: 'npm run setup:staging' },
  development: { file: '.env.development', db: 'vardan_audiology_dev', port: 4101, setup: 'npm run setup:dev' },
  // The free online copy. Its database name comes from the provider, so it has no usual value.
  demo: { file: '.env.demo', db: '', port: 4103, setup: 'npm run setup:demo' },
};

export const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const asked = process.argv.find((a) => a.startsWith('--env='))?.slice(6);
export const APP_ENV = asked || process.env.APP_ENV || 'production';
if (!Object.hasOwn(ENVIRONMENTS, APP_ENV)) {
  console.error(`Unknown environment "${APP_ENV}". Use one of: ${Object.keys(ENVIRONMENTS).join(', ')}.`);
  process.exit(1);
}
export const ENV = ENVIRONMENTS[APP_ENV];
export const ENV_FILE = path.join(SERVER_DIR, ENV.file);
export const IS_PRODUCTION = APP_ENV === 'production';
// Vercel sets this. There are no lasting files, no Chrome and no hourly jobs there.
export const HOSTED = !!process.env.VERCEL;
process.env.APP_ENV = APP_ENV; // passed on to anything this program starts
dotenv.config({ path: ENV_FILE });
