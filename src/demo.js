// Made-up patients, tests and bills for trying out the app.
//   npm run demo          adds them (development; demo:staging for staging, never production)
//   npm run demo:remove   takes them out again
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { earSummary, suggestInterpretation } from '../shared/audiology.js';
import { computeBill } from '../shared/billing.js';
import { saveBackup } from './backup.js';
import { APP_ENV, IS_PRODUCTION } from './env.js';
import { one, pool, query, today, transaction } from './db.js';

const PATIENTS = 300;
const DAYS = 500; // how far back the records go
const SERIES = ['patient', 'test', 'bill'];

const NAMES = {
  Male: ['Ramesh', 'Suresh', 'Anil', 'Vijay', 'Prakash', 'Ganesh', 'Mahesh', 'Rahul', 'Sachin', 'Imran', 'Ashok', 'Nitin', 'Kiran', 'Deepak', 'Yusuf'],
  Female: ['Sunita', 'Anita', 'Kavita', 'Rekha', 'Meena', 'Asha', 'Pooja', 'Shabana', 'Vandana', 'Lata', 'Usha', 'Nisha', 'Jyoti', 'Farida', 'Mangala'],
};
const SURNAMES = ['Patil', 'Chaudhari', 'Mahajan', 'Kulkarni', 'Joshi', 'Shaikh', 'Pawar', 'Deshmukh', 'Sonawane', 'Bhole', 'Khan', 'Wagh', 'Jain', 'Tadvi', 'Borse'];
const TOWNS = ['Bhusawal', 'Jalgaon', 'Raver', 'Yawal', 'Bodwad', 'Muktainagar', 'Jamner', 'Varangaon'];
const DOCTORS = ['Dr. Demo One (ENT)', 'Dr. Demo Two (ENT)', 'Dr. Demo Three (Physician)', 'Dr. Demo Four (Paediatrician)', 'Self', ''];
const AIDS = [['Phonak', 'Demo P30', 38000], ['Signia', 'Demo S1', 27500], ['Oticon', 'Demo R2', 52000], ['ReSound', 'Demo K4', 45000], ['Widex', 'Demo M50', 61000]];

// Always gives the same series, so every run makes the same kind of data.
function randomFrom(seed) {
  let s = seed;
  const next = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const between = (a, b) => a + Math.floor(next() * (b - a + 1));
  return { next, between, chance: (p) => next() < p, pick: (list) => list[between(0, list.length - 1)] };
}
const shift = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 864e5).toISOString().slice(0, 10);

function makeEar(r, kind) {
  const [base, slope, gap] = {
    normal: [r.between(1, 3) * 5, 0, 0], sloping: [r.between(5, 9) * 5, 8, 5], conductive: [r.between(7, 10) * 5, 0, 30],
    mixed: [r.between(12, 15) * 5, 4, 25], profound: [100, 5, 0],
  }[kind];
  const air = {};
  const bone = {};
  [250, 500, 1000, 2000, 4000, 8000].forEach((f, i) => {
    const v = Math.min(120, base + Math.round((slope * i) / 5) * 5 + r.between(-1, 1) * 5);
    air[f] = { v, m: false, nr: v >= 115 };
    if (f < 500 || f > 4000) return;
    bone[f] = kind === 'profound' ? { v: 70, m: false, nr: true } : { v: Math.max(-5, v - gap), m: gap > 10, nr: false };
  });
  return { air, bone };
}

function makeTest(r, age) {
  const kind = r.pick(['normal', 'sloping', 'sloping', 'sloping', 'conductive', 'mixed', 'profound']);
  const other = r.chance(0.7) ? kind : 'normal';
  const [R, L] = [makeEar(r, kind), makeEar(r, other)];
  const thresholds = { RAC: R.air, RBC: R.bone, LAC: L.air, LBC: L.bone };
  const both = (fn) => ({ R: fn(earSummary(thresholds, 'R'), kind), L: fn(earSummary(thresholds, 'L'), other) });
  const middleEar = (k) => k === 'conductive' || k === 'mixed';
  const loss = kind !== 'normal';
  return {
    loss, age,
    row: {
      age, reliability: r.pick(['Good', 'Good', 'Good', 'Fair', 'Poor']), notes: 'Demo record',
      complaint: loss ? r.pick(['Difficulty hearing in noise', 'Reduced hearing for 2 years', 'Ringing sound in the ears', 'Asks others to repeat', 'Ear discharge and reduced hearing']) : r.pick(['Routine hearing check', 'Ear fullness for one week']),
      thresholds: JSON.stringify(thresholds),
      evaluation: JSON.stringify({
        pta: { R: '', L: '' }, srt: both((s) => String(Math.round(s.ac / 5) * 5)), sds: both((s, k) => (k === 'profound' ? 'CNT' : String(k === 'normal' || k === 'conductive' ? 96 : 76))),
        ucl: both(() => '110'), mcl: both((s) => String(Math.min(105, Math.round(s.ac / 5) * 5 + 30))),
      }),
      tuning: JSON.stringify({
        rinne: both((s, k) => (middleEar(k) ? '-ve' : '+ve')), weber: kind === other ? 'Central' : middleEar(kind) ? 'Right' : loss ? 'Left' : 'Central',
        otoscopy: both((s, k) => (middleEar(k) ? 'Dull tympanic membrane' : 'Normal')), tymp: both((s, k) => (middleEar(k) ? 'Type B' : 'Type A')),
      }),
      interpretation: suggestInterpretation(thresholds),
      recommendations: { normal: 'Avoid exposure to loud noise', conductive: 'Referred to ENT\nReview after 3 months', mixed: 'Referred to ENT\nHearing aid trial advised' }[kind] ?? 'Hearing aid trial advised\nReview after 3 months',
      documents: JSON.stringify(['Pure tone audiogram']),
    },
  };
}

const item = (name, hsn, qty, rate, gst = 0, more = {}) => ({ name, hsn, qty, rate, gst, is_aid: 0, brand: '', model: '', serial_no: '', warranty_till: null, ...more });
function makeBill(r, date, items, day) {
  const subtotal = computeBill({ items }).subtotal;
  const discount = r.chance(0.2) ? Math.round(subtotal * 0.05) : 0;
  const { total } = computeBill({ items, discount });
  const payments = [];
  const pay = (amount, on) => payments.push({ pay_date: on, mode: r.pick(['Cash', 'Cash', 'UPI', 'UPI', 'Card']), amount });
  if (total < 5000) {
    if (r.chance(0.92)) pay(total, date); // the rest have not paid yet
  } else {
    const first = Math.round((total * r.pick([1, 1, 0.5, 0.4])) / 100) * 100;
    pay(Math.min(first, total), date);
    const later = shift(date, r.between(10, 40));
    const left = computeBill({ items, discount, payments }).balance;
    if (left > 0 && later <= day && r.chance(0.5)) pay(left, later);
  }
  return { row: { bill_date: date, discount, total, note: '' }, items, payments };
}

// Builds everything in memory first: patients, each with tests and bills in date order.
function makeRecords(day) {
  const r = randomFrom(2026);
  const ages = Array.from({ length: PATIENTS }, (_, i) => (i < 8 ? 0 : Math.floor(DAYS * r.next() ** 1.6))).sort((a, b) => b - a);
  let serial = 1000;
  return ages.map((daysAgo, i) => {
    const sex = r.pick(['Male', 'Female']);
    const date = shift(day, -daysAgo);
    const age = r.chance(0.15) ? r.between(4, 17) : r.between(25, 86);
    const patient = {
      name: `${r.pick(NAMES[sex])} ${r.pick(SURNAMES)}`, age, sex, reg_date: date, consent_date: date,
      mobile: r.chance(0.06) ? '' : `55500${String(10000 + i * 7)}`, // numbers starting with 5 belong to no Indian mobile
      referred_by: r.pick(DOCTORS), address: `Demo address, ${r.pick(TOWNS)}`,
    };
    const visits = [];
    const dates = [date];
    if (daysAgo > 90 && r.chance(0.3)) dates.push(shift(date, r.between(60, 90)));
    if (r.chance(0.07)) dates.length = 0; // registered only
    for (const [n, on] of dates.entries()) {
      const test = makeTest(r, age);
      const items = [item('Pure Tone Audiometry', '9993', 1, 500)];
      if (r.chance(0.4)) items.push(item('Speech Audiometry', '9993', 1, 400));
      if (r.chance(0.3)) items.push(item('Impedance Audiometry (Tympanometry + Reflex)', '9993', 1, 600));
      const bills = [makeBill(r, on, items, day)];
      if (n === 0 && test.loss && r.chance(0.35)) {
        const sold = shift(on, Math.min(daysAgo, r.between(0, 7)));
        const [brand, model, rate] = r.pick(AIDS);
        const aids = Array.from({ length: r.pick([1, 1, 2]) }, () => item('Hearing Aid', '90214000', 1, rate, 0, {
          is_aid: 1, brand, model, serial_no: `DEMO-${++serial}`, warranty_till: shift(sold, r.pick([365, 365, 730])),
        }));
        if (r.chance(0.5)) aids.push(item('Ear Mould', '90219010', aids.length, 750, 18));
        if (r.chance(0.4)) aids.push(item('Batteries', '8506', 2, 250, 18));
        bills.push(makeBill(r, sold, aids, day));
      }
      visits.push({ date: on, test, bills });
    }
    return { patient, visits };
  });
}

const readDemo = async (conn) => {
  const row = await one("SELECT value FROM settings WHERE name = 'demo' FOR UPDATE", [], conn);
  return row && JSON.parse(row.value);
};
const readCounters = async (conn) => Object.fromEntries((await query('SELECT * FROM counters FOR UPDATE', [], conn)).map((c) => [c.name, c.next_no]));

export async function addDemo() {
  const records = makeRecords(today());
  return transaction(async (conn) => {
    const before = await readCounters(conn);
    if (await readDemo(conn)) throw new Error('The demo data is already there. Run "npm run demo:remove" first.');
    const next = { ...before };
    // Many rows at a time, because an online database takes a moment to answer each request.
    const insert = async (table, rows) => {
      const columns = Object.keys(rows[0]);
      for (let i = 0; i < rows.length; i += 200) {
        await query(`INSERT INTO ${table} (${columns.join(', ')}) VALUES ?`, [rows.slice(i, i + 200).map((r) => columns.map((c) => r[c]))], conn);
      }
    };
    // Gives each row the id it got, found by its number.
    const insertNumbered = async (table, rows) => {
      await insert(table, rows);
      const made = await query(`SELECT id, no FROM ${table} WHERE no BETWEEN ? AND ?`, [rows[0].no, rows.at(-1).no], conn);
      const ids = new Map(made.map((m) => [m.no, m.id]));
      return rows.map((r) => ids.get(r.no));
    };
    const tests = [];
    const bills = [];
    const patients = records.map((r) => ({ ...r.patient, no: next.patient++ }));
    const patientIds = await insertNumbered('patients', patients);
    const added = patients.map((p, i) => [patientIds[i], p.no, p.name]);
    records.forEach(({ visits }, i) => {
      for (const v of visits) {
        const test = { date: v.date, row: { ...v.test.row, test_date: v.date, patient_id: patientIds[i] } };
        tests.push(test);
        for (const b of v.bills) bills.push({ ...b, patient_id: patientIds[i], test });
      }
    });
    // Numbers follow the dates, as they would in a real register.
    tests.sort((a, b) => a.date.localeCompare(b.date));
    const testIds = await insertNumbered('tests', tests.map((t) => ({ ...t.row, no: next.test++ })));
    tests.forEach((t, i) => { t.id = testIds[i]; });
    bills.sort((x, y) => x.row.bill_date.localeCompare(y.row.bill_date));
    const billIds = await insertNumbered('bills', bills.map((b) => ({ ...b.row, no: next.bill++, patient_id: b.patient_id, test_id: b.test.id })));
    await insert('bill_items', bills.flatMap((b, i) => b.items.map((x, sort) => ({ ...x, bill_id: billIds[i], sort }))));
    await insert('payments', bills.flatMap((b, i) => b.payments.map((p) => ({ ...p, bill_id: billIds[i] }))));
    for (const name of SERIES) await query('UPDATE counters SET next_no = ? WHERE name = ?', [next[name], name], conn);
    await insert('settings', [{ name: 'demo', value: JSON.stringify({ patients: added, before, after: next }) }]);
    return { patients: added.length, tests: tests.length, bills: bills.length };
  });
}

// Deletes only the patients that addDemo made (with their tests and bills).
export async function removeDemo() {
  const backup = await saveBackup(`before-demo-remove-${new Date().toISOString().replace(/[:.]/g, '-')}.json.gz`);
  return transaction(async (conn) => {
    const now = await readCounters(conn);
    const demo = await readDemo(conn);
    if (!demo) throw new Error('There is no demo data to remove.');
    let patients = 0;
    for (let i = 0; i < demo.patients.length; i += 100) {
      patients += (await query('DELETE FROM patients WHERE (id, no, name) IN (?)', [demo.patients.slice(i, i + 100)], conn)).affectedRows;
    }
    // A series goes back to where it was only if nothing real was numbered after the demo.
    for (const name of SERIES) {
      const { top } = await one(`SELECT COALESCE(MAX(no), 0) AS top FROM ${name}s`, [], conn);
      if (now[name] === demo.after[name] && top < demo.before[name]) await query('UPDATE counters SET next_no = ? WHERE name = ?', [demo.before[name], name], conn);
    }
    await query("DELETE FROM settings WHERE name = 'demo'", [], conn);
    return { patients, backup: backup.name };
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.includes('remove')) {
      const r = await removeDemo();
      console.log(`Removed ${r.patients} ${APP_ENV} demo patients with their tests and bills. A backup from just before is in ${r.backup}.`);
    } else if (IS_PRODUCTION) {
      throw new Error('Demo data is not for production.');
    } else {
      const r = await addDemo();
      console.log(`Added ${r.patients} demo patients, ${r.tests} tests and ${r.bills} bills to ${APP_ENV}.`);
    }
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
  await pool.end();
}
