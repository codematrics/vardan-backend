import mysql from 'mysql2/promise';
import { connection, DB_NAME } from './db.js';

const TABLES = [
  `CREATE TABLE IF NOT EXISTS users (
    id INT AUTO_INCREMENT PRIMARY KEY,
    username VARCHAR(60) NOT NULL UNIQUE,
    name VARCHAR(120) NOT NULL,
    password_hash VARCHAR(100) NOT NULL,
    role ENUM('admin','audiologist','reception') NOT NULL,
    active TINYINT(1) NOT NULL DEFAULT 1,
    token_version INT NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS settings (name VARCHAR(40) PRIMARY KEY, value LONGTEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS counters (name VARCHAR(20) PRIMARY KEY, next_no INT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS price_items (
    id INT AUTO_INCREMENT PRIMARY KEY, sort INT NOT NULL, name VARCHAR(200) NOT NULL, hsn VARCHAR(20) NOT NULL DEFAULT '',
    price DECIMAL(12,2) NOT NULL DEFAULT 0, gst DECIMAL(5,2) NOT NULL DEFAULT 0, ask_aid TINYINT(1) NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS saved_lines (
    id INT AUTO_INCREMENT PRIMARY KEY, kind ENUM('doctor','recommendation','document') NOT NULL,
    sort INT NOT NULL, text VARCHAR(255) NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS patients (
    id INT AUTO_INCREMENT PRIMARY KEY, no INT NOT NULL UNIQUE, name VARCHAR(160) NOT NULL, age INT NOT NULL,
    sex ENUM('Male','Female','Other') NOT NULL, mobile VARCHAR(20) NOT NULL DEFAULT '', reg_date DATE NOT NULL,
    referred_by VARCHAR(160) NOT NULL DEFAULT '', address VARCHAR(400) NOT NULL DEFAULT '', consent_date DATE NOT NULL,
    INDEX (name), INDEX (mobile), INDEX (reg_date))`,
  `CREATE TABLE IF NOT EXISTS tests (
    id INT AUTO_INCREMENT PRIMARY KEY, no INT NOT NULL UNIQUE, patient_id INT NOT NULL, test_date DATE NOT NULL,
    age INT NOT NULL, complaint TEXT NOT NULL, reliability VARCHAR(20) NOT NULL DEFAULT '', notes TEXT NOT NULL,
    thresholds LONGTEXT NOT NULL, evaluation TEXT NOT NULL, tuning TEXT NOT NULL, interpretation TEXT NOT NULL,
    recommendations TEXT NOT NULL, documents TEXT NOT NULL, INDEX (test_date),
    FOREIGN KEY (patient_id) REFERENCES patients(id) ON DELETE CASCADE)`,
  `CREATE TABLE IF NOT EXISTS bills (
    id INT AUTO_INCREMENT PRIMARY KEY, no INT NOT NULL UNIQUE, patient_id INT NOT NULL, test_id INT NULL,
    bill_date DATE NOT NULL, discount DECIMAL(12,2) NOT NULL DEFAULT 0, total DECIMAL(12,2) NOT NULL, note VARCHAR(500) NOT NULL DEFAULT '',
    INDEX (bill_date),
    FOREIGN KEY (patient_id) REFERENCES patients(id) ON DELETE CASCADE,
    FOREIGN KEY (test_id) REFERENCES tests(id) ON DELETE SET NULL)`,
  `CREATE TABLE IF NOT EXISTS bill_items (
    id INT AUTO_INCREMENT PRIMARY KEY, bill_id INT NOT NULL, sort INT NOT NULL, name VARCHAR(200) NOT NULL,
    hsn VARCHAR(20) NOT NULL DEFAULT '', qty DECIMAL(10,2) NOT NULL, rate DECIMAL(12,2) NOT NULL, gst DECIMAL(5,2) NOT NULL,
    is_aid TINYINT(1) NOT NULL DEFAULT 0, brand VARCHAR(100) NOT NULL DEFAULT '', model VARCHAR(100) NOT NULL DEFAULT '',
    serial_no VARCHAR(100) NOT NULL DEFAULT '', warranty_till DATE NULL,
    FOREIGN KEY (bill_id) REFERENCES bills(id) ON DELETE CASCADE)`,
  `CREATE TABLE IF NOT EXISTS payments (
    id INT AUTO_INCREMENT PRIMARY KEY, bill_id INT NOT NULL, pay_date DATE NOT NULL,
    mode ENUM('Cash','UPI','Card') NOT NULL, amount DECIMAL(12,2) NOT NULL, INDEX (pay_date),
    FOREIGN KEY (bill_id) REFERENCES bills(id) ON DELETE CASCADE)`,
];

const CLINIC = {
  name: 'VARDAN Speech & Hearing Research Institute',
  tagline: 'Listen The Whisper',
  mobile: '8421361089',
  address: 'Sunil Computerized Clinical Lab, Navshakti Complex, Near UCO Bank, Jamner Road, Bhusawal, Maharashtra',
  gstin: '',
  billPrint: 'two',
  audiologist: 'Ravishankar Prasad',
  qualification: 'Audiologist and Speech Therapist',
  crr: 'A45175',
  logo: '/logo.png',
  signature: '',
  logoHasName: true,
};
const PRICES = [
  ['Pure Tone Audiometry', '9993', 0, 0], ['Speech Audiometry', '9993', 0, 0],
  ['Impedance Audiometry (Tympanometry + Reflex)', '9993', 0, 0], ['OAE', '9993', 0, 0], ['BERA', '9993', 0, 0],
  ['Hearing Aid Trial', '9993', 0, 0], ['Hearing Aid', '90214000', 0, 1], ['Ear Mould', '90219010', 18, 0],
  ['Hearing Aid Repair', '9987', 18, 0], ['Batteries', '8506', 18, 0], ['Speech Therapy Session', '9993', 0, 0],
];
const LINES = {
  recommendation: ['Hearing aid trial advised', 'Referred to ENT', 'Review after 3 months', 'Impedance audiometry advised', 'Avoid exposure to loud noise'],
  document: ['Pure tone audiogram', 'Speech audiometry', 'Impedance audiometry (tympanogram and reflexes)', 'OAE report', 'BERA report'],
};

// Safe to run again: it only adds what is missing.
export async function createDatabase() {
  const conn = await mysql.createConnection(connection());
  try {
    await conn.query(`CREATE DATABASE IF NOT EXISTS \`${DB_NAME.replaceAll('`', '')}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    await conn.query(`USE \`${DB_NAME.replaceAll('`', '')}\``);
    for (const sql of TABLES) await conn.query(`${sql} ENGINE=InnoDB`);
    const [done] = await conn.query("SELECT 1 FROM settings WHERE name = 'clinic'");
    if (done.length) return;
    await conn.beginTransaction();
    await conn.query("INSERT INTO counters (name, next_no) VALUES ('patient', 1), ('test', 1), ('bill', 1)");
    await conn.query('INSERT INTO price_items (sort, name, hsn, gst, ask_aid) VALUES ?', [PRICES.map((p, i) => [i, ...p])]);
    await conn.query('INSERT INTO saved_lines (kind, sort, text) VALUES ?',
      [Object.entries(LINES).flatMap(([kind, list]) => list.map((t, i) => [kind, i, t]))]);
    await conn.query("INSERT INTO settings (name, value) VALUES ('clinic', ?)", [JSON.stringify(CLINIC)]);
    await conn.commit();
  } finally {
    await conn.end();
  }
}
