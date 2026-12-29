import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { cleanThresholds, earSummary, resultLine, suggestInterpretation } from '../shared/audiology.js';
import { amountInWords, computeBill } from '../shared/billing.js';

const line = (o) => Object.fromEntries(Object.entries(o).map(([f, v]) => [f, { v, m: false, nr: false }]));
const video = {
  RAC: line({ 250: 25, 500: 35, 1000: 45, 2000: 55, 3000: 60, 4000: 65, 8000: 70 }), RBC: line({ 500: 30, 1000: 40, 2000: 50, 4000: 60 }),
  LAC: line({ 250: 30, 500: 40, 1000: 50, 2000: 60, 4000: 70, 8000: 75 }), LBC: line({ 500: 35, 1000: 45, 2000: 55, 4000: 65 }),
};

test('the audiogram in the video gives the same results', () => {
  const r = earSummary(video, 'R');
  assert.deepEqual([r.ac, r.bc, r.hf, r.abg], [45, 40, 55, 5]);
  assert.equal(suggestInterpretation(video),
    'Right ear : Moderate Sloping Sensorineural Hearing Loss (PTA 45 dB HL)\nLeft ear  : Moderate Sloping Sensorineural Hearing Loss (PTA 50 dB HL)');
  assert.equal(resultLine(video), 'R: 45 dB, Moderate; L: 50 dB, Moderate');
});
test('loss types and missing or no-response points', () => {
  const t = (ac, bc) => earSummary({ RAC: line({ 500: ac, 1000: ac, 2000: ac }), RBC: bc == null ? {} : line({ 500: bc, 1000: bc, 2000: bc }) }, 'R').text;
  assert.equal(t(45, 10), 'Moderate Conductive Hearing Loss');
  assert.equal(t(65, 40), 'Moderately Severe Mixed Hearing Loss');
  assert.equal(t(45), 'Moderate Hearing Loss');
  assert.equal(t(10, 5), 'Hearing Within Normal Limits');
  assert.equal(earSummary({ RAC: line({ 500: 40, 1000: 40 }) }, 'R').text, null);
  const nr = { RAC: { ...line({ 500: 100, 1000: 110 }), 2000: { v: 120, m: false, nr: true } } };
  assert.match(suggestInterpretation(nr), /PTA at least 110/);
});
test('only valid thresholds are kept', () => {
  const c = cleanThresholds({ RAC: { 500: { v: 0 }, 1000: { v: 130 }, 999: { v: 10 }, 2000: { v: '' } }, X: {} });
  assert.deepEqual(c.RAC, { 500: { v: 0, m: false, nr: false } });
});
test('bill totals, GST and discount', () => {
  const b = computeBill({ items: [{ qty: 1, rate: 1000, gst: 18 }, { qty: 2, rate: 500, gst: 0 }], discount: 200, payments: [{ amount: 1000 }] });
  assert.deepEqual([b.subtotal, b.gst, b.cgst, b.sgst, b.total, b.balance], [2000, 162, 81, 81, 1962, 962]);
  assert.equal(computeBill({ items: [{ qty: 3, rate: 0.1, gst: 0 }] }).total, 0.3);
});
test('amount in words', () => {
  assert.equal(amountInWords(0), 'Rupees Zero Only');
  assert.equal(amountInWords(45000), 'Rupees Forty Five Thousand Only');
  assert.equal(amountInWords(12345678.5), 'Rupees One Crore Twenty Three Lakh Forty Five Thousand Six Hundred Seventy Eight and Fifty Paise Only');
});

// The client repository keeps its own copy of these files. Both must give the same results.
test('the client uses the same rules', (t) => {
  const mine = new URL('../shared/', import.meta.url);
  const theirs = new URL('../../client/shared/', import.meta.url);
  if (!fs.existsSync(theirs)) return t.skip('the client folder is not beside this one');
  const read = (dir, f) => fs.readFileSync(new URL(f, dir), 'utf8').replaceAll('\r\n', '\n');
  for (const f of ['audiology.js', 'billing.js']) assert.equal(read(theirs, f), read(mine, f), `${f} differs: copy the newer one over`);
});
