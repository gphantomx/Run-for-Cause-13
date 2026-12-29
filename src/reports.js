// The three backend reports (volunteers, pass sales, donations) and the plain list of every sale.
// Each report has one list of columns, used for both the screen and the Excel file.
import ExcelJS from 'exceljs';
import { rows } from './db.js';
import { seesAll, visibleIds } from './hierarchy.js';
import { levelTitle } from './settings.js';
import { clock, dateTime, num, rupees, shortDate, volunteerId } from './util.js';

const STATUS = { creating: 'Starting', pending: 'Waiting for payment', paid: 'Paid', expired: 'Expired', cancelled: 'Cancelled', failed: 'Failed', mismatch: 'Amount mismatch', refunded: 'Refunded' };
const ACCOUNT = { pending: 'Waiting for approval', active: 'Active', inactive: 'Deactivated', rejected: 'Rejected' };
export const saleStatus = (s) => STATUS[s];
export const REPORTS = {
  volunteers: { title: 'Volunteer report', about: 'Every registered volunteer, with their details, dates and counts.', dates: 'Registered' },
  passes: { title: 'Pass sales report', about: 'Every pass sale, by day and by hour, with full details.', dates: 'Sold' },
  donations: { title: 'Donation report', about: 'Every donation, by day and by hour, with full details.', dates: 'Donated' },
};
// The volunteer database holds everyone's contact details, so only L6, L8 and Admin may open it.
export const mayOpen = (viewer, kind) => Object.hasOwn(REPORTS, kind) && (kind !== 'volunteers' || seesAll(viewer));

// from and to are Indian calendar dates, both included. Anything that is not a real date is ignored.
export function period(q = {}) {
  const ok = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v) ? v : '');
  const [from, to] = [ok(String(q.from ?? '')), ok(String(q.to ?? ''))];
  return from && to && from > to ? { from: to, to: from } : { from, to };
}
const inPeriod = (column) => `($1='' or (${column} at time zone 'Asia/Kolkata')::date >= nullif($1,'')::date) and ($2='' or (${column} at time zone 'Asia/Kolkata')::date <= nullif($2,'')::date)`;

// Excel dates have no time zone, so shift to show Indian time.
const ist = (d) => d && new Date(d.getTime() + 5.5 * 3600e3);
const istDay = (d) => ist(d).toISOString().slice(0, 10);
const midnight = (day) => new Date(`${day}T00:00:00Z`);
const weekday = (day) => ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][midnight(day).getUTCDay()];

// How each kind of value looks in Excel and on screen.
const TYPES = {
  text: { width: 22, excel: (v) => v ?? '', screen: (v) => v || '–' },
  int: { width: 11, format: '#,##0', excel: (v) => Number(v), screen: num, right: true },
  money: { width: 13, format: '"₹"#,##0', excel: (v) => Number(v) / 100, screen: rupees, right: true },
  date: { width: 14, format: 'dd mmm yyyy', excel: (d) => d ? midnight(istDay(d)) : '', screen: (d) => d ? shortDate(d) : '–' },
  time: { width: 13, format: 'hh:mm:ss AM/PM', excel: (d) => d ? (ist(d).getTime() % 864e5) / 864e5 : '', screen: (d) => d ? clock(d) : '–' },
  stamp: { width: 23, format: 'dd mmm yyyy hh:mm:ss AM/PM', excel: (d) => ist(d) || '', screen: (d) => dateTime(d) || '–' },
};
const person = (p) => p ? `${p.name} (${volunteerId(p.volunteer_no)})` : '';

const volunteerColumns = [
  ['Volunteer number', 'text', (r) => volunteerId(r.volunteer_no)], ['Name', 'text', (r) => r.name], ['Phone', 'text', (r) => r.phone], ['Email', 'text', (r) => r.email], ['College', 'text', (r) => r.college],
  ['Level', 'text', (r) => `L${r.level}`], ['Level title', 'text', (r) => levelTitle(r.level)], ['Account status', 'text', (r) => ACCOUNT[r.status]], ['Joined by', 'text', (r) => r.self_registered ? 'Own registration' : 'Sheet or Admin'],
  ['Reports to', 'text', (r) => person(r.up.at(0))], ['Senior’s phone', 'text', (r) => r.up.at(0)?.phone], ['L2', 'text', (r) => person(r.l2)], ['L4', 'text', (r) => person(r.l4)], ['L6', 'text', (r) => person(r.l6)],
  ['Registered date', 'date', (r) => r.created_at], ['Registered time', 'time', (r) => r.created_at], ['Approved / activated', 'stamp', (r) => r.activated_at], ['Login email sent', 'stamp', (r) => r.welcome_sent_at],
  ['Terms accepted', 'stamp', (r) => r.terms_at], ['Last login', 'stamp', (r) => r.last_login_at], ['Deactivated', 'stamp', (r) => r.deactivated_at],
  ['First sale', 'stamp', (r) => r.first_sale], ['Latest sale', 'stamp', (r) => r.last_sale],
  ['Individual passes', 'int', (r) => r.own.passes], ['Individual donations', 'int', (r) => r.own.donations], ['Individual donation units', 'int', (r) => r.own.donation_units], ['Individual sales (units)', 'int', (r) => r.own.units], ['Individual amount', 'money', (r) => r.own.amount],
  ['Team passes', 'int', (r) => r.team.passes], ['Team donations', 'int', (r) => r.team.donations], ['Team donation units', 'int', (r) => r.team.donation_units], ['Total team sales (units)', 'int', (r) => r.team.units], ['Team amount', 'money', (r) => r.team.amount],
  ['Total sales (units)', 'int', (r) => r.own.units + r.team.units], ['Total amount', 'money', (r) => r.own.amount + r.team.amount],
  ['L4s under them', 'int', (r) => r.heads[4]], ['L2s under them', 'int', (r) => r.heads[2]], ['L1s under them', 'int', (r) => r.heads[1]], ['L1s waiting for approval', 'int', (r) => r.heads.waiting],
];
const saleColumns = (kind) => {
  const pass = kind === 'passes', when = (r) => r.paid_at || r.created_at;
  return [
    [pass ? 'Sale date' : 'Donation date', 'date', when], [pass ? 'Sale time' : 'Donation time', 'time', when], ['Day', 'text', (r) => weekday(istDay(when(r)))], [pass ? 'Booking number' : 'Receipt number', 'text', (r) => r.doc_number],
    [pass ? 'Buyer' : 'Donor', 'text', (r) => r.buyer_name], ['Phone', 'text', (r) => r.buyer_phone], ['Email', 'text', (r) => r.buyer_email],
    [pass ? 'Passes' : 'Units', 'int', (r) => r.units], ['Amount', 'money', (r) => r.amount_paise], ['Status', 'text', (r) => STATUS[r.status]], ['Paid by', 'text', (r) => r.method === 'qr' ? 'QR' : 'Payment link'],
    ['Razorpay payment ID', 'text', (r) => r.payment_id], ['Razorpay QR / link ID', 'text', (r) => r.rzp_ref],
    ['Volunteer number', 'text', (r) => volunteerId(r.volunteer.volunteer_no)], ['Volunteer', 'text', (r) => r.volunteer.name], ['Volunteer phone', 'text', (r) => r.volunteer.phone], ['Volunteer level', 'text', (r) => `L${r.volunteer.level}`], ['Volunteer college', 'text', (r) => r.volunteer.college],
    ['L2', 'text', (r) => person(r.l2)], ['L4', 'text', (r) => person(r.l4)], ['L6', 'text', (r) => person(r.l6)],
    ['Sale started', 'stamp', (r) => r.created_at], ['Payment confirmed', 'stamp', (r) => r.paid_at], ['QR / link valid until', 'stamp', (r) => r.expires_at],
    [pass ? 'Pass emailed' : 'Receipt emailed', 'stamp', (r) => r.emailed_at], ['Last resend asked', 'stamp', (r) => r.last_sent_at], ['Refunded', 'stamp', (r) => r.refunded_at], ['Sale ID', 'text', (r) => r.id],
  ];
};
const dayColumns = (kind) => [['Date', 'date', (r) => r.at], ['Day', 'text', (r) => r.weekday], [kind === 'passes' ? 'Bookings' : 'Donations', 'int', (r) => r.sales], [kind === 'passes' ? 'Passes' : 'Units', 'int', (r) => r.units], ['Amount', 'money', (r) => r.amount], [kind === 'passes' ? 'Running passes' : 'Running units', 'int', (r) => r.running]];
const hourColumns = (kind) => [['Hour', 'text', (r) => r.hour], ...dayColumns(kind).slice(2, 5)];

// Everyone, with the people above them. The person's own level counts as their L2, L4 or L6.
async function directory() {
  const all = new Map((await rows('select * from users')).map((u) => [u.id, u]));
  for (const u of all.values()) {
    u.up = []; for (let p = all.get(u.parent_id); p; p = all.get(p.parent_id)) u.up.push(p);
    for (const l of [2, 4, 6]) u[`l${l}`] = [u, ...u.up].find((p) => p.level === l);
  }
  return all;
}
const zero = () => ({ passes: 0, donations: 0, donation_units: 0, units: 0, amount: 0 });

async function volunteerData({ from, to }) {
  const all = await directory();
  for (const u of all.values()) Object.assign(u, { own: zero(), team: zero(), heads: { 6: 0, 4: 0, 2: 0, 1: 0, waiting: 0 } });
  for (const s of await rows(`select volunteer_id, min(paid_at) first_sale, max(paid_at) last_sale, sum(units)::int units, sum(amount_paise)::float8 amount, coalesce(sum(units) filter (where type='pass'),0)::int passes,
      count(*) filter (where type='donation')::int donations, coalesce(sum(units) filter (where type='donation'),0)::int donation_units from sales where status='paid' group by 1`)) {
    const u = all.get(s.volunteer_id); u.first_sale = s.first_sale; u.last_sale = s.last_sale;
    for (const k of Object.keys(u.own)) { u.own[k] = s[k]; for (const p of u.up) p.team[k] += s[k]; }
  }
  for (const u of all.values()) for (const p of u.up) { if (u.status === 'active') p.heads[u.level]++; if (u.status === 'pending') p.heads.waiting++; }
  const ids = new Set((await rows(`select id from users where ${inPeriod('created_at')}`, [from, to])).map((r) => r.id));
  const list = [...all.values()].filter((u) => ids.has(u.id)).sort((a, b) => b.created_at - a.created_at || (b.volunteer_no ?? Infinity) - (a.volunteer_no ?? Infinity));
  const count = (f) => list.filter(f).length;
  return { columns: volunteerColumns, list, stats: [['Registered', num(list.length)], ['Active', num(count((u) => u.status === 'active'))], ['Waiting for approval', num(count((u) => u.status === 'pending'))], ...[4, 2, 1].map((l) => [`Active L${l}s`, num(count((u) => u.level === l && u.status === 'active'))])] };
}

async function saleData(viewer, kind, { from, to }) {
  const all = await directory();
  const list = (await rows(`select s.*, e.emailed_at from sales s left join (select ref_id, min(sent_at) emailed_at from emails where status='sent' group by 1) e on e.ref_id=s.id
    where s.type=$3 and ($4::uuid[] is null or s.volunteer_id = any($4)) and ${inPeriod('coalesce(s.paid_at, s.created_at)')} order by coalesce(s.paid_at, s.created_at) desc`,
  [from, to, kind === 'passes' ? 'pass' : 'donation', await visibleIds(viewer)])).map((s) => { const v = all.get(s.volunteer_id); return { ...s, volunteer: v, l2: v.l2, l4: v.l4, l6: v.l6 }; });
  const paid = list.filter((s) => s.status === 'paid'), refunded = list.filter((s) => s.status === 'refunded'), sum = (l, k) => l.reduce((n, s) => n + s[k], 0);
  const group = (key) => paid.reduce((m, s) => { const k = key(s.paid_at), g = m.get(k) || { at: s.paid_at, sales: 0, units: 0, amount: 0 }; g.sales++; g.units += s.units; g.amount += s.amount_paise; return m.set(k, g); }, new Map());
  let running = 0;
  const days = [...group(istDay)].sort(([a], [b]) => a.localeCompare(b)).map(([day, g]) => ({ ...g, weekday: weekday(day), running: running += g.units }));
  const label = (h) => `${h % 12 || 12}:00 ${h < 12 ? 'AM' : 'PM'}`;
  const hours = [...group((d) => ist(d).getUTCHours())].sort(([a], [b]) => a - b).map(([h, g]) => ({ ...g, hour: `${label(h)} to ${label((h + 1) % 24)}` }));
  const pass = kind === 'passes';
  return { columns: saleColumns(kind), list: list.filter((s) => ['paid', 'refunded'].includes(s.status)), unpaid: list.filter((s) => !['paid', 'refunded'].includes(s.status)), days, hours, dayColumns: dayColumns(kind), hourColumns: hourColumns(kind),
    stats: [[pass ? 'Passes sold' : 'Donation units', num(sum(paid, 'units'))], [pass ? 'Bookings' : 'Donations', num(paid.length)], ['Amount', rupees(sum(paid, 'amount_paise'))], ['Refunded', `${num(refunded.length)} (${rupees(sum(refunded, 'amount_paise'))})`]] };
}
export const reportData = (viewer, kind, dates) => kind === 'volunteers' ? volunteerData(dates) : saleData(viewer, kind, dates);
export const cell = ([, type, get], row) => ({ text: TYPES[type].screen(get(row)), right: TYPES[type].right });

function addSheet(book, name, columns, list) {
  const s = book.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  s.columns = columns.map(([header, type]) => ({ header, width: Math.max(TYPES[type].width, header.length + 3), style: TYPES[type].format ? { numFmt: TYPES[type].format } : {} }));
  s.getRow(1).eachCell((c) => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F3D7A' } }; });
  s.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
  for (const r of list) s.addRow(columns.map(([, type, get]) => TYPES[type].excel(get(r))));
}
export const periodText = ({ from, to }) => from || to ? [from && `from ${shortDate(midnight(from))}`, to && `to ${shortDate(midnight(to))}`].filter(Boolean).join(' ') : 'All dates';

export async function reportFile(viewer, kind, dates) {
  const d = await reportData(viewer, kind, dates), book = new ExcelJS.Workbook(), s = book.addWorksheet('Summary');
  s.getColumn(1).width = 26; s.getColumn(2).width = 40;
  s.addRow([`RFC 13 · ${REPORTS[kind].title}`]).font = { bold: true, size: 16 };
  s.addRow(['Period', periodText(dates)]); s.addRow(['Made at', `${dateTime(new Date())} (Indian time)`]); s.addRow(['Made for', viewer.admin ? 'Admin' : `${viewer.name} (L${viewer.level})`]); s.addRow([]);
  for (const line of d.stats) s.addRow(line).getCell(1).font = { bold: true };
  if (kind !== 'volunteers') { s.addRow([]); s.addRow(['Refunded and unpaid sales are not counted in the totals, By day or By hour.']); }
  addSheet(book, kind === 'volunteers' ? 'Volunteers' : kind === 'passes' ? 'Pass sales' : 'Donations', d.columns, d.list);
  if (d.days) { addSheet(book, 'By day', d.dayColumns, d.days); addSheet(book, 'By hour', d.hourColumns, d.hours); addSheet(book, 'Not completed', d.columns, d.unpaid); }
  return Buffer.from(await book.xlsx.writeBuffer());
}

// Every sale of both kinds and every status on one sheet.
export async function salesReport(viewer) {
  const all = await directory();
  const list = await rows('select * from sales where $1::uuid[] is null or volunteer_id = any($1) order by coalesce(paid_at, created_at) desc', [await visibleIds(viewer)]);
  const book = new ExcelJS.Workbook(), who = (r) => all.get(r.volunteer_id);
  addSheet(book, 'Sales', [['Date', 'stamp', (r) => r.paid_at || r.created_at], ['Buyer', 'text', (r) => r.buyer_name], ['Phone', 'text', (r) => r.buyer_phone], ['Type', 'text', (r) => r.type === 'pass' ? 'Pass' : 'Donation'], ['Units', 'int', (r) => r.units], ['Amount', 'money', (r) => r.amount_paise],
    ['Volunteer', 'text', (r) => who(r).name], ['L2', 'text', (r) => who(r).l2?.name], ['L4', 'text', (r) => who(r).l4?.name], ['Payment ID', 'text', (r) => r.payment_id], ['Status', 'text', (r) => STATUS[r.status]]], list);
  return Buffer.from(await book.xlsx.writeBuffer());
}
