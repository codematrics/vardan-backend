import ExcelJS from 'exceljs';
import { query } from './db.js';

const like = (q) => `%${String(q).replace(/[\\%_]/g, '\\$&')}%`;
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d ?? '');

// Builds "WHERE a AND b" from the filters that were given.
function filters(column, { from, to, q }, extra = []) {
  const where = [...extra];
  const params = [];
  if (isDate(from)) { where.push(`${column} >= ?`); params.push(from); }
  if (isDate(to)) { where.push(`${column} <= ?`); params.push(to); }
  if (q?.trim()) {
    where.push('(p.name LIKE ? OR p.mobile LIKE ? OR p.no = ?)');
    params.push(like(q.trim()), like(q.trim()), /^\d{1,9}$/.test(q.trim()) ? Number(q) : -1);
  }
  return [where.length ? `WHERE ${where.join(' AND ')}` : '', params];
}

export function patientList(f, limit = 100000, skip = 0) {
  const [where, params] = filters('p.reg_date', f);
  return query(`SELECT p.* FROM patients p ${where} ORDER BY p.no DESC LIMIT ${Number(limit)} OFFSET ${Number(skip)}`, params);
}
export async function patientPage(f, page, size) {
  const [where, params] = filters('p.reg_date', f);
  const [{ total }] = await query(`SELECT COUNT(*) AS total FROM patients p ${where}`, params);
  return { rows: await patientList(f, size, (page - 1) * size), total };
}
function collection(f) {
  const [where, params] = filters('y.pay_date', f);
  return query(`SELECT y.id, y.pay_date, b.no AS bill_no, b.id AS bill_id, p.id AS patient_id, p.name, y.mode, y.amount
    FROM payments y JOIN bills b ON b.id = y.bill_id JOIN patients p ON p.id = b.patient_id ${where} ORDER BY y.pay_date, y.id`, params);
}
export function billList(f, patientId) {
  const [where, params] = filters('b.bill_date', f, patientId ? [`b.patient_id = ${Number(patientId)}`] : []);
  return query(`SELECT * FROM (SELECT b.id, b.no, b.bill_date, p.id AS patient_id, p.name, p.mobile,
      (SELECT GROUP_CONCAT(name ORDER BY sort SEPARATOR ', ') FROM bill_items WHERE bill_id = b.id) AS items,
      b.total, b.total - COALESCE((SELECT SUM(amount) FROM payments WHERE bill_id = b.id), 0) AS balance
    FROM bills b JOIN patients p ON p.id = b.patient_id ${where}) t ${f.due === '1' ? 'WHERE balance > 0' : ''} ORDER BY no DESC`, params);
}
function warranty(f) {
  const [where, params] = filters('b.bill_date', f, ['i.is_aid = 1']);
  return query(`SELECT i.id, p.id AS patient_id, p.name, p.mobile, i.brand, i.model, i.name AS item, i.serial_no,
      b.bill_date, i.warranty_till, b.id AS bill_id
    FROM bill_items i JOIN bills b ON b.id = i.bill_id JOIN patients p ON p.id = b.patient_id ${where}
    ORDER BY i.warranty_till IS NULL, i.warranty_till`, params);
}
export const LISTS = { collection, patients: (f) => patientList(f), bills: billList, warranty };

const COLUMNS = {
  collection: ['Collection', [['Date', 'pay_date'], ['Bill No.', 'bill_no'], ['Patient', 'name'], ['Mode', 'mode'], ['Amount', 'amount']]],
  patients: ['Patients', [['No.', 'no'], ['Name', 'name'], ['Age', 'age'], ['Sex', 'sex'], ['Mobile', 'mobile'],
    ['Referred by', 'referred_by'], ['Address', 'address'], ['Registered', 'reg_date'], ['Consent', 'consent_date']]],
  tests: ['Tests', [['No.', 'no'], ['Date', 'test_date'], ['Patient No.', 'patient_no'], ['Patient', 'name'],
    ['Complaint', 'complaint'], ['Interpretation', 'interpretation'], ['Recommendations', 'recommendations']]],
  bills: ['Bills', [['No.', 'no'], ['Date', 'bill_date'], ['Patient', 'name'], ['Mobile', 'mobile'], ['Items', 'items'],
    ['Total', 'total'], ['Balance', 'balance']]],
  warranty: ['Hearing aid warranty', [['Patient', 'name'], ['Mobile', 'mobile'], ['Item', 'item'], ['Brand', 'brand'],
    ['Model', 'model'], ['Serial No.', 'serial_no'], ['Sold', 'bill_date'], ['Warranty till', 'warranty_till']]],
};
const showDate = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? v.split('-').reverse().join('-') : v);

export async function makeExcel(list, f) {
  const book = new ExcelJS.Workbook();
  const names = list === 'all' ? Object.keys(COLUMNS) : [list];
  for (const name of names) {
    const rows = name === 'tests'
      ? await query('SELECT t.*, p.no AS patient_no, p.name FROM tests t JOIN patients p ON p.id = t.patient_id ORDER BY t.no DESC')
      : await LISTS[name](list === 'all' ? {} : f);
    const [title, columns] = COLUMNS[name];
    const sheet = book.addWorksheet(title, { views: [{ state: 'frozen', ySplit: 1 }] });
    sheet.columns = columns.map(([header, key]) => ({
      header, key, width: ['name', 'items', 'address', 'interpretation', 'recommendations', 'complaint'].includes(key) ? 34 : 15,
      style: ['amount', 'total', 'balance'].includes(key) ? { numFmt: '#,##0.00' } : {},
    }));
    sheet.getRow(1).font = { bold: true };
    for (const r of rows) sheet.addRow(Object.fromEntries(columns.map(([, k]) => [k, showDate(r[k])])));
  }
  return Buffer.from(await book.xlsx.writeBuffer());
}
