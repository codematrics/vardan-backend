import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import mysql from 'mysql2/promise';

export const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({ path: path.join(SERVER_DIR, '.env') });

export const DB_NAME = process.env.DB_NAME || 'vardan_audiology';
// Where "npm start" finds the built client: beside this folder, unless CLIENT_DIST says otherwise.
export const CLIENT_DIST = path.resolve(SERVER_DIR, process.env.CLIENT_DIST || '../client/dist');
export const connection = () => ({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  charset: 'utf8mb4',
  dateStrings: true,
  decimalNumbers: true,
});

export const pool = mysql.createPool({ ...connection(), database: DB_NAME, connectionLimit: 10 });

export async function query(sql, params = [], conn = pool) {
  const [rows] = await conn.query(sql, params);
  return rows;
}
export const one = async (sql, params, conn) => (await query(sql, params, conn))[0];

export async function transaction(work) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await work(conn);
    await conn.commit();
    return result;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

// Hands out the next number of a series. The row lock stops two people getting the same one.
export async function nextNumber(name, conn) {
  const row = await one('SELECT next_no FROM counters WHERE name = ? FOR UPDATE', [name], conn);
  await query('UPDATE counters SET next_no = next_no + 1 WHERE name = ?', [name], conn);
  return row.next_no;
}

export function today() {
  const d = new Date();
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
}
