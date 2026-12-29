// Runs the real portal against a throwaway Postgres database, a fake Razorpay and a fake mail server.
// TEST_DATABASE_URL must point to a database whose name ends in _test. It is wiped.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import ExcelJS from 'exceljs';
import pg from 'pg';
import { SMTPServer } from 'smtp-server';
import { fakeRazorpay } from '../scripts/fake-razorpay.js';

const DB = process.env.TEST_DATABASE_URL || 'postgres://postgres@localhost:5433/rfc13_test';
assert.match(new URL(DB).pathname, /_test$/);
const APP = 'http://localhost:4100', SECRET = 'whsec';
const mails = [];
let app, smtp, rzp, db;
const wait = async (fn, what, ms = 15000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`Timed out: ${what}`); await new Promise((r) => setTimeout(r, 100)); } };
const q1 = async (sql, p) => (await db.query(sql, p)).rows[0];
const mailTo = (to, subject) => wait(() => mails.findLast((m) => m.to === to && subject.test(m.raw)), `mail ${subject} to ${to}`);

class Browser {
  cookie = '';
  async go(path, { method = 'GET', body, headers = {}, raw } = {}) {
    const r = await fetch(APP + path, { method, redirect: 'manual', headers: { cookie: this.cookie, ...(method === 'POST' ? { origin: APP } : {}), ...headers }, body: raw ?? (body && new URLSearchParams(body)) });
    const c = r.headers.getSetCookie().at(-1); if (c) this.cookie = c.split(';')[0];
    const buf = Buffer.from(await r.arrayBuffer());
    return { status: r.status, to: r.headers.get('location'), text: buf.toString(), buf, type: r.headers.get('content-type') };
  }
  post(path, body = {}) { return this.go(path, { method: 'POST', body }); }
}
const people = {};
async function finishOnboarding(b) {
  assert.equal((await b.go('/sales/new')).to, '/welcome/terms');
  assert.equal((await b.post('/welcome/terms', { accept: 'yes' })).to, '/id-card');
}
async function firstLogin(name, phone, email) {
  const mail = await mailTo(email, /Your RFC 13 volunteer login/);
  const temp = mail.raw.match(/Temporary password: (\S+)/)[1];
  const b = new Browser();
  assert.equal((await b.post('/login', { phone, password: temp })).to, '/dashboard');
  assert.equal((await b.go('/dashboard')).to, '/welcome/password');
  assert.equal((await b.post('/welcome/password', { password: temp, confirm: temp })).status, 400);
  assert.equal((await b.post('/welcome/password', { password: 'my-own-pass', confirm: 'my-own-pass' })).to, '/welcome/terms');
  await finishOnboarding(b);
  people[name] = b;
}
async function sell(b, over = {}) {
  const id = randomUUID();
  const r = await b.post('/sales', { id, name: 'Asha Buyer', phone: '98480 22338', email: 'asha@buyer.test', type: 'pass', quantity: '1', method: 'qr', ...over });
  assert.equal(r.to, `/sales/${id}`, r.text.match(/role="alert">([^<]+)/)?.[1]);
  return q1('select * from sales where id=$1', [id]);
}
const sale = (id) => q1('select * from sales where id=$1', [id]);
const sheet = async (buf) => { const w = new ExcelJS.Workbook(); await w.xlsx.load(buf); const out = []; w.worksheets[0].eachRow((r) => out.push(r.values.slice(1))); return out; };
const upload = (b, data) => { const f = new FormData(); f.set('sheet', new Blob([data]), 'people.xlsx'); return b.go('/admin/import', { method: 'POST', raw: f }); };

before(async () => {
  db = new pg.Pool({ connectionString: DB });
  await db.query('drop schema public cascade; create schema public');
  smtp = new SMTPServer({ authOptional: true, disabledCommands: ['STARTTLS', 'AUTH'], onData(s, session, done) {
    let raw = ''; s.on('data', (d) => { raw += d; }); s.on('end', () => { mails.push({ to: session.envelope.rcptTo[0].address, raw: raw.replace(/=\r?\n/g, '').replace(/=3D/g, '=') }); done(); });
  } });
  await new Promise((r) => smtp.listen(4125, r));
  rzp = await fakeRazorpay({ port: 4101, appUrl: APP, webhookSecret: SECRET });
  const env = { ...process.env, PORT: '4100', BASE_URL: APP, DATABASE_URL: DB, RAZORPAY_API_BASE: 'http://localhost:4101/v1', RAZORPAY_KEY_ID: 'rzp_test_x', RAZORPAY_KEY_SECRET: 'y', RAZORPAY_WEBHOOK_SECRET: SECRET, SMTP_HOST: '127.0.0.1', SMTP_PORT: '4125', MAIL_PER_MINUTE: '6000' };
  app = spawn('node', ['server.js'], { env, stdio: ['ignore', 'inherit', 'inherit'] });
  await wait(() => fetch(`${APP}/healthz`).then((r) => r.ok, () => false), 'app start');
  const out = await new Promise((resolve) => { let t = ''; const p = spawn('node', ['scripts/create-admin.js', 'admin@sc.test'], { env }); p.stdout.on('data', (d) => { t += d; }); p.on('close', () => resolve(t)); });
  const b = new Browser();
  assert.equal((await b.post('/admin/login', { email: 'admin@sc.test', password: out.match(/Password: (\S+)/)[1] })).to, '/admin');
  people.admin = b;
});
after(async () => { app?.kill(); rzp?.close(); smtp?.close(); await db?.end(); });

test('sheet import creates correct accounts and reporting lines, and rejects bad rows', async () => {
  const w = new ExcelJS.Workbook(), s = w.addWorksheet('x');
  s.addRows([['Name', 'Phone', 'Email', 'College', 'Level', 'Reports To'],
    ['One L1', 9000000005, 'l1@sc.test', 'CBIT', 'L1', '9000000004'], // junior listed before seniors
    ['Top Eight', '+91 9000000001', 'l8@sc.test', 'CBIT', 'L8', ''],
    ['Six', '9000000002', 'l6@sc.test', 'CBIT', 6, 'Top Eight'],
    ['Four A', '9000000003', 'l4a@sc.test', 'CBIT', 'L4', 'l6@sc.test'],
    ['Four B', '9000000013', 'l4b@sc.test', 'VNR', 'L4', '9000000002'],
    ['Two A', '9000000004', 'l2a@sc.test', 'CBIT', 'L2', 'Four A'],
    ['Two B', '9000000014', 'l2b@sc.test', 'VNR', 'L2', 'Four B'],
    ['Dup Phone', '9000000004', 'dup@sc.test', 'CBIT', 'L1', '9000000004'],
    ['Dup Email', '9000000099', 'L1@SC.test', 'CBIT', 'L1', '9000000004'],
    ['No Senior', '9000000098', 'ns@sc.test', 'CBIT', 'L1', '9999999999'],
    ['Wrong Senior', '9000000097', 'ws@sc.test', 'CBIT', 'L1', '9000000003'],
    ['Second Six', '9000000096', 's6@sc.test', 'CBIT', 'L6', 'Top Eight']]);
  const r = await upload(people.admin, Buffer.from(await w.xlsx.writeBuffer()));
  assert.match(r.text, /Ready to add<\/dt><dd>7</); assert.match(r.text, /Rejected<\/dt><dd>5</);
  assert.equal((await q1('select count(*)::int n from users')).n, 0, 'nothing saved before confirming');
  const action = r.text.match(/action="(\/admin\/import\/[^"]+)"/)[1];
  assert.match((await people.admin.post(action, { send: 'yes' })).text, /7 people were added/);
  assert.equal((await people.admin.post(action, { send: 'yes' })).status, 400, 'cannot confirm twice');
  const { rows } = await db.query('select u.name, p.name senior from users u left join users p on p.id=u.parent_id');
  assert.deepEqual(Object.fromEntries(rows.map((x) => [x.name, x.senior])), { 'Top Eight': null, Six: 'Top Eight', 'Four A': 'Six', 'Four B': 'Six', 'Two A': 'Four A', 'Two B': 'Four B', 'One L1': 'Two A' });
});

test('first login sets a password, accepts the terms and produces the ID card', async () => {
  await Promise.all([['l8', 1], ['l6', 2], ['l4a', 3], ['l4b', 13], ['l2a', 4], ['l2b', 14], ['l1', 5]].map(([n, d]) => firstLogin(n, String(9000000000 + d), `${n}@sc.test`)));
  const card = await people.l1.go('/id-card.png');
  assert.equal(card.type, 'image/png'); assert.ok(card.buf.length > 20000);
});

test('a new L1 registers, only their own L2 can approve, then they log in', async () => {
  const b = new Browser(), l2a = await q1(`select id from users where name='Two A'`);
  const form = { name: 'New <b>One</b>', phone: '9100000001', email: 'new@sc.test', college: 'CBIT', senior: l2a.id, password: 'chosen-pass', confirm: 'chosen-pass' };
  assert.match((await b.post('/register', form)).text, /Request sent/);
  assert.match((await b.post('/register', form)).text, /already registered/);
  assert.equal((await b.post('/login', { phone: form.phone, password: form.password })).status, 403);
  await mailTo('l2a@sc.test', /wants to join your team/);
  const { id } = await q1(`select id from users where phone='9100000001'`);
  assert.equal((await people.l2b.post(`/approvals/${id}`, { decision: 'approve' })).status, 404);
  assert.equal((await people.l4a.post(`/approvals/${id}`, { decision: 'approve' })).status, 403);
  const list = await people.l2a.go('/approvals');
  assert.ok(list.text.includes('New &lt;b&gt;One') && !list.text.includes('New <b>One'));
  assert.equal((await people.l2a.post(`/approvals/${id}`, { decision: 'approve' })).to, '/approvals?ok=approved');
  assert.equal((await b.post('/login', { phone: form.phone, password: form.password })).to, '/dashboard');
  await finishOnboarding(b);
  people.new = b;
  // Everyone active has their own number, and it cannot be changed.
  const n = await q1(`select count(*)::int active, count(distinct volunteer_no)::int numbers from users where status='active'`);
  assert.equal(n.active, 8); assert.equal(n.numbers, 8);
  const mine = (await q1('select volunteer_no from users where id=$1', [id])).volunteer_no;
  await db.query('update users set volunteer_no=999 where id=$1', [id]);
  assert.equal((await q1('select volunteer_no from users where id=$1', [id])).volunteer_no, mine);
  assert.ok((await b.go('/dashboard')).text.includes(`V${String(mine).padStart(4, '0')}`));
  assert.match((await people.admin.go(`/admin/people?q=v${String(mine).padStart(4, '0')}`)).text, /New &lt;b&gt;One/);
});

test('a ₹100 pass credits 1 unit once and emails the QR', async () => {
  const s = await sell(people.l1);
  assert.equal(s.status, 'pending');
  const { payment } = await rzp.pay(s.rzp_ref, { eventId: 'evt_one' });
  const p = await sale(s.id);
  assert.equal(p.status, 'paid'); assert.equal(p.units, 1); assert.match(p.doc_number, /^RFC13-P-\d{5}$/);
  // Same event again, then the same payment under a new event ID.
  const payload = { qr_code: { entity: rzp.items.get(s.rzp_ref) }, payment: { entity: payment } };
  assert.equal((await rzp.send('qr_code.credited', payload, { eventId: 'evt_one' })).text, 'duplicate');
  assert.equal((await rzp.send('qr_code.credited', payload)).text, 'duplicate');
  assert.match((await people.l1.go('/dashboard')).text, /<strong>1<\/strong>/);
  const m = await mailTo('asha@buyer.test', /Your RFC 13 pass/);
  assert.match(m.raw, /image\/png/);
  assert.equal(mails.filter((x) => x.to === 'asha@buyer.test').length, 1);
});

test('a ₹5,000 donation by link credits 50 units and emails a receipt only', async () => {
  const s = await sell(people.l2a, { type: 'donation', amount: '5000', method: 'link', email: 'donor@buyer.test' });
  await rzp.pay(s.rzp_ref);
  const p = await sale(s.id);
  assert.equal(p.status, 'paid'); assert.equal(p.units, 50); assert.equal(p.pass_token, null);
  await mailTo('donor@buyer.test', /Thank you for your RFC 13 donation/);
  assert.ok(!mails.some((m) => m.to === 'donor@buyer.test' && /Your RFC 13 pass/.test(m.raw)));
});

test('bad amounts, forged confirmations, mismatches and expiry credit nothing', async () => {
  for (const over of [{ type: 'donation', amount: '150' }, { type: 'donation', amount: '50' }, { quantity: '0' }, { quantity: '1.5' }, { quantity: '-1' }, { quantity: '2000' }, { email: 'nope' }, { phone: '123' }]) {
    assert.equal((await people.l1.post('/sales', { id: randomUUID(), name: 'X', phone: '9848022338', email: 'x@buyer.test', type: 'pass', quantity: '1', method: 'qr', ...over })).status, 400, JSON.stringify(over));
  }
  const s = await sell(people.l1);
  assert.equal((await rzp.pay(s.rzp_ref, { secret: 'wrong' })).reply.status, 400);
  assert.equal((await sale(s.id)).status, 'pending');
  const m = await sell(people.l1);
  await rzp.pay(m.rzp_ref, { amount: 100 });
  assert.equal((await sale(m.id)).status, 'mismatch');
  assert.match((await people.admin.go('/admin/transactions')).text, /Amount does not match/);
  const f = await sell(people.l1);
  assert.equal((await rzp.send('qr_code.credited', { qr_code: { entity: { id: f.rzp_ref } }, payment: { entity: { id: 'pay_f', status: 'failed', amount: 10000, currency: 'INR' } } })).text, 'not-captured');
  assert.equal((await sale(f.id)).status, 'pending');
  assert.equal((await rzp.send('payment_link.paid', { payment_link: { entity: { id: 'plink_other' } }, payment: { entity: { id: 'pay_o', status: 'captured', amount: 1, currency: 'INR' } } })).text, 'not-ours');
  assert.match((await people.l1.go('/dashboard')).text, /<strong>1<\/strong>/);
  await people.l1.post(`/sales/${f.id}/cancel`);
  assert.equal((await sale(f.id)).status, 'cancelled');
});

test('a missed webhook is recovered from the sale page, and double taps make one sale', async () => {
  const s = await sell(people.new, { quantity: '3' });
  await people.new.post('/sales', { id: s.id, name: 'Again', phone: '9848022338', email: 'x@buyer.test', type: 'pass', quantity: '9', method: 'qr' });
  assert.equal((await sale(s.id)).units, 3);
  await rzp.pay(s.rzp_ref, { webhook: false });
  assert.equal(JSON.parse((await people.new.go(`/sales/${s.id}/status`)).text).status, 'paid');
  const link = await sell(people.new, { method: 'link', quantity: '2' });
  await rzp.pay(link.rzp_ref, { webhook: false });
  assert.equal(JSON.parse((await people.new.go(`/sales/${link.id}/status`)).text).status, 'paid');
});

test('a full refund removes units; a partial one does not; order does not matter', async () => {
  const s = await sell(people.l2b, { quantity: '4' });
  const { payment } = await rzp.pay(s.rzp_ref);
  await rzp.refund(payment.id, 10000);
  assert.equal((await sale(s.id)).status, 'paid');
  await rzp.refund(payment.id, 30000);
  assert.equal((await sale(s.id)).status, 'refunded');
  assert.match((await people.l2b.go('/dashboard')).text, /<strong>0<\/strong>/);
  assert.equal((await people.l2b.go(`/sales/${s.id}/document`)).status, 404);
  assert.equal((await people.l2b.post(`/sales/${s.id}/resend`)).status, 400);
  const e = await sell(people.l2b);
  const early = await rzp.pay(e.rzp_ref, { webhook: false });
  await rzp.refund(early.payment.id);
  await rzp.send('qr_code.credited', { qr_code: { entity: { id: e.rzp_ref } }, payment: { entity: early.payment } });
  assert.equal((await sale(e.id)).status, 'refunded');
});

test('dashboards show passes, donations and total units', async () => {
  const strip = (s) => Number(s.replace(/<small>.*/, '').replace(/[^\d]/g, ''));
  const own = async () => [...(await people.l1.go('/dashboard')).text.matchAll(/<dt>(?:Passes|Donations|Total units)<\/dt><dd>([\d,]+)</g)].map((m) => strip(m[1]));
  const senior = async (label) => [...(await people.l2a.go('/dashboard')).text.match(new RegExp(`<th scope="row">${label}</th>(.*?)</tr>`))[1].matchAll(/<td class="n">(.*?)<\/td>/g)].map((m) => strip(m[1]));
  const headline = async (who) => strip((await who.go('/dashboard')).text.match(/<strong>([\d,]+)<\/strong>/)[1]);
  const read = async () => [await own(), await senior('Total team sales'), await senior('Individual sales'), await senior('Total sales')];
  const before = await read();
  await rzp.pay((await sell(people.l1, { quantity: '3' })).rzp_ref);
  await rzp.pay((await sell(people.l1, { type: 'donation', amount: '500' })).rzp_ref);
  await sell(people.l1, { quantity: '7' }); // not paid, so not counted
  const after = await read();
  assert.deepEqual(after.map((r, i) => r.map((n, k) => n - before[i][k])), [[3, 5, 8], [3, 5, 8], [0, 0, 0], [3, 5, 8]]);
  assert.equal(await headline(people.l1), after[0][2]);
  assert.equal(await headline(people.l2a), after[3][2]); // a senior's big number is Total sales
  for (const [passes, donations, total] of after) assert.equal(passes + donations, total);
});

test('seniors drill down one level at a time and every total adds up', async () => {
  const id = async (name) => (await q1('select id from users where name=$1', [name])).id;
  const cell = (s) => Number(s.replace(/<small>.*/, '').replace(/[^\d]/g, ''));
  const counts = (text, label) => [...text.match(new RegExp(`<th scope="row">${label}</th>(.*?)</tr>`))[1].matchAll(/<td class="n">(.*?)<\/td>/g)].map((m) => cell(m[1]));
  const below = (text) => [...text.matchAll(/<tr><td><a href="\/team\/([\w-]+)">.*?<\/tr>/g)].map((m) => ({ id: m[1], units: cell([...m[0].matchAll(/<td class="n">(.*?)<\/td>/g)].at(-1)[1]) }));
  const levels = Object.fromEntries((await db.query('select id, level, parent_id from users')).rows.map((u) => [u.id, u]));
  const walk = async (path, level, who) => {
    const { status, text } = await who.go(path); assert.equal(status, 200);
    if (level === 1) return;
    const [team, own, total] = ['Total team sales', 'Individual sales', 'Total sales'].map((l) => counts(text, l)), list = below(text);
    team.forEach((n, i) => assert.equal(n + own[i], total[i]));
    assert.equal(list.reduce((n, p) => n + p.units, 0), team[2]);
    for (const p of list) { assert.equal(levels[p.id].level, { 8: 6, 6: 4, 4: 2, 2: 1 }[level]); await walk(`/team/${p.id}`, levels[p.id].level, who); }
    return list.length;
  };
  assert.ok(await walk('/team', 8, people.l8)); assert.ok(await walk('/team', 6, people.l6)); assert.ok(await walk('/team', 4, people.l4a)); assert.ok(await walk('/team', 2, people.l2a));
  assert.equal((await people.l6.go('/team/all')).status, 200);
  const l1 = (await people.l8.go(`/team/${await id('One L1')}`)).text.match(/<p class="crumbs">.*?<\/p>/)[0];
  assert.equal([...l1.matchAll(/<a /g)].length, 4); // My Team, then the L6, L4 and L2
});

test('leaderboards: L2 top 10, L4 board, L6 story images', async () => {
  const l2 = (await people.l2a.go('/dashboard')).text;
  assert.match(l2, /Your top 10 L1s/); assert.match(l2, /One L1/); assert.doesNotMatch(l2, /href="\/leaderboard"/);
  assert.equal((await people.l2a.go('/leaderboard')).status, 403);
  assert.match((await people.l4a.go('/dashboard')).text, /href="\/leaderboard">Leaderboard/);
  const four = (await people.l4a.go('/leaderboard')).text;
  assert.match(four, /L2 Leaderboard/); assert.match(four, /Top 20 L1s/); assert.match(four, /Two A/);
  assert.match(four, /<b>Two A<\/b><small>L4 Four A<\/small><small>CBIT<\/small>/); assert.match(four, /<b>One L1<\/b><small>L2 Two A · L4 Four A<\/small><small>CBIT<\/small>/);
  assert.match(l2, /<b>One L1<\/b><small>L2 Two A · L4 Four A<\/small><small>CBIT/);
  assert.doesNotMatch(four, /Two B|data-share/); // another L4's team, and no story images
  assert.equal((await people.l4a.go('/leaderboard/l2.png')).status, 403);
  const six = (await people.l6.go('/leaderboard')).text;
  for (const t of ['L4 Leaderboard', 'Top 10 L2s', 'Top 50 L1s', 'Four A', 'Four B']) assert.ok(six.includes(t), t);
  for (const who of [people.l6, people.l8]) for (const b of ['l4', 'l2', 'l1']) {
    const r = await fetch(`${APP}/leaderboard/${b}.png`, { headers: { cookie: who.cookie ?? '' } });
    assert.equal(r.status, 200); const png = Buffer.from(await r.arrayBuffer());
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1080, 1920]);
  }
  assert.equal((await people.l6.go('/leaderboard/l6.png')).status, 404);
});

test('each senior sees how many people of each level are under them', async () => {
  const shown = (text) => Object.fromEntries([...text.matchAll(/<dt>L(\d)s<\/dt><dd>(\d+)<\/dd>/g)].map((m) => [m[1], Number(m[2])]));
  const real = async (name) => Object.fromEntries((await db.query(`with recursive t as (select id from users where name=$1 union all select u.id from users u join t on u.parent_id=t.id)
    select level, count(*)::int n from users join t using (id) where status='active' and name<>$1 group by level`, [name])).rows.map((r) => [r.level, r.n]));
  for (const [who, name, levels] of [['l8', 'Top Eight', [6, 4, 2, 1]], ['l6', 'Six', [4, 2, 1]], ['l4a', 'Four A', [2, 1]], ['l2a', 'Two A', [1]], ['l2b', 'Two B', [1]]]) {
    const want = await real(name), expected = Object.fromEntries(levels.map((l) => [l, want[l] ?? 0]));
    for (const path of ['/dashboard', '/team']) { const { text } = await people[who].go(path); if (path === '/dashboard' || !text.includes('No one reports')) assert.deepEqual(shown(text), expected, `${who} ${path}`); }
    if (who !== 'l8') assert.deepEqual(shown((await people.l8.go(`/team/${(await q1('select id from users where name=$1', [name])).id}`)).text), expected);
  }
  const l2 = await q1(`select id from users where name='Two A'`), before = shown((await people.l2a.go('/dashboard')).text)[1];
  await db.query(`insert into users (name, phone, email, college, level, parent_id, status, password_hash) values ('Waiting One','9000000777','w1@sc.test','CBIT',1,$1,'pending','x')`, [l2.id]);
  const { text } = await people.l2a.go('/dashboard');
  assert.equal(shown(text)[1], before); assert.match(text, /\+ 1 waiting for approval/);
  await db.query(`delete from users where name='Waiting One'`);
});

test('each level sees only what it is allowed to', async () => {
  const s = await sell(people.l1);
  await rzp.pay(s.rzp_ref);
  const see = async (n) => (await people[n].go(`/sales/${s.id}`)).status;
  assert.deepEqual(await Promise.all(['l1', 'l2a', 'l4a', 'l6', 'l8', 'l2b', 'l4b', 'new'].map(see)), [200, 200, 200, 200, 200, 404, 404, 404]);
  assert.equal((await people.l2a.go(`/sales/${s.id}/document`)).status, 403);
  assert.equal((await people.l2a.post(`/sales/${s.id}/resend`)).status, 403);
  assert.equal((await people.l1.go('/team')).status, 403);
  const l1 = await q1(`select id from users where name='One L1'`);
  assert.equal((await people.l2a.go(`/team/${l1.id}`)).status, 200);
  assert.equal((await people.l2b.go(`/team/${l1.id}`)).status, 404);
  assert.equal((await people.l4a.go('/reports/volunteers.xlsx')).status, 403);
  assert.equal((await people.l6.go('/admin/people')).status, 403);
  assert.equal((await people.l6.post('/admin/people', {})).status, 403);
  assert.equal((await people.l1.go(`/admin/people/${l1.id}/id-card.png`)).status, 403);
  const anon = new Browser();
  for (const p of ['/dashboard', '/sales', `/sales/${s.id}`, '/id-card.png', '/reports/sales.xlsx', '/resources/l1-kit']) assert.equal((await anon.go(p)).to, '/login', p);
  assert.equal((await anon.go('/admin/reports/sales.xlsx')).to, '/admin/login');
  for (const p of ['about', 'contact', 'pricing', 'terms', 'privacy', 'refunds']) assert.equal((await anon.go(`/${p}`)).status, 200);
});

test('volunteer, pass and donation reports have every field, dates and matching counts', async () => {
  const book = async (who, path) => { const r = await people[who].go(path); assert.equal(r.status, 200, path); const b = new ExcelJS.Workbook(); await b.xlsx.load(r.buf); return b; };
  const table = (b, name) => { const [h, ...list] = b.getWorksheet(name).getSheetValues().slice(1); return list.map((r) => Object.fromEntries(h.slice(1).map((k, i) => [k, r[i + 1]]))); };
  const add = (list, k) => list.reduce((n, r) => n + r[k], 0);
  for (const [kind, type, name, units] of [['passes', 'pass', 'Pass sales', 'Passes'], ['donations', 'donation', 'Donations', 'Units']]) {
    const b = await book('l8', `/reports/${kind}.xlsx`), list = table(b, name), real = await q1(`select count(*)::int n, sum(units)::int units from sales where status='paid' and type=$1`, [type]);
    const paid = list.filter((r) => r.Status === 'Paid');
    assert.equal(paid.length, real.n); assert.equal(add(paid, units), real.units);
    for (const sheetName of ['By day', 'By hour']) assert.equal(add(table(b, sheetName), units), real.units, sheetName);
    const s = await q1(`select *, to_char(paid_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD') d, extract(epoch from (paid_at at time zone 'Asia/Kolkata')::time)::float8 t from sales where payment_id=$1`, [paid[0]['Razorpay payment ID']]);
    assert.equal(paid[0][type === 'pass' ? 'Sale date' : 'Donation date'].toISOString().slice(0, 10), s.d);
    const time = paid[0][type === 'pass' ? 'Sale time' : 'Donation time'];
    assert.ok(Math.abs((time instanceof Date ? (time.getTime() / 1000 + 86400 * 25569) % 86400 : time * 86400) - s.t) < 2);
    assert.equal(paid[0].Email, s.buyer_email); assert.ok(paid[0]['Sale started'] instanceof Date && paid[0]['Payment confirmed'] instanceof Date);
    assert.match((await people.l1.go(`/reports/${kind}`)).text, /By hour/);
    assert.match((await people.admin.go(`/admin/reports/${kind}?from=2020-01-01&to=2020-01-02`)).text, /Nothing in these dates/);
    assert.equal((await people.l1.go(`/reports/${kind}?from=x&to=2020-99-99`)).status, 200);
  }
  const own = table(await book('l4b', '/reports/passes.xlsx'), 'Pass sales');
  assert.ok(own.every((r) => /Four B|Two B/.test(r.L4 + r.Volunteer))); // never another L4's team
  const vols = table(await book('admin', '/admin/reports/volunteers.xlsx'), 'Volunteers');
  assert.equal(vols.length, (await q1('select count(*)::int n from users')).n);
  for (const r of vols) assert.equal(r['Individual sales (units)'] + r['Total team sales (units)'], r['Total sales (units)']);
  const top = vols.find((r) => r.Level === 'L8');
  assert.equal(top['Total sales (units)'], (await q1(`select sum(units)::int n from sales where status='paid'`)).n);
  assert.ok(vols.every((r) => r['Registered date'] instanceof Date)); assert.ok(vols.filter((r) => r['Account status'] === 'Active').every((r) => r['Approved / activated'] instanceof Date));
  assert.equal(vols.find((r) => r.Name === 'Two A')['Joined by'], 'Sheet or Admin'); assert.ok(vols.some((r) => r['Joined by'] === 'Own registration'));
  assert.ok(!JSON.stringify(vols).includes('scrypt') && !Object.keys(top).some((k) => /password/i.test(k)));
  assert.equal((await people.l4a.go('/reports/volunteers')).status, 403); assert.equal((await people.l6.go('/reports/volunteers')).status, 200); assert.equal((await people.l6.go('/reports/nothing')).status, 404);
});

test('Excel reports hold only the allowed rows', async () => {
  const count = async (n, path) => (await sheet((await people[n].go(path)).buf)).length - 1;
  const total = (await q1('select count(*)::int n from sales')).n;
  assert.equal(await count('l8', '/reports/sales.xlsx'), total);
  assert.equal(await count('admin', '/admin/reports/sales.xlsx'), total);
  const { n } = await q1(`select count(*)::int n from sales s join users u on u.id=s.volunteer_id where u.name in ('Two B','Four B')`);
  assert.equal(await count('l4b', '/reports/sales.xlsx'), n);
  const rows = await sheet((await people.l1.go('/reports/sales.xlsx')).buf);
  assert.deepEqual(rows[0], ['Date', 'Buyer', 'Phone', 'Type', 'Units', 'Amount', 'Volunteer', 'L2', 'L4', 'Payment ID', 'Status']);
  assert.ok(rows.slice(1).every((r) => r[6] === 'One L1' && r[7] === 'Two A' && r[8] === 'Four A'));
  const vols = (await people.l6.go('/reports/volunteers.xlsx')).buf;
  const b = new ExcelJS.Workbook(); await b.xlsx.load(vols);
  assert.equal(b.getWorksheet('Volunteers').rowCount, 9);
});

test('resources follow the level', async () => {
  const { rows } = await db.query('select key from resources');
  await people.admin.post('/admin/resources', Object.fromEntries(rows.map((r) => [r.key, `https://example.org/${r.key}`])));
  assert.ok(!(await people.l1.go('/resources')).text.includes('L2 Kit'));
  assert.equal((await people.l1.go('/resources/l2-kit')).status, 404);
  assert.equal((await people.l2a.go('/resources/l2-kit')).to, 'https://example.org/l2-kit');
  assert.equal((await people.admin.post('/admin/resources', { 'l1-kit': 'javascript:alert(1)' })).status, 400);
});

test('forgot password never reveals accounts, and its link works once', async () => {
  const b = new Browser();
  const yes = await b.post('/forgot', { phone: '9000000014' }), no = await b.post('/forgot', { phone: '9888888888' });
  assert.equal(yes.text, no.text); assert.equal(yes.status, no.status);
  const t = (await mailTo('l2b@sc.test', /Reset your RFC 13 password/)).raw.match(/reset\?t=([\w-]+)/)[1];
  assert.equal((await b.post('/reset', { t, password: 'brand-new-1', confirm: 'brand-new-1' })).to, '/login?ok=reset');
  assert.equal((await b.post('/reset', { t, password: 'brand-new-2', confirm: 'brand-new-2' })).status, 400);
  assert.equal((await people.l2b.go('/dashboard')).to, '/login', 'old sessions end');
  assert.equal((await people.l2b.post('/login', { phone: '9000000014', password: 'brand-new-1' })).to, '/dashboard');
});

test('Admin can move, hand over, deactivate and reset, but never touch a sale', async () => {
  const id = async (n) => (await q1('select id from users where name=$1', [n])).id;
  const a = people.admin, l1 = await id('One L1'), l2b = await id('Two B'), l2a = await id('Two A');
  assert.equal((await a.go(`/admin/people/${l1}`)).status, 200);
  assert.match((await a.post(`/admin/people/${l1}/move`, { senior: l2b })).to, /ok=moved/);
  assert.equal((await people.l2b.go(`/team/${l1}`)).status, 200);
  assert.equal((await people.l2a.go(`/team/${l1}`)).status, 404);
  assert.equal((await a.post(`/admin/people/${l2b}/move`, { senior: l2a })).status, 400, 'has a team, so level is fixed');
  assert.match((await a.post(`/admin/people/${l2b}/handover`, { to: l2a })).to, /ok=moved/);
  assert.match((await a.post(`/admin/people/${l1}/deactivate`)).to, /deactivated/);
  assert.equal((await people.l1.go('/dashboard')).to, '/login');
  await a.post(`/admin/people/${l1}/reactivate`);
  mails.length = 0;
  await a.post(`/admin/people/${l1}/reset-password`);
  await mailTo('l1@sc.test', /Temporary password/);
  assert.equal((await new Browser().post('/login', { phone: '9000000005', password: 'my-own-pass' })).status, 401);
  assert.equal((await a.post('/admin/people', { name: 'Another', phone: '9000000050', email: 'a8@sc.test', level: '8' })).status, 400);
  const s = await q1('select id from sales limit 1');
  assert.equal((await a.go(`/admin/transactions/${s.id}`)).status, 200);
  for (const p of [`/admin/transactions/${s.id}`, '/admin/transactions']) assert.equal((await a.post(p, { status: 'paid' })).status, 404);
  for (const p of ['/admin', '/admin/people', '/admin/people/new', '/admin/import', '/admin/content', '/admin/emails', '/admin/reports']) assert.equal((await a.go(p)).status, 200, p);
});

test('content edits show up, forms from other sites and repeated wrong passwords are refused', async () => {
  await people.admin.post('/admin/content', { page_about: '## Hello\n\n<script>x</script>', title_4: 'Cluster Head' });
  const about = (await new Browser().go('/about')).text;
  assert.ok(about.includes('<h2>Hello</h2>') && about.includes('&lt;script&gt;x'));
  assert.match((await people.l4a.go('/dashboard')).text, /L4 · Cluster Head/);
  assert.equal((await people.l4a.go('/password', { method: 'POST', body: {}, headers: { origin: 'https://evil.test' } })).status, 403);
  const b = new Browser();
  for (let i = 0; i < 8; i++) await b.post('/login', { phone: '9000000001', password: 'wrong' });
  assert.equal((await b.post('/login', { phone: '9000000001', password: 'my-own-pass' })).status, 429);
});
