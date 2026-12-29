import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { DB_NAME } from '../src/db.js';

const dir = import.meta.dirname;
const env = { ...process.env, DB_NAME: `${DB_NAME}_test` };
process.exit(spawnSync(process.execPath, ['--test', path.join(dir, 'rules.test.js'), path.join(dir, 'api.test.js')], { stdio: 'inherit', env }).status ?? 1);
