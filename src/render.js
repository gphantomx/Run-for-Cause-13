// Draws the pass, receipt, ID card and logos as PNG images on the server.
import { createCanvas, GlobalFonts, loadImage } from '@napi-rs/canvas';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { one } from './db.js';
import { eventDate, levelTitle, setting } from './settings.js';
import { UserError, dateOnly, dateTime, num, rupees, volunteerId } from './util.js';

const dir = fileURLToPath(new URL('../public/fonts/', import.meta.url));
// One family per script and weight, so weights always resolve to the right file.
for (const f of readdirSync(dir)) {
  const m = f.match(/^anek-\w+-([a-z-]+)-(\d+)-normal\.woff2$/);
  if (m) GlobalFonts.registerFromPath(dir + f, `A${m[2]}-${m[1]}`);
}
const font = (size, w = 400) => `${size}px ${['latin', 'latin-ext', 'telugu', 'devanagari'].map((s) => `"A${w}-${s}"`).join(', ')}`;

const NAVY = '#081427', GOLD = '#ffc72c', PAPER = '#f5f7fa', MUTED = '#b4c6de', INKSOFT = '#4b5f7c';

const asset = (name) => readFileSync(new URL(`../assets/${name}.png`, import.meta.url));
// The logos the portal ships with. An upload under Website content replaces one.
export const LOGOS = { vision2030: asset('logos/vision2030'), rfc13: asset('logos/rfc13'), years17: asset('logos/years17') };
const SKYLINE = await loadImage(asset('skyline'));

export async function logoPng(key) {
  return (await one('select png from logos where key=$1', [key]))?.png ?? LOGOS[key];
}

export async function cleanLogo(buffer) {
  const png = buffer.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  if (!png && !jpegSize(buffer)) throw new UserError('Please upload a PNG or JPEG image.');
  const img = await loadImage(buffer).catch(() => { throw new UserError('That image could not be read.'); });
  const k = Math.min(1, 900 / Math.max(img.width, img.height));
  const c = createCanvas(Math.max(1, Math.round(img.width * k)), Math.max(1, Math.round(img.height * k)));
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.toBuffer('image/png');
}

function jpegSize(b) {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  for (let i = 2; i + 9 < b.length && b[i] === 0xff;) {
    const m = b[i + 1];
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
    i += 2 + b.readUInt16BE(i + 2);
  }
  return null;
}

function fitText(x, text, cx, y, max, size, weight) {
  for (; size > 22; size -= 2) { x.font = font(size, weight); if (x.measureText(text).width <= max) break; }
  if (x.measureText(text).width > max) {
    while (text && x.measureText(`${text}…`).width > max) text = text.slice(0, -1);
    text += '…';
  }
  x.fillText(text, cx, y);
}

// Vision 2030 left, RFC 13 centred, 17 Years right.
async function sheet(W, H, top = 0) {
  const c = createCanvas(W, H), x = c.getContext('2d');
  x.fillStyle = NAVY; x.fillRect(0, 0, W, H);
  const skyH = Math.round(W * SKYLINE.height / SKYLINE.width);
  x.drawImage(SKYLINE, 0, H - skyH, W, skyH);
  const place = async (key, cx, w, h) => {
    const img = await loadImage(await logoPng(key));
    const k = Math.min(w / img.width, h / img.height);
    x.drawImage(img, cx - img.width * k / 2, top + 131 - img.height * k / 2, img.width * k, img.height * k);
  };
  await place('vision2030', 170, 210, 160);
  await place('rfc13', W / 2, 320, 234);
  await place('years17', W - 170, 210, 180);
  x.fillStyle = GOLD; x.fillRect(60, top + 262, W - 120, 4);
  x.textAlign = 'center';
  return { c, x };
}

function panel(x, X, Y, W, H) {
  x.fillStyle = PAPER; x.beginPath(); x.roundRect(X, Y, W, H, 28); x.fill();
  // Pin holes, like a runner's bib.
  x.fillStyle = NAVY;
  for (const [a, b] of [[34, 34], [W - 34, 34], [34, H - 34], [W - 34, H - 34]]) { x.beginPath(); x.arc(X + a, Y + b, 11, 0, 7); x.fill(); }
}

function pairs(x, W, y, list) {
  list.forEach(([label, value], i) => {
    const cx = i % 2 ? W * 0.73 : W * 0.27, cy = y + Math.floor(i / 2) * 104;
    x.fillStyle = MUTED; x.font = font(28, 400); x.fillText(label, cx, cy);
    x.fillStyle = '#fff'; fitText(x, value, cx, cy + 44, W * 0.42, 40, 600);
  });
}

export async function passPng(sale) {
  const W = 1000, H = 1500, { c, x } = await sheet(W, H);
  panel(x, 60, 300, 880, 800);
  x.fillStyle = NAVY; fitText(x, sale.buyer_name, W / 2, 380, 740, 60, 800);
  const qr = await loadImage(await QRCode.toBuffer(`RFC13:${sale.pass_token}`, { width: 520, margin: 2, errorCorrectionLevel: 'M', color: { light: PAPER, dark: NAVY } }));
  x.drawImage(qr, W / 2 - 260, 405, 520, 520);
  x.fillStyle = NAVY; fitText(x, `Admits ${sale.units}`, W / 2, 1005, 740, 84, 800);
  x.fillStyle = INKSOFT; x.font = font(30, 400); x.fillText(sale.units === 1 ? '1 pass on this booking' : `${sale.units} passes on this booking`, W / 2, 1055);
  pairs(x, W, 1165, [['Date', eventDate()], ['Venue', setting('venue')], ['Booking number', sale.doc_number], ['Volunteer', sale.volunteer_name]]);
  x.fillStyle = MUTED; x.font = font(26, 400); x.fillText('Show this QR at the gate. Keep it private: anyone who has it could use it.', W / 2, 1440);
  return c.toBuffer('image/png');
}

export async function receiptPng(sale) {
  const W = 1000, H = 1240, { c, x } = await sheet(W, H);
  panel(x, 60, 300, 880, 420);
  x.fillStyle = INKSOFT; x.font = font(34, 400); x.fillText('Thank you for your donation', W / 2, 385);
  x.fillStyle = NAVY; fitText(x, sale.buyer_name, W / 2, 455, 740, 60, 800);
  fitText(x, rupees(sale.amount_paise), W / 2, 605, 740, 140, 800);
  x.fillStyle = INKSOFT; x.font = font(34, 400); x.fillText(sale.units === 1 ? '1 unit' : `${sale.units} units`, W / 2, 665);
  pairs(x, W, 800, [['Receipt number', sale.doc_number], ['Date', dateTime(sale.paid_at)], ['Razorpay payment ID', sale.payment_id], ['Volunteer', sale.volunteer_name]]);
  x.fillStyle = MUTED; x.font = font(26, 400);
  x.fillText('Your support helps RFC 13, Run for a Cause, by Street Cause.', W / 2, 1100);
  x.fillText('This receipt is not an entry pass and is not an 80G tax certificate.', W / 2, 1140);
  return c.toBuffer('image/png');
}

export async function idCardPng(user) {
  const W = 1000, H = 1400, { c, x } = await sheet(W, H);
  panel(x, 60, 300, 880, 910);
  x.fillStyle = INKSOFT; x.font = font(34, 600); x.fillText('Volunteer number', W / 2, 390);
  x.fillStyle = NAVY; fitText(x, volunteerId(user.volunteer_no), W / 2, 590, 780, 230, 800);
  fitText(x, user.name, W / 2, 755, 780, 84, 800);
  x.font = font(50, 800);
  const label = levelTitle(user.level) ? `L${user.level}  ${levelTitle(user.level)}` : `L${user.level}  Volunteer`;
  const w = Math.min(760, x.measureText(label).width + 90);
  x.fillStyle = GOLD; x.beginPath(); x.roundRect(W / 2 - w / 2, 805, w, 86, 12); x.fill();
  x.fillStyle = NAVY; fitText(x, label, W / 2, 866, w - 40, 50, 800);
  x.fillStyle = INKSOFT; x.font = font(32, 400);
  x.fillText('Phone', W * 0.29, 1015); x.fillText('Senior', W * 0.71, 1015);
  x.fillStyle = NAVY; fitText(x, user.phone, W * 0.29, 1070, 380, 48, 600); fitText(x, user.senior_name || 'None', W * 0.71, 1070, 380, 48, 600);
  x.fillStyle = MUTED; x.font = font(32, 400); x.fillText(`Run for a Cause  ·  ${eventDate()}`, W / 2, 1315);
  return c.toBuffer('image/png');
}

// A leaderboard as a 9:16 phone story. The top stays clear of the bar that story apps draw there.
// people: [{ place, name, all_units, lines }] where lines are the small lines under the name.
export async function storyPng({ title, part, people }) {
  const W = 1080, H = 1920, { c, x } = await sheet(W, H, 100);
  x.fillStyle = '#fff'; fitText(x, title, W / 2, 462, 960, 84, 800);
  x.fillStyle = MUTED; x.font = font(32, 400); x.fillText(['Units sold', dateOnly(new Date()), part].filter(Boolean).join('  ·  '), W / 2, 512);
  const list = people.slice(0, 50), cols = list.length > 12 ? 2 : 1, perCol = Math.ceil(list.length / cols), extra = list[0]?.lines.length ?? 0;
  const top = 545, row = Math.min(extra ? 118 : 108, 1180 / Math.max(perCol, 1)), size = extra ? row * (extra > 1 ? 0.3 : 0.37) : Math.min(46, row * 0.7), small = row * (extra > 1 ? 0.21 : 0.25), gap = 24;
  const colW = (W - 80 - gap * (cols - 1)) / cols, badge = extra > 1 ? 58 : size * 1.7;
  if (!list.length) { x.fillStyle = '#fff'; x.font = font(44, 600); x.fillText('No paid sales yet', W / 2, 900); }
  for (let k = 0; k < cols && list.length; k++) { x.fillStyle = PAPER; x.beginPath(); x.roundRect(40 + k * (colW + gap), top, colW, perCol * row + 20, 24); x.fill(); }
  list.forEach((p, i) => {
    const X = 40 + Math.floor(i / perCol) * (colW + gap), mid = top + 10 + (i % perCol + 0.5) * row, left = X + 28 + badge;
    if (extra && i % perCol) { x.fillStyle = '#ccd6e4'; x.fillRect(left, mid - row / 2 - 1, X + colW - 20 - left, 2); }
    const step = small * (extra > 1 ? 1.03 : 1.12), y = mid + size * 0.33 - extra * step / 2;
    if (p.place <= 3) { x.fillStyle = GOLD; x.beginPath(); x.roundRect(X + 14, mid - row * 0.43, badge, row * 0.86, 10); x.fill(); }
    x.fillStyle = NAVY; x.textAlign = 'center'; x.font = font(size, 800); x.fillText(String(p.place), X + 14 + badge / 2, mid + size * 0.33);
    x.textAlign = 'right'; const units = num(p.all_units), w = x.measureText(units).width; x.fillText(units, X + colW - 20, mid + size * 0.33);
    const room = X + colW - 20 - w - 16 - left;
    x.textAlign = 'left'; fitText(x, p.name, left, y, room, size, 600);
    x.fillStyle = INKSOFT; p.lines.forEach((t, k) => fitText(x, t, left, y + (k + 1) * step, room, small, 400));
  });
  x.textAlign = 'center'; x.fillStyle = '#fff'; x.font = font(38, 600); x.fillText(`Run for a Cause  ·  ${eventDate()}`, W / 2, 1850);
  return c.toBuffer('image/png');
}
