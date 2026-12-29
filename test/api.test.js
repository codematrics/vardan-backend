// Runs against its own database, "<DB_NAME>_test", which is made and removed here.
// KEEP_TEST_DATA=1 leaves the database and backup folder in place (then use a new DB_NAME each time).
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { computeBill } from '../shared/billing.js';
import '../src/db.js'; // reads .env before the values below replace it

process.env.JWT_SECRET ||= 'x'.repeat(40);
const keep = process.env.KEEP_TEST_DATA === '1';
let base, server, db, folder;
const jar = {};
async function call(who, url, { method, body, raw } = {}) {
  const res = await fetch(base + url, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { ...(body !== undefined && { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' }), cookie: jar[who] ?? '' },
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
  });
  const cookie = res.headers.getSetCookie()[0];
  if (cookie) jar[who] = cookie.split(';')[0];
  const buffer = Buffer.from(await res.arrayBuffer());
  return { status: res.status, buffer, data: res.headers.get('content-type')?.includes('json') ? JSON.parse(buffer) : null };
}
const patient = (o) => ({ name: 'Test Person', age: 54, sex: 'Female', mobile: '9800000000', reg_date: '2026-12-22', referred_by: '', address: '', consent: true, ...o });
const bill = (id, o) => ({ patient_id: id, bill_date: '2026-12-22', items: [{ name: 'Hearing Aid', qty: 1, rate: 45000, gst: 0, is_aid: true }], payments: [{ pay_date: '2026-12-22', mode: 'Card', amount: 25000 }], ...o });

before(async () => {
  folder = await fs.mkdtemp(path.join(os.tmpdir(), 'vardan-'));
  process.env.BACKUP_DIR = folder;
  delete process.env.BACKUP_COPY_DIR;
  assert.ok(process.env.DB_NAME?.endsWith('_test'), 'tests must use a _test database');
  db = await import('../src/db.js');
  if (!keep) await db.query(`DROP DATABASE IF EXISTS \`${db.DB_NAME}\``, [], await rootConnection());
  await (await import('../src/schema.js')).createDatabase();
  const { createApp } = await import('../src/app.js');
  server = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api`;
});
let root;
async function rootConnection() {
  const mysql = await import('mysql2/promise');
  root ??= await mysql.createConnection(db.connection());
  return root;
}
after(async () => {
  server?.close();
  if (root && !keep) { await db.query(`DROP DATABASE IF EXISTS \`${db.DB_NAME}\``, [], root); }
  await root?.end();
  await db?.pool.end();
  if (!keep) await fs.rm(folder, { recursive: true, force: true });
});

test('the whole clinic flow', async (t) => {
  let p, tst, b;
  await t.test('nothing opens without signing in', async () => {
    for (const u of ['/patients', '/settings', '/backup/download', '/pdf/report/1', '/excel/all']) assert.equal((await call('none', u)).status, 401, u);
  });
  await t.test('first account can be made once only', async () => {
    assert.equal((await call('admin', '/first-user', { body: { name: 'A', username: 'Admin', password: 'short' } })).status, 400);
    assert.equal((await call('admin', '/first-user', { body: { name: 'A', username: 'Admin', password: 'long-enough' } })).status, 200);
    assert.equal((await call('x', '/first-user', { body: { name: 'B', username: 'b', password: 'long-enough' } })).status, 409);
    assert.equal((await call('x', '/login', { body: { username: 'admin', password: 'wrong' } })).status, 401);
  });
  await t.test('numbering, consent and patients', async () => {
    assert.equal((await call('admin', '/settings/counters', { method: 'PUT', body: { patient: 1241, test: 1876, bill: 2310 } })).status, 200);
    assert.equal((await call('admin', '/patients', { body: patient({ consent: false }) })).status, 400);
    p = (await call('admin', '/patients', { body: patient() })).data;
    assert.equal(p.no, 1241);
    const many = await Promise.all(Array.from({ length: 12 }, () => call('admin', '/patients', { body: patient() })));
    assert.equal(new Set(many.map((m) => m.data.no)).size, 12);
    assert.equal((await call('admin', '/settings/counters', { method: 'PUT', body: { patient: 5, test: 1, bill: 1 } })).status, 400);
    assert.equal((await call('admin', '/patients?q=1241')).data.total, 1);
    assert.equal((await call('admin', '/patients?q=%25')).data.total, 0);
    assert.equal((await call('admin', '/patients?page=0')).status, 400);
  });
  await t.test('tests', async () => {
    const body = { patient_id: p.id, test_date: '2026-12-22', age: 54, thresholds: { RAC: { 500: { v: 35 }, 1000: { v: 45 }, 2000: { v: 55 } } }, documents: ['Pure tone audiogram'] };
    tst = (await call('admin', '/tests', { body })).data;
    assert.equal(tst.no, 1876);
    assert.equal((await call('admin', `/patients/${p.id}`)).data.tests[0].result, 'R: 45 dB, Moderate');
  });
  await t.test('bills are totalled by the server', async () => {
    assert.equal((await call('admin', '/bills', { body: bill(p.id, { payments: [{ pay_date: '2026-12-22', mode: 'Cash', amount: 45001 }] }) })).status, 400);
    b = (await call('admin', '/bills', { body: bill(p.id, { test_id: tst.id, total: 1 }) })).data;
    assert.equal(b.no, 2310);
    const row = (await call('admin', '/records/bills?due=1')).data[0];
    assert.deepEqual([row.total, row.balance], [45000, 20000]);
    assert.equal((await call('admin', '/records/warranty')).data.length, 1);
    assert.equal((await call('admin', '/records/collection?from=2026-12-22&to=2026-12-22')).data[0].amount, 25000);
    const other = (await call('admin', '/patients', { body: patient() })).data;
    assert.equal((await call('admin', '/bills', { body: bill(other.id, { test_id: tst.id }) })).status, 400);
  });
  await t.test('reception has limited access and loses it when switched off', async () => {
    const u = (await call('admin', '/users', { body: { name: 'R', username: 'desk', password: 'long-enough', role: 'reception' } })).data;
    assert.equal((await call('desk', '/login', { body: { username: 'desk', password: 'long-enough' } })).status, 200);
    assert.equal((await call('desk', '/patients', { body: patient() })).status, 200);
    for (const [url, o] of [[`/tests/${tst.id}`, { method: 'PUT', body: {} }], [`/patients/${p.id}`, { method: 'DELETE' }], ['/settings/clinic', { method: 'PUT', body: {} }], ['/users', {}], ['/backup/download', {}]]) {
      assert.equal((await call('desk', url, o)).status, 403, url);
    }
    assert.equal((await call('admin', `/users/${u.id}`, { method: 'PUT', body: { name: 'R', role: 'reception', active: false } })).status, 200);
    assert.equal((await call('desk', '/patients')).status, 401);
  });
  await t.test('Excel files', async () => {
    const all = await call('admin', '/excel/all');
    assert.equal(all.status, 200);
    assert.equal(all.buffer.subarray(0, 2).toString(), 'PK');
  });
  await t.test('backup, delete and restore', async () => {
    const copy = (await call('admin', '/backup/download')).buffer;
    const count = async () => (await db.one('SELECT (SELECT COUNT(*) FROM tests) AS t, (SELECT COUNT(*) FROM bills) AS b, (SELECT COUNT(*) FROM payments) AS y, (SELECT COUNT(*) FROM patients) AS p'));
    const full = await count();
    assert.equal((await call('admin', `/patients/${p.id}`, { method: 'DELETE' })).status, 200);
    assert.deepEqual({ ...(await count()) }, { t: 0, b: 0, y: 0, p: full.p - 1 });
    assert.equal((await call('admin', '/backup/restore', { body: Buffer.from('junk'), raw: true })).status, 400);
    assert.equal((await call('admin', '/backup/restore', { body: copy, raw: true })).status, 200);
    assert.deepEqual({ ...(await count()) }, { ...full });
    assert.ok((await fs.readdir(folder)).some((f) => f.startsWith('before-restore')));
    assert.equal((await call('admin', `/tests/${tst.id}`)).data.test.thresholds.RAC[1000].v, 45);
  });
  await t.test('demo data: pages, search, filters and removal', async () => {
    const { addDemo, removeDemo } = await import('../src/demo.js');
    const start = (await call('admin', '/patients')).data.total;
    const numbers = (await call('admin', '/settings')).data.counters;
    const made = await addDemo();
    await assert.rejects(addDemo(), /already there/);
    const seen = new Set();
    let page = 1;
    for (let r; (r = (await call('admin', `/patients?page=${page}`)).data).rows.length; page++) r.rows.forEach((x) => seen.add(x.id));
    assert.equal(seen.size, start + made.patients); // every patient is on exactly one page
    const hit = (await call('admin', '/patients?q=patil&page=1')).data;
    assert.ok(hit.total > 0 && hit.rows.every((x) => /patil/i.test(x.name)));
    const all = (await call('admin', '/records/bills')).data;
    const due = (await call('admin', '/records/bills?due=1')).data;
    assert.ok(due.length > 25 && due.length < all.length && due.every((x) => x.balance > 0));
    assert.ok(all.every((x) => x.balance >= 0));
    assert.ok((await call('admin', '/records/bills?from=2026-06-01&to=2026-06-30')).data.every((x) => x.bill_date.startsWith('2026-06')));
    // The stored totals must match what the bill screen works out.
    for (const x of all.slice(0, 40)) {
      const { bill: full } = (await call('admin', `/bills/${x.id}`)).data;
      assert.equal(computeBill(full).total, full.total);
    }
    assert.equal((await removeDemo()).patients, made.patients);
    assert.equal((await call('admin', '/patients')).data.total, start);
    assert.deepEqual((await call('admin', '/settings')).data.counters, numbers);
    assert.equal((await call('admin', `/tests/${tst.id}`)).status, 200);
  });
});
