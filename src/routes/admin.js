// Admin: a separate login that manages people and content. There is deliberately
// no route here that can add a sale or change one.
import { Router } from 'express';
import multer from 'multer';
import { admin, endSession, startSession } from '../auth.js';
import { config } from '../config.js';
import { one, query, rows, tx } from '../db.js';
import { totals } from '../hierarchy.js';
import { html } from '../html.js';
import { checkRows, readSheet, saveRows, templateSheet } from '../importer.js';
import { badge, field, page, pageNumber, pager, phoneField, problem } from '../layout.js';
import { queueEmail } from '../mail.js';
import { LOGOS, cleanLogo, idCardPng } from '../render.js';
import { saleStatus, salesReport, volunteerReport } from '../reports.js';
import { LEVELS, PAGES, SENIOR_LEVEL, levelLabel, saveSettings, setting } from '../settings.js';
import { UserError, checkPassword, cleanText, dateTime, isUuid, limiter, normalizeEmail, normalizePhone, notFound, num, rupees, volunteerId } from '../util.js';
import { changePassword } from './account.js';
import { XLSX, decide, download, saleDetails, saleFor, salesTable } from './portal.js';

export const adminRoutes = Router();
const r = adminRoutes;
const upload = multer({ limits: { fileSize: 5 * 1024 * 1024, files: 1 } });
const attempts = limiter(8, 15 * 60e3);
const PER_PAGE = 50;
const STATUS = { active: 'Active', pending: 'Pending approval', inactive: 'Inactive', rejected: 'Rejected' };
const tone = { active: 'paid', pending: 'pending', inactive: 'expired', rejected: 'expired' };

const loginPage = (req, error) => page(req, { title: 'Admin login', menu: false, body: html`${problem(error)}<form method="post" action="/admin/login" class="stack">
${field('Email', 'email', { type: 'email', value: req.body?.email, attrs: html`autocomplete="username"` })}${field('Password', 'password', { type: 'password', attrs: html`autocomplete="current-password"` })}<button class="primary">Log in</button></form>` });
r.get('/login', (req, res) => req.viewer?.admin ? res.redirect('/admin') : res.send(loginPage(req)));
r.post('/login', async (req, res) => {
  const email = normalizeEmail(req.body.email), key = `${email}|${req.ip}`;
  if (attempts.blocked(key)) return res.status(429).send(loginPage(req, 'Too many attempts. Please wait 15 minutes and try again.'));
  const a = email && await one('select * from admins where email=$1', [email]);
  if (!(await checkPassword(String(req.body.password ?? ''), a?.password_hash))) {
    attempts.hit(key);
    return res.status(401).send(loginPage(req, 'That email and password do not match.'));
  }
  attempts.clear(key);
  await endSession(req, res);
  await startSession(res, { adminId: a.id });
  res.redirect(303, '/admin');
});

r.use(admin);
changePassword(r, '/password', admin, 'admins');

// Overview, with whatever still needs doing before launch
r.get('/', async (req, res) => {
  const all = await totals(null);
  const people = await rows(`select level, count(*)::int n from users where status='active' group by level order by level desc`);
  const counts = await one(`select (select count(*)::int from users where status='pending') pending, (select count(*)::int from emails where status='failed') emails,
    (select count(*)::int from emails where status='queued') queued, (select count(*)::int from payment_issues) issues, (select count(*)::int from resources where url='') links, (select count(*)::int from logos) logos`);
  const todo = [];
  if (counts.logos < 3) todo.push(['/admin/content', `Upload ${3 - counts.logos} logo${counts.logos === 2 ? '' : 's'}`]);
  if (counts.links) todo.push(['/admin/content', `Add ${counts.links} resource link${counts.links === 1 ? '' : 's'}`]);
  if (/TBA/i.test(setting('venue'))) todo.push(['/admin/content', 'Set the venue']);
  if (LEVELS.some((l) => !setting(`title_${l}`))) todo.push(['/admin/content', 'Add the level titles']);
  for (const [k, label] of [...PAGES, ['volunteer_terms', 'Volunteer terms']]) if (/\[[^\]]+\]/.test(setting(`page_${k}`))) todo.push(['/admin/content', `Finish the ${label} page: replace the text in [brackets]`]);
  if (!people.length) todo.push(['/admin/import', 'Import the volunteer sheet']);
  if ([config.razorpay.keyId, config.razorpay.keySecret].includes('not-set')) todo.push(['/admin/transactions', 'Add the Razorpay keys on the server: no sale can start without them']);
  if (config.smtp.pass === 'not-set') todo.push(['/admin/emails', 'Add the Zoho password on the server: no email can be sent without it']);
  if (config.razorpay.keyId.startsWith('rzp_test_')) todo.push(['/admin/transactions', 'Switch from Razorpay test keys to live keys']);
  res.send(page(req, { title: 'Overview', body: html`<dl class="stats"><div><dt>Units sold</dt><dd>${num(all.units)}</dd></div><div><dt>Amount</dt><dd>${rupees(all.amount)}</dd></div><div><dt>Paid sales</dt><dd>${num(all.sales)}</dd></div></dl>
${counts.issues ? html`<p class="note bad"><a href="/admin/transactions">${counts.issues} payment${counts.issues === 1 ? '' : 's'} could not be counted</a> and may need a refund in Razorpay.</p>` : ''}
${counts.emails ? html`<p class="note bad"><a href="/admin/emails">${counts.emails} email${counts.emails === 1 ? '' : 's'} could not be sent.</a></p>` : ''}
${counts.queued ? html`<p class="note">${counts.queued} emails are waiting to go out.</p>` : ''}
<section><h2>Active volunteers</h2><dl class="stats">${people.map((p) => html`<div><dt>${levelLabel(p.level)}</dt><dd>${num(p.n)}</dd></div>`)}</dl>${counts.pending ? html`<p><a href="/admin/people?status=pending">${counts.pending} waiting for approval</a></p>` : ''}</section>
${todo.length ? html`<section><h2>Still to do</h2><ul class="todo">${todo.map(([href, t]) => html`<li><a href="${href}">${t}</a></li>`)}</ul></section>` : ''}` }));
});

// People
const seniorsFor = (level) => rows(`select id, name, phone, level from users where level=$1 and status='active' order by name`, [SENIOR_LEVEL[level] ?? 0]);
const options = (list, chosen) => list.map((s) => html`<option value="${s.id}"${s.id === chosen ? html` selected` : ''}>${s.name} (${s.phone})</option>`);

r.get('/people', async (req, res) => {
  const p = pageNumber(req), q = cleanText(req.query.q), level = LEVELS.includes(Number(req.query.level)) ? Number(req.query.level) : null;
  const status = Object.hasOwn(STATUS, String(req.query.status)) ? req.query.status : null;
  const list = await rows(`select u.id, u.name, u.phone, u.level, u.status, u.volunteer_no, p.name senior from users u left join users p on p.id=u.parent_id
    where ($1='' or strpos(lower(concat_ws(' ', u.name, u.phone, u.email, u.college, 'V'||lpad(u.volunteer_no::text, greatest(4, length(u.volunteer_no::text)), '0'))), lower($1)) > 0) and ($2::int is null or u.level=$2) and ($3::text is null or u.status=$3)
    order by u.level desc, u.name limit $4 offset $5`, [q, level, status, PER_PAGE + 1, (p - 1) * PER_PAGE]);
  const { n } = await one(`select count(*)::int n from users u where status='active' and must_change_password and welcome_sent_at is null
    and not exists (select 1 from emails e where e.ref_id=u.id and e.kind='welcome' and e.status='queued')`);
  res.send(page(req, { title: 'People', body: html`<div class="row"><a class="button primary" href="/admin/people/new">Add a person</a><a class="button" href="/admin/import">Import a sheet</a></div>
${n ? html`<form method="post" action="/admin/people/send-logins" class="note" data-confirm="Email temporary passwords to ${n} people?"><p>${n} ${n === 1 ? 'person has' : 'people have'} not been sent a login yet.</p><button>Send login emails</button></form>` : ''}
<form class="filters"><input type="search" name="q" value="${q}" placeholder="Name, number, phone, email or college" aria-label="Search people"><select name="level" aria-label="Level"><option value="">All levels</option>${LEVELS.map((l) => html`<option value="${l}"${l === level ? html` selected` : ''}>L${l}</option>`)}</select>
<select name="status" aria-label="Status"><option value="">Any status</option>${Object.entries(STATUS).map(([k, t]) => html`<option value="${k}"${k === status ? html` selected` : ''}>${t}</option>`)}</select><button>Search</button></form>
${list.length ? html`<div class="table"><table><thead><tr><th>Number</th><th>Name</th><th>Phone</th><th>Level</th><th>Senior</th><th>Status</th></tr></thead><tbody>${list.slice(0, PER_PAGE).map((u) => html`<tr><td>${volunteerId(u.volunteer_no)}</td><td><a href="/admin/people/${u.id}">${u.name}</a></td><td>${u.phone}</td><td>L${u.level}</td><td>${u.senior || ''}</td><td>${badge(tone[u.status], STATUS[u.status])}</td></tr>`)}</tbody></table></div>` : html`<p class="empty">No one matches.</p>`}${pager(req, p, list.length > PER_PAGE)}` }));
});
r.post('/people/send-logins', async (req, res) => {
  await query(`insert into emails (kind, ref_id, to_email) select 'welcome', id, email from users u where status='active' and must_change_password and welcome_sent_at is null
    and not exists (select 1 from emails e where e.ref_id=u.id and e.kind='welcome' and e.status='queued') order by level desc`);
  res.redirect(303, '/admin/people?ok=login_sent');
});

function personInput(b) {
  const out = { name: cleanText(b.name, 80), phone: normalizePhone(b.phone), email: normalizeEmail(b.email), college: cleanText(b.college) };
  if (!out.name) throw new UserError('Enter their name.');
  if (!out.phone) throw new UserError('Enter a 10-digit Indian mobile number.');
  if (!out.email) throw new UserError('Enter a valid email address.');
  return out;
}
async function checkedSenior(level, id) {
  if (level === 8) return null;
  const s = isUuid(id) && await one(`select id from users where id=$1 and level=$2 and status='active'`, [id, SENIOR_LEVEL[level]]);
  if (!s) throw new UserError(`An L${level} must report to an active L${SENIOR_LEVEL[level]}.`);
  return s.id;
}
const personFields = (u) => html`${field('Full name', 'name', { value: u.name, attrs: html`maxlength="80"` })}${phoneField(u.phone)}${field('Email', 'email', { type: 'email', value: u.email })}${field('College', 'college', { value: u.college, required: false })}`;

const newPage = async (req, error) => {
  const b = req.body || {}, level = Number(b.level || req.query.level) || 1;
  return page(req, { title: 'Add a person', body: html`${problem(error)}
<form class="filters" method="get" action="/admin/people/new"><select name="level" aria-label="Level">${LEVELS.map((l) => html`<option value="${l}"${l === level ? html` selected` : ''}>L${l}</option>`)}</select><button>Choose level</button></form>
<form method="post" action="/admin/people" class="stack"><input type="hidden" name="level" value="${level}"><p>Adding an <b>L${level}</b>.</p>${personFields(b)}
${level === 8 ? '' : html`<label class="field"><span>Reports to</span><select name="senior" required><option value="">Choose an L${SENIOR_LEVEL[level]}</option>${options(await seniorsFor(level), b.senior)}</select></label>`}
<label class="check"><input type="checkbox" name="send" value="yes" checked> Email their login now</label><button class="primary">Add person</button></form>` });
};
r.get('/people/new', async (req, res) => res.send(await newPage(req)));
r.post('/people', async (req, res) => {
  try {
    const u = personInput(req.body), level = Number(req.body.level);
    if (!LEVELS.includes(level)) throw new UserError('Choose a level.');
    const senior = await checkedSenior(level, req.body.senior);
    const id = await tx(async (c) => {
      await c.query(`delete from users where status='rejected' and (phone=$1 or email=$2)`, [u.phone, u.email]);
      const row = await c.query(`insert into users (name, phone, email, college, level, parent_id, status, must_change_password) values ($1,$2,$3,$4,$5,$6,'active',true) returning id`, [u.name, u.phone, u.email, u.college, level, senior]);
      if (req.body.send === 'yes') await queueEmail(c, 'welcome', row.rows[0].id, u.email);
      return row.rows[0].id;
    }).catch(clash);
    res.redirect(303, `/admin/people/${id}?ok=${req.body.send === 'yes' ? 'added' : 'added_quiet'}`);
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    res.status(400).send(await newPage(req, e.message));
  }
});
// Turns database uniqueness errors into plain words.
function clash(e) {
  if (e.code !== '23505') throw e;
  if (e.constraint === 'users_single_top') throw new UserError('There can be only one active L8 and one active L6. Deactivate the current one first.');
  throw new UserError('Someone else already has that phone number or email.');
}

const person = async (id) => {
  const u = isUuid(id) && await one(`select u.*, p.name senior_name, (select count(*)::int from users k where k.parent_id=u.id) reports from users u left join users p on p.id=u.parent_id where u.id=$1`, [id]);
  if (!u) throw notFound();
  return u;
};
const personPage = async (req, error) => {
  const u = await person(req.params.id), t = await totals([u.id]);
  const act = (action, label, { confirm, cls = '' } = {}) => html`<form method="post" action="/admin/people/${u.id}/${action}"${confirm ? html` data-confirm="${confirm}"` : ''}><button class="${cls}">${label}</button></form>`;
  const peers = u.reports ? await rows(`select id, name, phone from users where level=$1 and status='active' and id<>$2 order by name`, [u.level, u.id]) : [];
  const canBe = (u.reports ? [u.level] : LEVELS).filter((l) => SENIOR_LEVEL[l]);
  const groups = await Promise.all(canBe.map(async (l) => html`<optgroup label="Be an L${l}, reporting to">${options((await seniorsFor(l)).filter((s) => s.id !== u.id), u.parent_id)}</optgroup>`));
  return page(req, { title: u.name, body: html`${problem(error)}<p class="status-line">${badge(tone[u.status], STATUS[u.status])} ${u.volunteer_no ? `${volunteerId(u.volunteer_no)} · ` : ''}${levelLabel(u.level)}${u.senior_name ? ` · reports to ${u.senior_name}` : ''} · ${num(t.units)} units</p>
<p>${u.last_login_at ? `Last login ${dateTime(u.last_login_at)}.` : 'Has not logged in yet.'} ${u.welcome_sent_at ? `Login email sent ${dateTime(u.welcome_sent_at)}.` : ''}</p>
<div class="row">${u.status === 'pending' ? html`${act('approve', 'Approve', { cls: 'primary' })}${act('reject', 'Reject', { cls: 'danger', confirm: `Reject ${u.name}?` })}` : ''}
${u.status === 'active' ? html`${act('reset-password', 'Reset password by email', { confirm: `Email ${u.name} a new temporary password? Their current password stops working when the email is sent.` })}<a class="button" href="/admin/people/${u.id}/id-card.png">ID card</a>${act('deactivate', 'Deactivate', { cls: 'danger', confirm: `Deactivate ${u.name}? They will be logged out at once.` })}` : ''}
${u.status === 'inactive' ? act('reactivate', 'Reactivate', { cls: 'primary' }) : ''}</div>
<div class="columns"><section><h2>Details</h2><form method="post" action="/admin/people/${u.id}" class="stack">${personFields(error && req.body?.name !== undefined ? req.body : u)}<button class="primary">Save details</button></form></section>
<section><h2>Level and senior</h2><p>${u.reports ? `${u.reports === 1 ? '1 person reports' : `${u.reports} people report`} to ${u.name}, so the level cannot change until they are moved.` : 'Pick the new senior. Their level sets the new level.'} Sales always stay with the person who made them, and count towards their new senior after a move.</p>
<form method="post" action="/admin/people/${u.id}/move" class="stack"><label class="field"><span>Reports to</span><select name="senior">${groups}${u.reports ? '' : html`<optgroup label="No senior"><option value="top"${u.level === 8 ? html` selected` : ''}>Be the L8</option></optgroup>`}</select></label><button>Move</button></form></section>
${u.reports ? html`<section><h2>Hand over their team</h2><form method="post" action="/admin/people/${u.id}/handover" class="stack" data-confirm="Move the whole team (${u.reports}) to the new senior?"><label class="field"><span>Move the whole team (${u.reports}) to</span><select name="to" required><option value="">Choose an L${u.level}</option>${options(peers)}</select></label><button>Move the whole team</button></form></section>` : ''}</div>` });
};
r.get('/people/:id', async (req, res) => res.send(await personPage(req)));
const change = (path, fn) => r.post(`/people/:id${path}`, async (req, res) => {
  try { const ok = await fn(await person(req.params.id), req.body); res.redirect(303, `/admin/people/${req.params.id}?ok=${ok}`); } catch (e) {
    if (!(e instanceof UserError)) throw e;
    res.status(400).send(await personPage(req, e.message));
  }
});
change('', async (u, b) => {
  const n = personInput(b);
  await query('update users set name=$2, phone=$3, email=$4, college=$5 where id=$1', [u.id, n.name, n.phone, n.email, n.college]).catch(clash);
  await query(`update emails set to_email=$2 where ref_id=$1 and status='queued' and kind <> 'approval_request'`, [u.id, n.email]);
  return 'saved';
});
change('/approve', (u) => decide(u.id, 'approve', null));
change('/reject', (u) => decide(u.id, 'reject', null));
change('/reset-password', async (u) => {
  if (u.status !== 'active') throw new UserError('Reactivate this account first.');
  await tx(async (c) => {
    await c.query('update users set must_change_password=true where id=$1', [u.id]);
    await c.query('delete from sessions where user_id=$1', [u.id]);
    await queueEmail(c, 'welcome', u.id, u.email, 2);
  });
  return 'login_sent';
});
change('/deactivate', async (u) => {
  await query(`update users set status='inactive' where id=$1 and status='active'`, [u.id]);
  await query('delete from sessions where user_id=$1', [u.id]);
  return 'deactivated';
});
change('/reactivate', async (u) => { await query(`update users set status='active' where id=$1 and status='inactive'`, [u.id]).catch(clash); return 'reactivated'; });
change('/move', async (u, b) => {
  const senior = b.senior === 'top' ? null : isUuid(b.senior) && await one(`select id, level from users where id=$1 and status='active' and level > 1`, [b.senior]);
  if (senior === false || senior === undefined) throw new UserError('Choose who they report to.');
  const level = senior ? LEVELS.find((l) => SENIOR_LEVEL[l] === senior.level) : 8;
  if (level !== u.level && u.reports) throw new UserError('Move their team to someone else before changing their level.');
  if (senior?.id === u.id) throw new UserError('A person cannot report to themselves.');
  await query('update users set parent_id=$2, level=$3 where id=$1', [u.id, senior?.id ?? null, level]).catch(clash);
  return 'moved';
});
change('/handover', async (u, b) => {
  const to = isUuid(b.to) && b.to !== u.id && await one(`select id from users where id=$1 and level=$2 and status='active'`, [b.to, u.level]);
  if (!to) throw new UserError(`Choose another active L${u.level}.`);
  await query('update users set parent_id=$2 where parent_id=$1', [u.id, to.id]);
  return 'moved';
});
r.get('/people/:id/id-card.png', async (req, res) => {
  const u = await person(req.params.id);
  if (!u.volunteer_no) throw notFound();
  res.type('png').send(await idCardPng(u));
});

// Import
const importPage = (req, error) => page(req, { title: 'Import', body: html`${problem(error)}<p>Upload an Excel or CSV file with these columns in row 1: <b>name, phone, email, college, level, reports to</b>. In “reports to”, use the senior’s phone number. Their email or exact name also works.</p>
<p><a href="/admin/import/template.xlsx">Download an empty template</a></p><form method="post" action="/admin/import" enctype="multipart/form-data" class="stack"><label class="field"><span>Sheet</span><input type="file" name="sheet" accept=".xlsx,.csv" required></label><button class="primary">Check the sheet</button></form><p>Nothing is saved until you have seen the results and confirmed.</p>` });
r.get('/import', (req, res) => res.send(importPage(req)));
r.get('/import/template.xlsx', async (req, res) => download(res, 'RFC13-volunteers-template.xlsx', XLSX, await templateSheet()));
r.post('/import', upload.single('sheet'), async (req, res) => {
  try {
    if (!req.file) throw new UserError('Choose a file first.');
    const raw = await readSheet(req.file), checked = await checkRows(raw);
    const bad = checked.filter((x) => x.error), good = checked.filter((x) => !x.error);
    const saved = good.length && await one('insert into imports (rows) values ($1) returning id', [JSON.stringify(raw)]);
    res.send(page(req, { title: 'Check the import', body: html`<dl class="stats"><div><dt>Ready to add</dt><dd>${num(good.length)}</dd></div><div><dt>Rejected</dt><dd>${num(bad.length)}</dd></div></dl>
${saved ? html`<form method="post" action="/admin/import/${saved.id}" class="stack"><label class="check"><input type="checkbox" name="send" value="yes" checked> Email everyone their temporary password now</label><button class="primary">Add ${num(good.length)} ${good.length === 1 ? 'person' : 'people'}</button></form>` : ''}
${bad.length ? html`<section><h2>Rejected rows</h2><p>These will not be added. Fix them in your sheet and import it again. People already added are skipped as duplicates.</p><div class="table"><table><thead><tr><th>Row</th><th>Name</th><th>Problem</th></tr></thead><tbody>${bad.map((x) => html`<tr><td>${x.row}</td><td>${x.name}</td><td>${x.error}</td></tr>`)}</tbody></table></div></section>` : ''}
${good.length ? html`<section><h2>Ready to add</h2><div class="table"><table><thead><tr><th>Row</th><th>Name</th><th>Phone</th><th>Level</th><th>Reports to</th></tr></thead><tbody>${good.map((x) => html`<tr><td>${x.row}</td><td>${x.name}</td><td>${x.phone}</td><td>L${x.level}</td><td>${x.seniorName || ''}</td></tr>`)}</tbody></table></div></section>` : ''}` }));
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    res.status(400).send(importPage(req, e.message));
  }
});
r.post('/import/:id', async (req, res) => {
  const job = isUuid(req.params.id) && await one('delete from imports where id=$1 returning rows', [req.params.id]);
  if (!job) return res.status(400).send(importPage(req, 'That import was already added or has expired. Please upload the sheet again.'));
  const send = req.body.send === 'yes', n = await saveRows(job.rows, send);
  res.send(page(req, { title: 'Import finished', body: html`<p class="note good">${num(n)} ${n === 1 ? 'person was' : 'people were'} added.</p><p>${send ? 'Their login emails are going out now.' : 'No emails were sent. You can send everyone’s login from People when you are ready.'}</p><p><a class="button primary" href="/admin/people">See people</a></p>` }));
});

// Transactions: view only
r.get('/transactions', async (req, res) => {
  const p = pageNumber(req), q = cleanText(req.query.q), statuses = ['paid', 'pending', 'expired', 'cancelled', 'failed', 'mismatch', 'refunded'];
  const status = statuses.includes(req.query.status) ? req.query.status : null;
  const list = await rows(`select s.*, u.name volunteer_name from sales s join users u on u.id=s.volunteer_id
    where ($1='' or strpos(lower(concat_ws(' ', s.buyer_name, s.buyer_phone, s.buyer_email, s.doc_number, s.payment_id, u.name)), lower($1)) > 0) and ($2::text is null or s.status=$2)
    order by s.created_at desc limit $3 offset $4`, [q, status, PER_PAGE + 1, (p - 1) * PER_PAGE]);
  const issues = await rows('select * from payment_issues order by created_at desc limit 50');
  res.send(page(req, { title: 'Transactions', body: html`<p>Sales are recorded only from Razorpay confirmations. They cannot be added or edited here.</p>
${issues.length ? html`<section><h2>Payments that were not counted</h2><p>Check these in the Razorpay dashboard. They may need a refund.</p><div class="table"><table><thead><tr><th>When</th><th>Payment ID</th><th class="n">Amount</th><th>Why</th></tr></thead><tbody>${issues.map((i) => html`<tr><td>${dateTime(i.created_at)}</td><td><a href="/admin/transactions/${i.sale_id}">${i.payment_id}</a></td><td class="n">${rupees(i.amount_paise)}</td><td>${i.reason}</td></tr>`)}</tbody></table></div></section>` : ''}
<form class="filters"><input type="search" name="q" value="${q}" placeholder="Buyer, volunteer, booking or payment ID" aria-label="Search transactions"><select name="status" aria-label="Status"><option value="">Any status</option>${statuses.map((s) => html`<option value="${s}"${s === status ? html` selected` : ''}>${saleStatus(s)}</option>`)}</select><button>Search</button></form>
${salesTable(list.slice(0, PER_PAGE), { who: true, base: '/admin/transactions' })}${pager(req, p, list.length > PER_PAGE)}` }));
});
r.get('/transactions/:id', async (req, res) => {
  const s = await saleFor(req);
  res.send(page(req, { title: 'Transaction', body: html`<p>${badge(s.status, saleStatus(s.status))}</p>${saleDetails(s)}<p><a href="/admin/transactions">Back to transactions</a></p>` }));
});

r.get('/reports', (req, res) => res.send(page(req, { title: 'Reports', body: html`<ul class="cards"><li><b>Sales</b><small>Every sale, with its volunteer, L2 and L4.</small><a class="button primary" href="/admin/reports/sales.xlsx">Download Excel</a></li><li><b>Volunteer database</b><small>Everyone’s details, senior, status and units.</small><a class="button primary" href="/admin/reports/volunteers.xlsx">Download Excel</a></li></ul>` })));
r.get('/reports/sales.xlsx', async (req, res) => download(res, 'RFC13-sales.xlsx', XLSX, await salesReport(req.viewer)));
r.get('/reports/volunteers.xlsx', async (req, res) => download(res, 'RFC13-volunteers.xlsx', XLSX, await volunteerReport()));

// Website content
const LOGO_NAMES = { vision2030: 'Vision 2030 (left)', rfc13: 'RFC 13 (centre)', years17: '17 Years (right)' };
const contentPage = async (req, error) => {
  const links = await rows('select * from resources order by position');
  const area = (key, label) => html`<label class="field"><span>${label}</span><textarea name="page_${key}" rows="10">${setting(`page_${key}`)}</textarea></label>`;
  return page(req, { title: 'Website content', body: html`${problem(error)}
<div class="columns"><section><h2>Event</h2><form method="post" action="/admin/content" class="stack">${field('Event date', 'event_date', { type: 'date', value: setting('event_date') })}${field('Venue', 'venue', { value: setting('venue'), hint: 'Shown on every pass. Passes emailed earlier keep the old venue until they are resent.', attrs: html`maxlength="100"` })}<button class="primary">Save event</button></form></section>
<section><h2>Level titles</h2><p>Shown beside the level on screens and ID cards. Leave one empty to show only the level.</p><form method="post" action="/admin/content" class="stack">${LEVELS.map((l) => field(`L${l}`, `title_${l}`, { value: setting(`title_${l}`), required: false, attrs: html`maxlength="40" placeholder="Title for L${l}"` }))}<button class="primary">Save titles</button></form></section>
<section><h2>Resource links</h2><form method="post" action="/admin/resources" class="stack">${links.map((l) => field(l.label, l.key, { type: 'url', value: l.url, required: false, hint: l.min_level > 1 ? `Visible to L${l.min_level} and above` : 'Visible to all levels', attrs: html`placeholder="https://"` }))}<button class="primary">Save links</button></form></section>
<section><h2>Logos</h2><p>PNG with a transparent background works best on the dark theme.</p>${Object.entries(LOGO_NAMES).map(([k, label]) => html`<form method="post" action="/admin/logos/${k}" enctype="multipart/form-data" class="logo-form"><img src="/brand/${k}.png" alt=""><label class="field"><span>${label}</span><input type="file" name="logo" accept="image/png,image/jpeg" required></label><button>Upload</button></form>`)}</section>
</div><section class="full-text"><h2>Page text</h2><p>Leave a blank line between paragraphs. Start a line with ## for a heading, or - for a list item.</p><form method="post" action="/admin/content" class="stack">${PAGES.map(([k, label]) => area(k, label))}${area('volunteer_terms', 'Volunteer terms (accepted at first login)')}<button class="primary">Save pages</button></form></section>` });
};
r.get('/content', async (req, res) => res.send(await contentPage(req)));
r.post('/content', async (req, res) => {
  const b = Object.fromEntries(Object.entries(req.body).map(([k, v]) => [k, String(v).trim()]));
  if ('event_date' in b && (!/^\d{4}-\d{2}-\d{2}$/.test(b.event_date) || Number.isNaN(Date.parse(b.event_date)))) return res.status(400).send(await contentPage(req, 'Enter a valid event date.'));
  if ('venue' in b && !b.venue) b.venue = 'Venue TBA';
  await saveSettings(b);
  res.redirect(303, '/admin/content?ok=saved');
});
r.post('/resources', async (req, res) => {
  const links = await rows('select key, label from resources');
  for (const l of links) {
    const url = String(req.body[l.key] ?? '').trim();
    if (url && !/^https?:\/\/[^\s]+$/i.test(url)) return res.status(400).send(await contentPage(req, `The ${l.label} link must start with https://`));
  }
  for (const l of links) await query('update resources set url=$2 where key=$1', [l.key, String(req.body[l.key] ?? '').trim()]);
  res.redirect(303, '/admin/content?ok=saved');
});
r.post('/logos/:key', upload.single('logo'), async (req, res) => {
  if (!Object.hasOwn(LOGOS, req.params.key)) throw notFound();
  try {
    if (!req.file) throw new UserError('Choose a file first.');
    await query('insert into logos (key, png) values ($1,$2) on conflict (key) do update set png=excluded.png, updated_at=now()', [req.params.key, await cleanLogo(req.file.buffer)]);
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    return res.status(400).send(await contentPage(req, e.message));
  }
  res.redirect(303, '/admin/content?ok=saved');
});

const KINDS = { welcome: 'Login details', reset: 'Password reset', approval_request: 'Approval request', approved: 'Approved', rejected: 'Rejected', pass: 'Pass', receipt: 'Receipt' };
r.get('/emails', async (req, res) => {
  const p = pageNumber(req);
  const list = await rows(`select * from emails order by (status='failed') desc, id desc limit $1 offset $2`, [PER_PAGE + 1, (p - 1) * PER_PAGE]);
  const t = { sent: ['paid', 'Sent'], queued: ['pending', 'Waiting'], failed: ['failed', 'Failed'], skipped: ['expired', 'Not needed'] };
  res.send(page(req, { title: 'Emails', body: html`${list.some((e) => e.status === 'failed') ? html`<form method="post" action="/admin/emails/retry"><button class="primary">Try failed emails again</button></form>` : ''}
${list.length ? html`<div class="table"><table><thead><tr><th>Created</th><th>Email</th><th>To</th><th>Status</th></tr></thead><tbody>${list.slice(0, PER_PAGE).map((e) => html`<tr><td>${dateTime(e.created_at)}</td><td>${KINDS[e.kind]}</td><td>${e.to_email}</td><td>${badge(...t[e.status])}${e.error ? html`<small>${e.error}</small>` : ''}</td></tr>`)}</tbody></table></div>` : html`<p class="empty">No emails yet.</p>`}${pager(req, p, list.length > PER_PAGE)}` }));
});
r.post('/emails/retry', async (req, res) => { await query(`update emails set status='queued', attempts=0, next_at=now() where status='failed'`); res.redirect(303, '/admin/emails?ok=retry'); });
