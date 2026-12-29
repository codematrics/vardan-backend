import path from 'node:path';
import cookieParser from 'cookie-parser';
import express from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { cleanThresholds, resultLine } from '../shared/audiology.js';
import { computeBill, PAYMENT_MODES } from '../shared/billing.js';
import { allow, checkPassword, COOKIE, currentUser, hash, HttpError, matches, requireUser, startSession } from './auth.js';
import { backupStatus, makeBackup, restoreBackup, saveBackup } from './backup.js';
import { CLIENT_DIST, nextNumber, one, query, today, transaction } from './db.js';
import { APP_ENV, HOSTED } from './env.js';
import { makePdf } from './pdf.js';
import { billList, LISTS, makeExcel, patientList, patientPage } from './records.js';

const ADMIN = allow('admin');
const CLINICAL = allow('admin', 'audiologist');
// Compared when the user name is unknown, so both cases take the same time.
const NOBODY = await hash('no such user');
const PAGE_SIZE = 25; // the same as in src/ui.jsx in the client
const ROLES = ['admin', 'audiologist', 'reception'];

// ---- Reading and checking what the browser sends ----
const bad = (message) => { throw new HttpError(400, message); };
const text = (v, max, label, required = false) => {
  const s = v == null ? '' : String(v).trim();
  if (required && !s) bad(`${label} is required.`);
  if (s.length > max) bad(`${label} is too long.`);
  return s;
};
const date = (v, label) => {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(v ?? '') ? new Date(`${v}T00:00:00Z`) : null;
  if (!d || Number.isNaN(+d) || d.toISOString().slice(0, 10) !== v) bad(`${label} is not a valid date.`);
  return v;
};
const number = (v, min, max, label) => {
  const n = Number(v === '' || v == null ? NaN : v);
  if (!Number.isFinite(n) || n < min || n > max) bad(`${label} must be between ${min} and ${max}.`);
  return n;
};
const whole = (v, min, max, label) => {
  const n = number(v, min, max, label);
  return Number.isInteger(n) ? n : bad(`${label} must be a whole number.`);
};
const oneOf = (v, list, label) => (list.includes(v) ? v : bad(`Choose ${label}.`));
const list = (v, max, label) => (Array.isArray(v) && v.length <= max ? v : bad(`${label} is not valid.`));
const found = (row, label) => row ?? (() => { throw new HttpError(404, `${label} was not found.`); })();
const idOf = (req) => whole(req.params.id, 1, 2 ** 31 - 1, 'The record number');

const readClinic = async () => JSON.parse((await one("SELECT value FROM settings WHERE name = 'clinic'")).value);

function patientInput(b) {
  if (!b.consent) bad("The patient's consent is needed before saving.");
  return {
    name: text(b.name, 160, 'Name', true), age: whole(b.age, 0, 120, 'Age'), sex: oneOf(b.sex, ['Male', 'Female', 'Other'], 'the sex'),
    mobile: /^[+\d\s-]*$/.test(b.mobile ?? '') ? text(b.mobile, 20, 'Mobile') : bad('Mobile can have only digits.'),
    reg_date: date(b.reg_date, 'Registration date'), referred_by: text(b.referred_by, 160, 'Referred by'), address: text(b.address, 400, 'Address'),
  };
}

const pair = (v, max, label) => ({ R: text(v?.R, max, label), L: text(v?.L, max, label) });
function testInput(b) {
  const evaluation = {};
  for (const k of ['pta', 'srt', 'sds', 'ucl', 'mcl']) evaluation[k] = pair(b.evaluation?.[k], 20, k.toUpperCase());
  const t = b.tuning ?? {};
  return {
    test_date: date(b.test_date, 'Test date'), age: whole(b.age, 0, 120, 'Age at test'),
    complaint: text(b.complaint, 2000, 'Chief complaint'), reliability: oneOf(b.reliability ?? '', ['', 'Good', 'Fair', 'Poor'], 'the reliability'),
    notes: text(b.notes, 2000, 'Test notes'), thresholds: JSON.stringify(cleanThresholds(b.thresholds)), evaluation: JSON.stringify(evaluation),
    tuning: JSON.stringify({ rinne: pair(t.rinne, 20, 'Rinne'), weber: text(t.weber, 20, 'Weber'), otoscopy: pair(t.otoscopy, 200, 'Otoscopy'), tymp: pair(t.tymp, 20, 'Tympanometry') }),
    interpretation: text(b.interpretation, 4000, 'Interpretation'), recommendations: text(b.recommendations, 4000, 'Recommendations'),
    documents: JSON.stringify(list(b.documents ?? [], 40, 'Documents').map((d) => text(d, 255, 'Document', true))),
  };
}
const openTest = (t) => ({ ...t, ...Object.fromEntries(['thresholds', 'evaluation', 'tuning', 'documents'].map((k) => [k, JSON.parse(t[k])])) });

function billInput(b) {
  const items = list(b.items, 100, 'The item list').map((i) => ({
    name: text(i.name, 200, 'Item', true), hsn: text(i.hsn, 20, 'HSN/SAC'), qty: number(i.qty, 0.01, 100000, 'Quantity'),
    rate: number(i.rate, 0, 1e8, 'Rate'), gst: number(i.gst || 0, 0, 100, 'GST %'), is_aid: i.is_aid ? 1 : 0,
    brand: i.is_aid ? text(i.brand, 100, 'Brand') : '', model: i.is_aid ? text(i.model, 100, 'Model') : '',
    serial_no: i.is_aid ? text(i.serial_no, 100, 'Serial No.') : '',
    warranty_till: i.is_aid && i.warranty_till ? date(i.warranty_till, 'Warranty date') : null,
  }));
  if (!items.length) bad('Add at least one item.');
  const payments = list(b.payments ?? [], 100, 'The payment list').filter((p) => Number(p.amount) !== 0).map((p) => ({
    pay_date: date(p.pay_date, 'Payment date'), mode: oneOf(p.mode, PAYMENT_MODES, 'how it was paid'), amount: number(p.amount, 0.01, 1e9, 'Payment'),
  }));
  const discount = number(b.discount || 0, 0, 1e9, 'Discount');
  const sums = computeBill({ items, discount, payments });
  if (discount > sums.subtotal) bad('The discount is more than the subtotal.');
  if (sums.total > 9e9) bad('The bill total is too large.');
  if (sums.balance < 0) bad('The payments are more than the bill total.');
  return { items, payments, bill: { bill_date: date(b.bill_date, 'Bill date'), discount: sums.discount, total: sums.total, note: text(b.note, 500, 'Note') } };
}
async function writeBillLines(conn, id, items, payments) {
  await query('DELETE FROM bill_items WHERE bill_id = ?', [id], conn);
  await query('DELETE FROM payments WHERE bill_id = ?', [id], conn);
  for (const [sort, i] of items.entries()) await query('INSERT INTO bill_items SET ?', [{ ...i, bill_id: id, sort }], conn);
  for (const p of payments) await query('INSERT INTO payments SET ?', [{ ...p, bill_id: id }], conn);
}

const loadPatient = async (id) => found(await one('SELECT * FROM patients WHERE id = ?', [id]), 'The patient');
const loadTest = async (id) => openTest(found(await one('SELECT * FROM tests WHERE id = ?', [id]), 'The test'));
async function loadBill(id) {
  const bill = found(await one('SELECT b.*, t.no AS test_no, t.test_date FROM bills b LEFT JOIN tests t ON t.id = b.test_id WHERE b.id = ?', [id]), 'The bill');
  bill.items = await query('SELECT * FROM bill_items WHERE bill_id = ? ORDER BY sort', [id]);
  bill.payments = await query('SELECT * FROM payments WHERE bill_id = ? ORDER BY id', [id]);
  return bill;
}

export function createApp({ serveClient = false } = {}) {
  const app = express();
  app.disable('x-powered-by');
  if (HOSTED) app.set('trust proxy', 1);
  app.use(helmet({
    contentSecurityPolicy: { useDefaults: false, directives: {
      defaultSrc: ["'self'"], imgSrc: ["'self'", 'data:'], styleSrc: ["'self'", "'unsafe-inline'"], objectSrc: ["'none'"], frameAncestors: ["'none'"], baseUri: ["'self'"],
    } },
    strictTransportSecurity: process.env.COOKIE_SECURE === 'true',
  }));
  app.use(cookieParser());
  app.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  app.use('/api', express.json({ limit: '5mb' }));

  // ---- Signing in ----
  const slowDown = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, skipSuccessfulRequests: true, message: { error: 'Too many tries. Wait 15 minutes.' } });
  const hasUsers = async () => !!(await one('SELECT id FROM users LIMIT 1'));
  const publicUser = (u) => u && { id: u.id, username: u.username, name: u.name, role: u.role };

  app.get('/api/session', async (req, res) => {
    const user = await currentUser(req);
    res.json({ env: APP_ENV, hosted: HOSTED, user: publicUser(user) ?? null, needsSetup: !user && !(await hasUsers()), clinic: user ? await readClinic() : null });
  });
  app.post('/api/first-user', slowDown, async (req, res) => {
    const b = req.body ?? {};
    const user = { username: text(b.username, 60, 'User name', true).toLowerCase(), name: text(b.name, 120, 'Name', true), role: 'admin', password_hash: await hash(checkPassword(b.password)) };
    const id = await transaction(async (conn) => {
      await one("SELECT name FROM settings WHERE name = 'clinic' FOR UPDATE", [], conn); // one first user only
      if (await one('SELECT id FROM users LIMIT 1', [], conn)) throw new HttpError(409, 'An account already exists. Please sign in.');
      return (await query('INSERT INTO users SET ?', [user], conn)).insertId;
    });
    startSession(res, { id, token_version: 0 });
    res.json({ ok: true });
  });
  app.post('/api/login', slowDown, async (req, res) => {
    const user = await one('SELECT * FROM users WHERE username = ? AND active = 1', [String(req.body?.username ?? '').trim().toLowerCase()]);
    const ok = await matches(String(req.body?.password ?? ''), user?.password_hash ?? NOBODY);
    if (!user || !ok) throw new HttpError(401, 'The user name or password is wrong.');
    startSession(res, user);
    res.json({ ok: true });
  });
  app.post('/api/logout', (req, res) => { res.clearCookie(COOKIE); res.json({ ok: true }); });

  app.use('/api', requireUser);

  app.post('/api/password', slowDown, async (req, res) => {
    const user = await one('SELECT * FROM users WHERE id = ?', [req.user.id]);
    if (!(await matches(String(req.body?.current ?? ''), user.password_hash))) bad('The current password is wrong.');
    await query('UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?', [await hash(checkPassword(req.body.password)), user.id]);
    startSession(res, { ...user, token_version: user.token_version + 1 });
    res.json({ ok: true });
  });

  // ---- Staff accounts ----
  app.get('/api/users', ADMIN, async (req, res) => res.json(await query('SELECT id, username, name, role, active FROM users ORDER BY id')));
  app.post('/api/users', ADMIN, async (req, res) => {
    const b = req.body ?? {};
    const user = { username: text(b.username, 60, 'User name', true).toLowerCase(), name: text(b.name, 120, 'Name', true), role: oneOf(b.role, ROLES, 'a role'), password_hash: await hash(checkPassword(b.password)) };
    try {
      res.json({ id: (await query('INSERT INTO users SET ?', [user])).insertId });
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') throw new HttpError(409, 'That user name is already used.');
      throw err;
    }
  });
  app.put('/api/users/:id', ADMIN, async (req, res) => {
    const id = idOf(req);
    const b = req.body ?? {};
    const change = { name: text(b.name, 120, 'Name', true), role: oneOf(b.role, ROLES, 'a role'), active: b.active ? 1 : 0 };
    if (id === req.user.id && (change.role !== 'admin' || !change.active)) bad('You cannot remove your own admin access.');
    if (b.password) change.password_hash = await hash(checkPassword(b.password));
    found(await one('SELECT id FROM users WHERE id = ?', [id]), 'The user');
    // Raising the version signs the person out everywhere; keep the admin's own session.
    await query(`UPDATE users SET ? ${id === req.user.id ? '' : ', token_version = token_version + 1'} WHERE id = ?`, [change, id]);
    res.json({ ok: true });
  });

  // ---- Settings ----
  app.get('/api/settings', async (req, res) => {
    const lines = { doctor: [], recommendation: [], document: [] };
    for (const l of await query('SELECT kind, text FROM saved_lines ORDER BY sort')) lines[l.kind].push(l.text);
    res.json({
      clinic: await readClinic(), lines, prices: await query('SELECT name, hsn, price, gst, ask_aid FROM price_items ORDER BY sort'),
      counters: Object.fromEntries((await query('SELECT * FROM counters')).map((c) => [c.name, c.next_no])),
    });
  });
  const image = (v, label) => {
    if (!v || v === '/logo.png') return v || '';
    if (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(v)) bad(`${label} must be a PNG, JPG or WebP picture.`);
    return v.length <= 2_800_000 ? v : bad(`${label} must be smaller than 2 MB.`);
  };
  app.put('/api/settings/clinic', ADMIN, async (req, res) => {
    const b = req.body ?? {};
    const clinic = {
      name: text(b.name, 200, 'Clinic name', true), tagline: text(b.tagline, 200, 'Tagline'), mobile: text(b.mobile, 40, 'Mobile'),
      address: text(b.address, 400, 'Address'), gstin: text(b.gstin, 15, 'GSTIN').toUpperCase(), billPrint: oneOf(b.billPrint, ['two', 'one'], 'the bill printing'),
      audiologist: text(b.audiologist, 120, 'Audiologist name'), qualification: text(b.qualification, 200, 'Qualification'), crr: text(b.crr, 40, 'CRR number'),
      logo: image(b.logo, 'The logo'), signature: image(b.signature, 'The signature'), logoHasName: !!b.logoHasName,
    };
    if (clinic.gstin && !/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/.test(clinic.gstin)) bad('The GSTIN does not look right.');
    await query("UPDATE settings SET value = ? WHERE name = 'clinic'", [JSON.stringify(clinic)]);
    res.json({ ok: true });
  });
  app.put('/api/settings/prices', ADMIN, async (req, res) => {
    const rows = list(req.body, 300, 'The price list').map((p, i) => [i, text(p.name, 200, 'Service or item', true), text(p.hsn, 20, 'HSN/SAC'),
      number(p.price || 0, 0, 1e8, 'Price'), number(p.gst || 0, 0, 100, 'GST %'), p.ask_aid ? 1 : 0]);
    await transaction(async (conn) => {
      await query('DELETE FROM price_items', [], conn);
      if (rows.length) await query('INSERT INTO price_items (sort, name, hsn, price, gst, ask_aid) VALUES ?', [rows], conn);
    });
    res.json({ ok: true });
  });
  app.put('/api/settings/lines', ADMIN, async (req, res) => {
    const rows = ['doctor', 'recommendation', 'document'].flatMap((kind) =>
      list(req.body?.[kind], 300, 'The list').filter((t) => String(t).trim()).map((t, i) => [kind, i, text(t, 160, 'A line')]));
    await transaction(async (conn) => {
      await query('DELETE FROM saved_lines', [], conn);
      if (rows.length) await query('INSERT INTO saved_lines (kind, sort, text) VALUES ?', [rows], conn);
    });
    res.json({ ok: true });
  });
  app.put('/api/settings/counters', ADMIN, async (req, res) => {
    await transaction(async (conn) => {
      for (const name of ['patient', 'test', 'bill']) {
        const next = whole(req.body?.[name], 1, 1e9, 'The next number');
        await one('SELECT next_no FROM counters WHERE name = ? FOR UPDATE', [name], conn);
        const { top } = await one(`SELECT COALESCE(MAX(no), 0) AS top FROM ${name}s`, [], conn);
        if (next <= top) bad(`The next ${name} number must be more than ${top}, which is already used.`);
        await query('UPDATE counters SET next_no = ? WHERE name = ?', [next, name], conn);
      }
    });
    res.json({ ok: true });
  });

  // ---- Dashboard and patients ----
  app.get('/api/dashboard', async (req, res) => {
    const day = today();
    res.json({
      date: day, tests: (await one('SELECT COUNT(*) AS n FROM tests WHERE test_date = ?', [day])).n,
      collected: (await one('SELECT COALESCE(SUM(amount), 0) AS n FROM payments WHERE pay_date = ?', [day])).n,
      recent: await patientList({}, 10),
    });
  });
  app.get('/api/patients', async (req, res) => {
    res.json(await patientPage({ q: req.query.q }, whole(req.query.page ?? 1, 1, 1e6, 'The page'), PAGE_SIZE));
  });
  app.post('/api/patients', async (req, res) => {
    const p = { ...patientInput(req.body ?? {}), consent_date: today() };
    res.json(await transaction(async (conn) => {
      p.no = await nextNumber('patient', conn);
      return { id: (await query('INSERT INTO patients SET ?', [p], conn)).insertId, no: p.no };
    }));
  });
  app.get('/api/patients/:id', async (req, res) => {
    const patient = await loadPatient(idOf(req));
    const tests = await query('SELECT id, no, test_date, thresholds FROM tests WHERE patient_id = ? ORDER BY no DESC', [patient.id]);
    res.json({
      patient, bills: await billList({}, patient.id),
      tests: tests.map(({ thresholds, ...t }) => ({ ...t, result: resultLine(JSON.parse(thresholds)) })),
    });
  });
  app.put('/api/patients/:id', async (req, res) => {
    const { id } = await loadPatient(idOf(req));
    await query('UPDATE patients SET ? WHERE id = ?', [patientInput(req.body ?? {}), id]);
    res.json({ id });
  });
  app.delete('/api/patients/:id', ADMIN, async (req, res) => {
    await query('DELETE FROM patients WHERE id = ?', [(await loadPatient(idOf(req))).id]);
    res.json({ ok: true });
  });
  app.get('/api/patients/:id/everything', async (req, res) => {
    const patient = await loadPatient(idOf(req));
    const tests = (await query('SELECT * FROM tests WHERE patient_id = ? ORDER BY no', [patient.id])).map(openTest);
    const bills = [];
    for (const b of await query('SELECT id FROM bills WHERE patient_id = ? ORDER BY no', [patient.id])) bills.push(await loadBill(b.id));
    res.json({ patient, tests, bills });
  });

  // ---- Hearing tests ----
  app.get('/api/tests/:id', async (req, res) => {
    const test = await loadTest(idOf(req));
    res.json({ test, patient: await loadPatient(test.patient_id) });
  });
  app.post('/api/tests', CLINICAL, async (req, res) => {
    const test = testInput(req.body ?? {});
    const patient = await loadPatient(whole(req.body.patient_id, 1, 2 ** 31 - 1, 'The patient'));
    res.json(await transaction(async (conn) => {
      const no = await nextNumber('test', conn);
      return { id: (await query('INSERT INTO tests SET ?', [{ ...test, no, patient_id: patient.id }], conn)).insertId, no };
    }));
  });
  app.put('/api/tests/:id', CLINICAL, async (req, res) => {
    const { id, no } = await loadTest(idOf(req));
    await query('UPDATE tests SET ? WHERE id = ?', [testInput(req.body ?? {}), id]);
    res.json({ id, no });
  });
  app.delete('/api/tests/:id', CLINICAL, async (req, res) => {
    await query('DELETE FROM tests WHERE id = ?', [(await loadTest(idOf(req))).id]);
    res.json({ ok: true });
  });

  // ---- Bills ----
  app.get('/api/bills/:id', async (req, res) => {
    const bill = await loadBill(idOf(req));
    res.json({ bill, patient: await loadPatient(bill.patient_id) });
  });
  app.post('/api/bills', async (req, res) => {
    const { bill, items, payments } = billInput(req.body ?? {});
    bill.patient_id = (await loadPatient(whole(req.body.patient_id, 1, 2 ** 31 - 1, 'The patient'))).id;
    if (req.body.test_id) {
      bill.test_id = whole(req.body.test_id, 1, 2 ** 31 - 1, 'The test');
      if ((await loadTest(bill.test_id)).patient_id !== bill.patient_id) bad('The test belongs to another patient.');
    }
    res.json(await transaction(async (conn) => {
      const no = await nextNumber('bill', conn);
      const id = (await query('INSERT INTO bills SET ?', [{ ...bill, no }], conn)).insertId;
      await writeBillLines(conn, id, items, payments);
      return { id, no };
    }));
  });
  app.put('/api/bills/:id', async (req, res) => {
    const { bill, items, payments } = billInput(req.body ?? {});
    const { id, no } = await loadBill(idOf(req));
    await transaction(async (conn) => {
      await query('UPDATE bills SET ? WHERE id = ?', [bill, id], conn);
      await writeBillLines(conn, id, items, payments);
    });
    res.json({ id, no });
  });

  // ---- Records, Excel and PDF ----
  const sendFile = (res, data, name, type) => res.set('Content-Disposition', `attachment; filename="${name}"`).type(type).send(data);
  app.get('/api/records/:list', async (req, res) => {
    if (!Object.hasOwn(LISTS, req.params.list)) throw new HttpError(404, 'That list does not exist.');
    res.json(await LISTS[req.params.list](req.query));
  });
  app.get('/api/excel/:list', async (req, res) => {
    const name = req.params.list;
    if (name !== 'all' && !Object.hasOwn(LISTS, name)) throw new HttpError(404, 'That list does not exist.');
    sendFile(res, await makeExcel(name, req.query), `Vardan-${name}-${today()}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  });
  app.get('/api/pdf/:kind/:id', async (req, res) => {
    const id = idOf(req);
    const load = { report: loadTest, bill: loadBill, patient: loadPatient };
    if (!Object.hasOwn(load, req.params.kind)) throw new HttpError(404, 'That document does not exist.');
    const row = await load[req.params.kind](id);
    const { name } = req.params.kind === 'patient' ? row : await loadPatient(row.patient_id);
    const label = { report: 'Report', bill: 'Bill', patient: 'Patient' }[req.params.kind];
    const safe = name.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
    sendFile(res, await makePdf(req.user, `/print/${req.params.kind}/${id}`), `${[label, row.no, safe].filter(Boolean).join('-')}-${today()}.pdf`, 'application/pdf');
  });

  // ---- Backups ----
  app.get('/api/backup', ADMIN, async (req, res) => res.json(await backupStatus()));
  app.post('/api/backup', ADMIN, async (req, res) => res.json(await saveBackup()));
  app.get('/api/backup/download', ADMIN, async (req, res) => sendFile(res, await makeBackup(), `vardan-${today()}.json.gz`, 'application/gzip'));
  app.post('/api/backup/restore', ADMIN, express.raw({ type: 'application/octet-stream', limit: '200mb' }), async (req, res) => {
    if (!Buffer.isBuffer(req.body)) bad('Choose a backup file.');
    await restoreBackup(req.body);
    res.json({ ok: true });
  });

  app.use('/api', () => { throw new HttpError(404, 'Not found.'); });

  if (serveClient) {
    const dist = CLIENT_DIST;
    app.use(express.static(dist));
    app.get('/{*page}', (req, res) => res.sendFile(path.join(dist, 'index.html')));
  }

  app.use((err, req, res, next) => {
    const status = err.status ?? 500;
    if (status >= 500) console.error(err);
    if (res.headersSent) return next(err);
    res.status(status).json({ error: status < 500 || err instanceof HttpError ? err.message : 'Something went wrong on the server.' });
  });
  return app;
}
