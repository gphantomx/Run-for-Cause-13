import ExcelJS from 'exceljs';
import { rows } from './db.js';
import { visibleIds } from './hierarchy.js';

const STATUS = { creating: 'Starting', pending: 'Waiting for payment', paid: 'Paid', expired: 'Expired', cancelled: 'Cancelled', failed: 'Failed', mismatch: 'Amount mismatch', refunded: 'Refunded' };
export const saleStatus = (s) => STATUS[s];

// Excel dates have no time zone, so shift to show Indian time.
const ist = (d) => d && new Date(d.getTime() + 5.5 * 3600e3);

async function workbook(name, columns, data) {
  const book = new ExcelJS.Workbook(), s = book.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  s.columns = columns.map(([header, key, width, numFmt]) => ({ header, key, width, style: numFmt ? { numFmt } : {} }));
  s.getRow(1).font = { bold: true };
  s.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
  data.forEach((r) => s.addRow(r));
  return Buffer.from(await book.xlsx.writeBuffer());
}

export async function salesReport(viewer) {
  const data = await rows(
    `select coalesce(s.paid_at, s.created_at) date, s.buyer_name, s.buyer_phone, s.type, s.units, s.amount_paise/100 amount, v.name volunteer,
       case v.level when 2 then v.name when 1 then p.name end l2,
       case v.level when 4 then v.name when 2 then p.name when 1 then g.name end l4, s.payment_id, s.status
     from sales s join users v on v.id=s.volunteer_id left join users p on p.id=v.parent_id left join users g on g.id=p.parent_id
     where $1::uuid[] is null or s.volunteer_id = any($1) order by date desc`, [await visibleIds(viewer)]);
  return workbook('Sales', [['Date', 'date', 20, 'dd mmm yyyy hh:mm'], ['Buyer', 'buyer_name', 24], ['Phone', 'buyer_phone', 14], ['Type', 'type', 10],
    ['Units', 'units', 8], ['Amount', 'amount', 12, '#,##0'], ['Volunteer', 'volunteer', 24], ['L2', 'l2', 24], ['L4', 'l4', 24], ['Payment ID', 'payment_id', 24], ['Status', 'status', 20]],
  data.map((r) => ({ ...r, date: ist(r.date), type: r.type === 'pass' ? 'Pass' : 'Donation', status: STATUS[r.status] })));
}

export async function volunteerReport() {
  const data = await rows(
    `select 'V'||lpad(u.volunteer_no::text, greatest(4, length(u.volunteer_no::text)), '0') number, u.name, u.phone, u.email, u.college, 'L'||u.level as level, p.name senior, initcap(u.status) status,
       coalesce((select sum(units) from sales where volunteer_id=u.id and status='paid'),0)::int units
     from users u left join users p on p.id=u.parent_id order by u.level desc, u.name`);
  return workbook('Volunteers', [['Volunteer number', 'number', 18], ['Name', 'name', 24], ['Phone', 'phone', 14], ['Email', 'email', 30], ['College', 'college', 26], ['Level', 'level', 8],
    ['Reports to', 'senior', 24], ['Account status', 'status', 16], ['Units', 'units', 8]], data);
}
