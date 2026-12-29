import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { connect, query, release, today, transaction } from './db.js';
import { APP_ENV, HOSTED, IS_PRODUCTION, SERVER_DIR } from './env.js';
import { HttpError } from './auth.js';

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);
export const BACKUP_DIR = process.env.BACKUP_DIR || path.join(SERVER_DIR, 'data', IS_PRODUCTION ? 'backups' : `backups-${APP_ENV}`);
const KEEP = 30;
const DAILY = /^vardan-\d{4}-\d{2}-\d{2}\.json\.gz$/;
// Parents come before children. Staff accounts are left out, so a restore cannot lock anybody out.
const TABLES = ['settings', 'counters', 'price_items', 'saved_lines', 'patients', 'tests', 'bills', 'bill_items', 'payments'];

export async function makeBackup() {
  const conn = await connect();
  try {
    await conn.query('START TRANSACTION WITH CONSISTENT SNAPSHOT');
    const tables = {};
    for (const t of TABLES) tables[t] = await query(`SELECT * FROM ${t}`, [], conn);
    await conn.commit();
    return await gzip(JSON.stringify({ app: 'vardan-audiology', version: 1, date: today(), tables }));
  } finally {
    release(conn);
  }
}

async function writeSafely(dir, name, data) {
  await fs.mkdir(dir, { recursive: true });
  const target = path.join(dir, name);
  await fs.writeFile(`${target}.tmp`, data);
  await fs.rename(`${target}.tmp`, target);
}

export async function saveBackup(name = `vardan-${today()}.json.gz`) {
  if (HOSTED) throw new HttpError(400, 'This online copy cannot keep backup files. Save a backup to your PC instead.');
  const data = await makeBackup();
  await writeSafely(BACKUP_DIR, name, data);
  const old = (await fs.readdir(BACKUP_DIR)).filter((f) => DAILY.test(f)).sort().slice(0, -KEEP);
  await Promise.all(old.map((f) => fs.unlink(path.join(BACKUP_DIR, f))));
  let copyError = null;
  if (process.env.BACKUP_COPY_DIR) {
    try { await writeSafely(process.env.BACKUP_COPY_DIR, name, data); } catch (err) { copyError = err.message; }
  }
  return { name, copyError };
}

export async function backupStatus() {
  const files = (await fs.readdir(BACKUP_DIR).catch(() => [])).filter((f) => DAILY.test(f)).sort();
  const last = files.at(-1);
  return {
    folder: BACKUP_DIR, copyFolder: process.env.BACKUP_COPY_DIR || null, count: files.length,
    last: last ? (await fs.stat(path.join(BACKUP_DIR, last))).mtime : null,
  };
}

export async function restoreBackup(buffer) {
  // The present data could not be saved first, so a wrong restore could not be undone.
  if (HOSTED) throw new HttpError(400, 'Restoring is not available in this online copy.');
  let data;
  try {
    data = JSON.parse(await gunzip(buffer, { maxOutputLength: 1024 ** 3 }));
  } catch {
    throw new HttpError(400, 'This file is not a readable backup.');
  }
  if (data?.app !== 'vardan-audiology' || data.version !== 1 || !TABLES.every((t) => Array.isArray(data.tables?.[t]))) {
    throw new HttpError(400, 'This file is not a Vardan backup.');
  }
  // What is in the database now is kept first, so a wrong restore can be undone.
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  await saveBackup(`before-restore-${stamp}.json.gz`);
  await transaction(async (conn) => {
    for (const t of [...TABLES].reverse()) await query(`DELETE FROM ${t}`, [], conn);
    for (const t of TABLES) {
      const columns = (await query(`SHOW COLUMNS FROM ${t}`, [], conn)).map((c) => c.Field);
      const rows = data.tables[t];
      if (!rows.length) continue;
      const used = columns.filter((c) => c in rows[0]);
      for (let i = 0; i < rows.length; i += 200) {
        await query(`INSERT INTO ${t} (${used.map((c) => `\`${c}\``).join(',')}) VALUES ?`,
          [rows.slice(i, i + 200).map((r) => used.map((c) => r[c]))], conn);
      }
    }
  });
}

export function startBackups() {
  const run = () => saveBackup().then(
    (r) => r.copyError && console.error('Second backup copy failed:', r.copyError),
    (err) => console.error('Backup failed:', err.message));
  run();
  setInterval(run, 3600 * 1000).unref();
}
