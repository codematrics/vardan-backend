import path from 'node:path';
import mysql from 'mysql2/promise';
import { ENV, SERVER_DIR } from './env.js';

export const DB_NAME = process.env.DB_NAME || ENV.db;
// Where "npm start" finds the built client: beside this folder, unless CLIENT_DIST says otherwise.
export const CLIENT_DIST = path.resolve(SERVER_DIR, process.env.CLIENT_DIST || '../client/dist');
export const connection = () => ({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  charset: 'utf8mb4',
  // DB_SSL: "true" checks the server's certificate; "no-verify" encrypts without checking (self-signed ones).
  ssl: { true: {}, 'no-verify': { rejectUnauthorized: false } }[process.env.DB_SSL],
  dateStrings: true,
  decimalNumbers: true,
});

export const pool = mysql.createPool({ ...connection(), database: DB_NAME, connectionLimit: Number(process.env.DB_CONNECTIONS || 10) });

// Free databases allow only a few connections, and a paused Vercel function cannot close its own.
// So MySQL drops them after a minute, and one that has rested for half of that is not used again.
const REST_SECONDS = 60;
const lastUsed = new WeakMap();
pool.on('connection', (raw) => raw.query(`SET SESSION wait_timeout = ${REST_SECONDS}`));
export async function connect() {
  for (;;) {
    const conn = await pool.getConnection();
    if (Date.now() - (lastUsed.get(conn.connection) ?? Date.now()) < REST_SECONDS * 500) return conn;
    conn.destroy();
  }
}
export function release(conn) {
  lastUsed.set(conn.connection, Date.now());
  conn.release();
}

export async function query(sql, params = [], conn) {
  const own = conn ?? await connect();
  try {
    const [rows] = await own.query(sql, params);
    return rows;
  } finally {
    if (!conn) release(own);
  }
}
export const one = async (sql, params, conn) => (await query(sql, params, conn))[0];

export async function transaction(work) {
  const conn = await connect();
  try {
    await conn.beginTransaction();
    const result = await work(conn);
    await conn.commit();
    return result;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    release(conn);
  }
}

// Hands out the next number of a series. The row lock stops two people getting the same one.
export async function nextNumber(name, conn) {
  const row = await one('SELECT next_no FROM counters WHERE name = ? FOR UPDATE', [name], conn);
  await query('UPDATE counters SET next_no = next_no + 1 WHERE name = ?', [name], conn);
  return row.next_no;
}

// The clinic's date, also when the server itself runs on UTC. "sv-SE" writes dates as YYYY-MM-DD.
export const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: process.env.CLINIC_TIMEZONE || 'Asia/Kolkata' });
