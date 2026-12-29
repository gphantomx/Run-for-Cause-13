import ExcelJS from 'exceljs';
import { Readable } from 'node:stream';
import { rows, tx } from './db.js';
import { queueEmail } from './mail.js';
import { SENIOR_LEVEL } from './settings.js';
import { UserError, cleanText, normalizeEmail, normalizePhone } from './util.js';

const COLUMNS = ['name', 'phone', 'email', 'college', 'level', 'reports to'];

const cellText = (cell) => {
  const v = cell.value;
  if (v && typeof v === 'object' && !(v instanceof Date)) return cleanText(v.text?.richText?.map((r) => r.text).join('') ?? v.text ?? v.result ?? v.richText?.map((r) => r.text).join('') ?? '', 200);
  return cleanText(v ?? '', 200);
};

export async function readSheet(file) {
  const book = new ExcelJS.Workbook();
  try {
    if (/\.csv$/i.test(file.originalname)) await book.csv.read(Readable.from([file.buffer]), { map: (v) => v });
    else await book.xlsx.load(file.buffer);
  } catch { throw new UserError('That file could not be read. Please upload an .xlsx or .csv file.'); }
  const sheet = book.worksheets[0];
  if (!sheet || sheet.rowCount < 2) throw new UserError('The first sheet has no rows to import.');
  const at = {};
  sheet.getRow(1).eachCell((cell, i) => { at[cellText(cell).replace(/^\uFEFF/, '').toLowerCase().replace(/[_\s]+/g, ' ')] = i; });
  const missing = COLUMNS.filter((c) => !at[c]);
  if (missing.length) throw new UserError(`Row 1 must have these column names. Missing: ${missing.join(', ')}.`);
  if (sheet.rowCount > 5001) throw new UserError('Please import at most 5,000 rows at a time.');
  const out = [];
  for (let r = 2; r <= sheet.rowCount; r++) {
    const v = Object.fromEntries(COLUMNS.map((c) => [c, cellText(sheet.getRow(r).getCell(at[c]))]));
    if (Object.values(v).some(Boolean)) out.push({ row: r, name: v.name, phone: v.phone, email: v.email, college: v.college, level: v.level, senior: v['reports to'] });
  }
  return out;
}

// Returns each row with either an error or the values to save. Works from the top
// level down, so a senior can be in the same sheet as their juniors.
export async function checkRows(input) {
  const existing = await rows(`select id, name, phone, email, level, status from users where status <> 'rejected'`);
  const phones = new Set(existing.map((u) => u.phone)), emails = new Set(existing.map((u) => u.email));
  const people = existing.filter((u) => u.status === 'active').map((u) => ({ ...u, saved: true }));
  const checked = input.map((r) => ({
    ...r, level: Number(String(r.level).replace(/^l\s*/i, '')),
    phone: normalizePhone(r.phone), email: normalizeEmail(r.email), rawPhone: r.phone, rawEmail: r.email, rawLevel: r.level,
  }));
  for (const r of [...checked].sort((a, b) => (b.level || 0) - (a.level || 0) || a.row - b.row)) {
    r.error = (() => {
      if (!r.name) return 'Name is missing';
      if (!r.phone) return `Phone “${r.rawPhone}” is not a 10-digit Indian mobile number`;
      if (!r.email) return `Email “${r.rawEmail}” is not valid`;
      if (![1, 2, 4, 6, 8].includes(r.level)) return `Level “${r.rawLevel}” must be L1, L2, L4, L6 or L8`;
      if (phones.has(r.phone)) return 'Duplicate phone';
      if (emails.has(r.email)) return 'Duplicate email';
      if (r.level >= 6 && people.some((p) => p.level === r.level)) return `There is already an L${r.level}`;
      if (r.level === 8) return r.senior ? 'The L8 does not report to anyone, so leave “reports to” empty' : null;
      const need = SENIOR_LEVEL[r.level];
      if (!r.senior) return `“Reports to” is missing. It must be an L${need}`;
      const phone = normalizePhone(r.senior), email = normalizeEmail(r.senior), name = r.senior.toLowerCase();
      const match = people.filter((p) => p.level === need && (phone ? p.phone === phone : email ? p.email === email : p.name.toLowerCase() === name));
      if (!match.length) return `No valid L${need} found for “${r.senior}”`;
      if (match.length > 1) return `More than one L${need} is called “${r.senior}”. Use their phone number instead`;
      r.seniorPhone = match[0].phone; r.seniorName = match[0].name;
      return null;
    })();
    if (!r.error) { phones.add(r.phone); emails.add(r.email); people.push(r); }
  }
  return checked;
}

export async function saveRows(input, sendNow) {
  const good = (await checkRows(input)).filter((r) => !r.error).sort((a, b) => b.level - a.level);
  await tx(async (c) => {
    for (const r of good) {
      // A rejected registration does not hold on to its phone or email.
      await c.query(`delete from users where status='rejected' and (phone=$1 or email=$2)`, [r.phone, r.email]);
      const u = (await c.query(
        `insert into users (name, phone, email, college, level, parent_id, status, must_change_password)
         values ($1,$2,$3,$4,$5,(select id from users where phone=$6),'active',true) returning id`,
        [r.name, r.phone, r.email, r.college, r.level, r.seniorPhone || null])).rows[0];
      if (sendNow) await queueEmail(c, 'welcome', u.id, r.email);
    }
  });
  return good.length;
}

export async function templateSheet() {
  const book = new ExcelJS.Workbook(), s = book.addWorksheet('Volunteers');
  s.addRow(COLUMNS).font = { bold: true };
  s.columns.forEach((c, i) => { c.width = [24, 16, 30, 24, 8, 24][i]; c.numFmt = '@'; });
  return Buffer.from(await book.xlsx.writeBuffer());
}
