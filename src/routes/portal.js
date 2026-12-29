// Everything a signed-in volunteer uses.
import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { minLevel, volunteer } from '../auth.js';
import { one, rows, tx } from '../db.js';
import { canSee, directIds, downlineIds, pathDown, seesAll, teamList, totals } from '../hierarchy.js';
import { html } from '../html.js';
import { badge, field, page, pageNumber, pager, phoneField, problem, salesCounts, teamCounts } from '../layout.js';
import { queueEmail } from '../mail.js';
import { idCardPng, passPng, receiptPng, storyPng } from '../render.js';
import { saleStatus, salesReport, volunteerReport } from '../reports.js';
import { MAX_LINK_RUPEES, MAX_QR_RUPEES, cancelSale, createSale, reconcileSoon, resend } from '../sales.js';
import { levelLabel } from '../settings.js';
import { HttpError, UserError, cleanText, dateTime, isUuid, normalizeEmail, normalizePhone, notFound, num, rupees, volunteerId } from '../util.js';

export const portal = Router();
export const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const download = (res, name, type, data) => res.set('content-disposition', `attachment; filename="${name}"`).type(type).send(data);
const PER_PAGE = 50;

export const salesTable = (list, { who = false, base = '/sales' } = {}) => list.length ? html`<ul class="list">${list.map((s) => html`<li><a href="${base}/${s.id}">
<span class="grow"><b>${s.buyer_name}</b><small>${s.type === 'pass' ? `Pass × ${num(s.units)}` : 'Donation'} · ${dateTime(s.paid_at || s.created_at)}${who ? ` · sold by ${s.volunteer_name}` : ''}</small></span>
<span class="end"><b>${rupees(s.amount_paise)}</b>${badge(s.status, saleStatus(s.status))}</span></a></li>`)}</ul>` : html`<p class="empty">No sales to show yet.</p>`;

// Leaderboards rank seniors by Total sales (their team and themselves) and L1s by their own.
// Each entry is [level, how many]. Only active people with a paid sale rank, except in a full list.
const BOARDS = { 4: [[2, Infinity], [1, 20]], 6: [[4, Infinity], [2, 10], [1, 50]] };
const boardsFor = (level) => BOARDS[Math.min(level, 6)] || [];
const boardTitle = ([level, top]) => top === Infinity ? `L${level} Leaderboard` : `Top ${top} L${level}s`;
const ranked = ([level, top], people) => {
  const list = people.filter((p) => p.level === level && p.status === 'active' && (top === Infinity || p.all_units > 0))
    .sort((a, b) => b.all_units - a.all_units || a.name.localeCompare(b.name));
  return list.slice(0, top).map((p, i, all) => ({ ...p, place: 1 + all.findIndex((o) => o.all_units === p.all_units) })); // ties share a place
};
// Who an L1 or L2 works under: their L2 and L4, or their L4.
const under = (p) => p.level === 1 ? `L2 ${p.senior} · L4 ${p.grand_senior}` : p.level === 2 ? `L4 ${p.senior}` : '';
const board = (spec, people) => {
  const list = ranked(spec, people);
  return list.length ? html`<ol class="list">${list.map((p) => html`<li><a href="/team/${p.id}"><span class="pos">${p.place}</span><span class="grow"><b>${p.name}</b>${under(p) ? html`<small>${under(p)}</small><small>${p.college}</small>` : html`<small>${volunteerId(p.volunteer_no)}</small>`}</span><span class="end"><b>${num(p.all_units)}</b><small>${p.all_units === 1 ? 'unit' : 'units'}</small></span></a></li>`)}</ol>`
    : html`<p class="empty">No paid sales yet.</p>`;
};

portal.get('/dashboard', volunteer, async (req, res) => {
  const v = req.viewer;
  const own = await totals([v.id]);
  const below = v.level >= 2 ? await downlineIds(v.id) : [];
  const team = v.level >= 2 ? await totals(below) : null;
  // The headline number: team plus individual sales for a senior, own sales for an L1.
  const final = { units: own.units + (team?.units ?? 0), amount: Number(own.amount) + Number(team?.amount ?? 0) };
  const all = v.level === 6 ? await totals(null) : null;
  const people = v.level === 2 ? await teamList(below) : [];
  const juniors = v.level >= 4 ? await juniorsOf(v.id) : [];
  const [self] = v.level >= 2 ? await teamList([v.id]) : [];
  const recent = await rows('select * from sales where volunteer_id=$1 order by created_at desc limit 5', [v.id]);
  res.send(page(req, { title: 'Dashboard', body: html`<div class="dash"><div>
<section class="bib"><i></i><i></i><i></i><i></i><span>${volunteerId(v.volunteer_no)} · ${v.name} · ${levelLabel(v.level)}</span><strong>${num(final.units)}</strong><span>${team ? 'Total sales' : 'Your sales'} · ${rupees(final.amount)}</span></section>
<p><a class="button primary big" href="/sales/new">New Sale</a></p>
${v.level >= 4 ? html`<p><a class="button big" href="/leaderboard">Leaderboard</a></p>` : ''}
<section id="own-counts"><h2>${team ? 'Sales' : 'Your sales'}</h2>${team ? teamCounts(own, team) : salesCounts(own)}</section>
${self ? html`<section><h2>People in your team</h2>${headCounts(self)}</section>` : ''}
${all ? html`<section><h2>All of RFC 13</h2>${salesCounts(all)}</section>` : ''}</div><div>${juniors.length ? html`<section><h2>Your ${juniorsTitle(juniors)}</h2>${juniorsTable(juniors)}</section>` : ''}${v.level === 2 ? html`<section><h2>Your top 10 L1s</h2>${board([1, 10], people)}</section>` : ''}
<section><h2>Your latest sales</h2>${salesTable(recent)}${recent.length ? html`<p><a href="/sales">See all your sales</a></p>` : ''}</section></div></div>` }));
});

// New sale
const salePage = (req, error) => {
  const b = req.body || {}, type = b.type === 'donation' ? 'donation' : 'pass', method = b.method === 'link' ? 'link' : 'qr';
  const radio = (name, value, now, label, hint) => html`<label class="choice"><input type="radio" name="${name}" value="${value}"${now === value ? html` checked` : ''}><span><b>${label}</b><small>${hint}</small></span></label>`;
  return page(req, { title: 'New Sale', script: 'sale-form.js', body: html`${problem(error)}<form method="post" action="/sales" class="stack sale-form" id="sale-form"><input type="hidden" name="id" value="${isUuid(b.id) ? b.id : randomUUID()}">
<fieldset><legend>Buyer</legend>${field("Buyer's name", 'name', { value: b.name, attrs: html`maxlength="80" autocomplete="off"` })}${phoneField(b.phone, "Buyer's phone")}${field("Buyer's email", 'email', { type: 'email', value: b.email, hint: 'The pass or receipt goes here, so check the spelling.', attrs: html`autocomplete="off"` })}</fieldset>
<fieldset><legend>What are they buying?</legend><div class="choices">${radio('type', 'pass', type, 'Pass', '₹100 per person')}${radio('type', 'donation', type, 'Donation', '₹100 or more')}</div>
<div data-for="pass">${field('Number of passes', 'quantity', { type: 'number', value: b.quantity || 1, required: false, attrs: html`min="1" max="${MAX_LINK_RUPEES / 100}" step="1" inputmode="numeric"` })}</div>
<div data-for="donation">${field('Donation amount (₹)', 'amount', { type: 'number', value: b.amount, required: false, hint: 'In multiples of ₹100.', attrs: html`min="100" max="${MAX_LINK_RUPEES}" step="100" inputmode="numeric"` })}</div></fieldset>
<fieldset><legend>How will they pay?</legend><div class="choices">${radio('method', 'qr', method, 'Show a QR', 'The buyer is with you')}${radio('method', 'link', method, 'Send a link', 'The buyer is somewhere else')}</div></fieldset>
<button class="primary big" id="sale-submit">Continue to payment</button></form>` });
};
portal.get('/sales/new', volunteer, (req, res) => res.send(salePage(req)));
portal.post('/sales', volunteer, async (req, res) => {
  const b = req.body;
  try {
    const name = cleanText(b.name, 80), phone = normalizePhone(b.phone), email = normalizeEmail(b.email);
    if (!isUuid(b.id)) throw new UserError('Please reload the page and try again.');
    if (!name) throw new UserError("Enter the buyer's name.");
    if (!phone) throw new UserError("Enter the buyer's 10-digit Indian mobile number.");
    if (!email) throw new UserError('Enter a valid email address for the buyer.');
    if (!['pass', 'donation'].includes(b.type) || !['qr', 'link'].includes(b.method)) throw new UserError('Choose a sale type and how they will pay.');
    const typed = String((b.type === 'pass' ? b.quantity : b.amount) ?? '').trim();
    const n = /^\d{1,7}$/.test(typed) ? Number(typed) : 0;
    if (b.type === 'pass' && n < 1) throw new UserError('Enter how many passes, as a whole number.');
    if (b.type === 'donation' && (n < 100 || n % 100)) throw new UserError('A donation must be ₹100 or more, in multiples of ₹100.');
    const units = b.type === 'pass' ? n : n / 100;
    if (units * 100 > MAX_LINK_RUPEES) throw new UserError(`One sale can be at most ${rupees(MAX_LINK_RUPEES * 100)}.`);
    if (b.method === 'qr' && units * 100 > MAX_QR_RUPEES) throw new UserError(`A QR payment can be at most ${rupees(MAX_QR_RUPEES * 100)}. Send a payment link instead.`);
    const id = await createSale(req.viewer, { id: b.id, name, phone, email, type: b.type, units, method: b.method });
    res.redirect(303, `/sales/${id}`);
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    res.status(400).send(salePage(req, e.message));
  }
});

portal.get('/sales', volunteer, async (req, res) => {
  const p = pageNumber(req);
  const list = await rows('select * from sales where volunteer_id=$1 order by created_at desc limit $2 offset $3', [req.viewer.id, PER_PAGE + 1, (p - 1) * PER_PAGE]);
  res.send(page(req, { title: 'My Sales', body: html`${salesTable(list.slice(0, PER_PAGE))}${pager(req, p, list.length > PER_PAGE)}` }));
});

// Someone else's sale looks exactly like one that does not exist.
export async function saleFor(req) {
  const sale = isUuid(req.params.id) && await one('select s.*, u.name volunteer_name from sales s join users u on u.id=s.volunteer_id where s.id=$1', [req.params.id]);
  if (!sale || !(await canSee(req.viewer, sale.volunteer_id))) throw notFound();
  return sale;
}
async function ownSale(req) {
  const sale = await saleFor(req);
  if (sale.volunteer_id !== req.viewer.id) throw new HttpError(403, 'Only the volunteer who made this sale can do that.');
  return sale;
}

export const saleDetails = (s) => html`<dl class="details"><div><dt>Buyer</dt><dd>${s.buyer_name}</dd></div><div><dt>Phone</dt><dd>${s.buyer_phone}</dd></div><div><dt>Email</dt><dd>${s.buyer_email}</dd></div>
<div><dt>${s.type === 'pass' ? 'Passes' : 'Donation'}</dt><dd>${s.type === 'pass' ? num(s.units) : `${num(s.units)} units`}</dd></div><div><dt>Amount</dt><dd>${rupees(s.amount_paise)}</dd></div><div><dt>Volunteer</dt><dd>${s.volunteer_name}</dd></div>
${s.doc_number ? html`<div><dt>${s.type === 'pass' ? 'Booking number' : 'Receipt number'}</dt><dd>${s.doc_number}</dd></div><div><dt>Payment ID</dt><dd>${s.payment_id}</dd></div><div><dt>Paid</dt><dd>${dateTime(s.paid_at)}</dd></div>` : html`<div><dt>Started</dt><dd>${dateTime(s.created_at)}</dd></div>`}
${s.refunded_at ? html`<div><dt>Refunded</dt><dd>${dateTime(s.refunded_at)}</dd></div>` : ''}</dl>`;

const explain = {
  creating: 'Getting the payment ready.', expired: 'This payment ran out of time, so nothing was credited. Start a new sale to try again.',
  cancelled: 'This sale was cancelled. Nothing was credited.', failed: 'The payment could not be started, so nothing was charged. Please try a new sale.',
  mismatch: 'Razorpay reported a different amount from this sale, so it was not counted. Admin can see it and will need to sort it out in Razorpay.', refunded: 'This payment was refunded. Its units were removed and any pass no longer works.',
};
portal.get('/sales/:id', volunteer, async (req, res) => {
  const s = await saleFor(req), own = s.volunteer_id === req.viewer.id, waiting = s.status === 'pending';
  const doc = s.type === 'pass' ? 'pass' : 'receipt';
  const share = `https://wa.me/91${s.buyer_phone}?text=${encodeURIComponent(`Hi ${s.buyer_name}, please use this Razorpay link to pay ${rupees(s.amount_paise)} for RFC 13: ${s.rzp_url}`)}`;
  const title = waiting ? `Collect ${rupees(s.amount_paise)}` : s.status === 'paid' ? `Paid ${rupees(s.amount_paise)}` : 'Sale';
  res.send(page(req, { title, poll: waiting || s.status === 'creating' ? `/sales/${s.id}/status` : null, body: html`<div class="sale-view"><div>
${waiting && own && s.method === 'qr' ? html`<section class="pay"><img src="${s.rzp_url}" alt="Razorpay UPI QR for ${rupees(s.amount_paise)}"><p>Ask ${s.buyer_name} to scan this with any UPI app. It works once, until ${dateTime(s.expires_at)}.</p></section>` : ''}
${waiting && own && s.method === 'link' ? html`<section class="pay"><p>Razorpay is sending this link to ${s.buyer_name} by SMS and email. It works until ${dateTime(s.expires_at)}.</p><p class="copy"><input readonly value="${s.rzp_url}" aria-label="Payment link"><button type="button" data-copy="${s.rzp_url}">Copy link</button></p><p><a class="button" href="${share}" target="_blank" rel="noopener">Share on WhatsApp</a></p></section>` : ''}
<p class="status-line">${badge(s.status, saleStatus(s.status))} ${waiting ? 'This page updates by itself when Razorpay confirms the payment.' : s.status === 'paid' ? `${num(s.units)} ${s.units === 1 ? 'unit' : 'units'} credited. The ${doc} goes to ${s.buyer_email}.` : explain[s.status]}</p>
${s.status === 'paid' && own ? html`<div class="row"><form method="post" action="/sales/${s.id}/resend"><button>Resend ${doc}</button></form><a class="button" href="/sales/${s.id}/document">Download ${doc}</a></div>` : ''}
</div><div>${saleDetails(s)}
${waiting && own ? html`<form method="post" action="/sales/${s.id}/cancel" data-confirm="Cancel this sale? The buyer will no longer be able to pay."><button class="danger">Cancel sale</button></form>` : own ? html`<p><a class="button primary" href="/sales/new">New Sale</a></p>` : ''}</div></div>` }));
});
portal.get('/sales/:id/status', volunteer, async (req, res) => {
  const s = await saleFor(req);
  await reconcileSoon(s);
  res.json({ status: (await one('select status from sales where id=$1', [s.id])).status });
});
portal.post('/sales/:id/resend', volunteer, async (req, res) => { const s = await ownSale(req); await resend(s); res.redirect(303, `/sales/${s.id}?ok=sent`); });
portal.post('/sales/:id/cancel', volunteer, async (req, res) => { const s = await ownSale(req); await cancelSale(s); res.redirect(303, `/sales/${s.id}?ok=cancelled`); });
portal.get('/sales/:id/document', volunteer, async (req, res) => {
  const s = await ownSale(req);
  if (s.status !== 'paid') throw notFound();
  download(res, `${s.doc_number}.png`, 'png', await (s.type === 'pass' ? passPng(s) : receiptPng(s)));
});

// Team: the same screen at every level. It shows one person's counts and the people straight below them.
const inactive = (p) => p.status === 'inactive' ? html` ${badge('expired', 'Inactive')}` : '';
const some = (n) => n ? num(n) : '–';
const juniorsOf = async (id) => (await teamList(await directIds(id))).sort((a, b) => b.all_units - a.all_units || a.name.localeCompare(b.name));
const levelsBelow = (p) => [6, 4, 2, 1].filter((l) => l < p.level).map((l) => [l, p[`l${l}s`]]);
const headCounts = (p) => html`<dl class="stats heads">${levelsBelow(p).map(([l, n]) => html`<div><dt>L${l}s</dt><dd>${num(n)}</dd>${l === 1 && p.waiting ? html`<dd class="sub">+ ${num(p.waiting)} waiting for approval</dd>` : ''}</div>`)}</dl>`;
const headLine = (p) => levelsBelow(p).map(([l, n]) => `${num(n)} L${l}${n === 1 ? '' : 's'}`).join(' · ');
const juniorsTable = (list) => {
  const leads = list.some((p) => p.level > 1);
  return html`<div class="table people"><table><thead><tr><th>Name</th><th class="n">Individual sales</th>${leads ? html`<th class="n">Total team sales</th><th class="n">Total sales</th>` : ''}</tr></thead><tbody>
${list.map((p) => html`<tr><td><a href="/team/${p.id}">${p.name}</a>${inactive(p)}<small>${volunteerId(p.volunteer_no)} · ${levelLabel(p.level)}</small>${p.level <= 2 ? html`<small class="wrap">${p.college}</small>` : ''}${p.level > 1 ? html`<small class="wrap team-size">${headLine(p)}</small>` : ''}<small>${num(p.all_passes)} ${p.all_passes === 1 ? 'pass' : 'passes'}</small><small>${num(p.all_donations)} ${p.all_donations === 1 ? 'donation' : 'donations'}</small></td><td class="n">${some(p.units)}</td>${leads ? html`<td class="n">${some(p.all_units - p.units)}</td><td class="n"><b>${num(p.all_units)}</b></td>` : ''}</tr>`)}</tbody></table></div>`;
};
const juniorsTitle = (list) => [...new Set(list.map((p) => p.level))].sort((a, b) => b - a).map((l) => `L${l}s`).join(' and ');

portal.get('/team', volunteer, minLevel(2), async (req, res) => {
  const v = req.viewer, [own, team, list, [self]] = await Promise.all([totals([v.id]), downlineIds(v.id).then(totals), juniorsOf(v.id), teamList([v.id])]);
  res.send(page(req, { title: 'My Team', body: list.length ? html`${teamCounts(own, team)}
<section><h2>People in your team</h2>${headCounts(self)}</section>
<section><h2>Your ${juniorsTitle(list)}</h2>${list[0].level > 1 ? html`<p>Tap a name to see the people under them.</p>` : ''}${juniorsTable(list)}</section><p><a href="/team/all">Rank everyone in your team</a></p>`
    : html`<p class="empty">No one reports to you yet.</p>` }));
});
portal.get('/team/all', volunteer, minLevel(2), async (req, res) => {
  const list = await teamList(await downlineIds(req.viewer.id));
  res.send(page(req, { title: 'Everyone in your team', body: html`<p class="crumbs"><a href="/team">My Team</a></p><p>${num(list.length)} ${list.length === 1 ? 'person' : 'people'}, ranked by their own paid units.</p>
<div class="table"><table><thead><tr><th>Rank</th><th class="wide-only">Number</th><th>Name</th><th>Level</th><th class="wide-only">Senior</th><th class="n">Individual units</th></tr></thead><tbody>
${list.map((p) => html`<tr><td>${p.rank}</td><td class="wide-only">${volunteerId(p.volunteer_no)}</td><td><a href="/team/${p.id}">${p.name}</a>${inactive(p)}${under(p) ? html`<small>${under(p)}</small><small>${p.college}</small>` : ''}</td><td>${levelLabel(p.level)}</td><td class="wide-only">${p.senior}</td><td class="n">${num(p.units)}</td></tr>`)}</tbody></table></div>` }));
});
portal.get('/team/:id', volunteer, minLevel(2), async (req, res) => {
  const ids = await downlineIds(req.viewer.id);
  if (!isUuid(req.params.id) || !ids.includes(req.params.id)) throw notFound();
  const [p] = await teamList([req.params.id]);
  const [own, team, juniors, path, list] = await Promise.all([totals([p.id]), downlineIds(p.id).then(totals), juniorsOf(p.id), pathDown(req.viewer.id, p.id),
    rows('select * from sales where volunteer_id=$1 order by created_at desc limit 200', [p.id])]);
  res.send(page(req, { title: p.name, body: html`<p class="crumbs"><a href="/team">My Team</a>${path.map((s) => html` <span aria-hidden="true">›</span> <a href="/team/${s.id}">${s.name}</a>`)}</p>
<p class="status-line">${volunteerId(p.volunteer_no)} · ${levelLabel(p.level)}${inactive(p)} · <a href="tel:+91${p.phone}">${p.phone}</a> · ${p.college}</p>
${p.level > 1 ? html`${teamCounts(own, team)}<section><h2>People in ${p.name}’s team</h2>${headCounts(p)}</section>` : salesCounts(own)}
${p.level > 1 ? html`<section><h2>${juniors.length ? juniorsTitle(juniors) : 'Team'} under ${p.name}</h2>${juniors.length ? juniorsTable(juniors) : html`<p class="empty">No one reports to ${p.name} yet.</p>`}</section>` : ''}
${list.length || p.level === 1 ? html`<section><h2>Individual sales</h2>${salesTable(list)}</section>` : ''}` }));
});

// Leaderboard: L4s see their own L2s and L1s. L6 and L8 also get images made for a phone story.
// L1s carry four lines each, so their images hold 20 people. [{ key, title, part, people }]
const storiesFor = (level, people) => boardsFor(level).flatMap((spec) => {
  const list = ranked(spec, people), size = spec[0] === 1 ? 20 : 50, parts = Math.max(1, Math.ceil(list.length / size));
  return Array.from({ length: parts }, (_, i) => ({ key: `l${spec[0]}${i ? `-${i + 1}` : ''}`, title: boardTitle(spec), part: parts > 1 ? `Part ${i + 1} of ${parts}` : '',
    people: list.slice(i * size, (i + 1) * size).map((p) => ({ ...p, lines: under(p) ? (p.level === 1 ? [`L2 ${p.senior}`, `L4 ${p.grand_senior}`, p.college] : [`${under(p)} · ${p.college}`]) : [] })) }));
});
portal.get('/leaderboard', volunteer, minLevel(4), async (req, res) => {
  const v = req.viewer, specs = boardsFor(v.level), people = await teamList(await downlineIds(v.id));
  const stories = v.level >= 6 ? storiesFor(v.level, people) : [], src = (s) => `/leaderboard/${s.key}.png`, name = (s) => s.part ? `${s.title}, ${s.part.toLowerCase()}` : s.title;
  res.send(page(req, { title: 'Leaderboard', body: html`<p>L2s and above are ranked by Total sales, L1s by their own sales.</p>
${v.level >= 6 ? html`<section><h2>Post to your story</h2><p>Tap an image to see it full size.</p>
<div class="stories">${stories.map((s) => html`<figure><a href="${src(s)}" target="_blank"><img src="${src(s)}" alt="${name(s)} story image" width="1080" height="1920" loading="lazy"></a><figcaption><b>${name(s)}</b><button type="button" class="primary" data-share="${src(s)}" hidden>Share</button><a class="button" href="${src(s)}?download=1">Download</a></figcaption></figure>`)}</div>
<p><button type="button" class="primary big" data-share="${stories.map(src).join(' ')}" hidden>Share all ${stories.length}</button></p></section>` : ''}
<div class="boards">${specs.map((s) => html`<section><h2>${boardTitle(s)}</h2>${board(s, people)}</section>`)}</div>` }));
});
portal.get('/leaderboard/:board.png', volunteer, minLevel(6), async (req, res) => {
  const story = storiesFor(req.viewer.level, await teamList(await downlineIds(req.viewer.id))).find((s) => s.key === req.params.board);
  if (!story) throw notFound();
  const png = await storyPng(story);
  if (req.query.download) return download(res, `RFC13-${[story.title, story.part].filter(Boolean).join(' ').replace(/ /g, '-')}.png`, 'image/png', png);
  res.set('cache-control', 'private, no-store').type('png').send(png);
});

// Approvals: only the chosen L2
const onlyL2 = (req, res, next) => { if (req.viewer.level !== 2) throw new HttpError(403, 'Only an L2 can approve new L1s.'); next(); };
portal.get('/approvals', volunteer, onlyL2, async (req, res) => {
  const list = await rows(`select id, name, phone, email, college, created_at from users where parent_id=$1 and status='pending' order by created_at`, [req.viewer.id]);
  res.send(page(req, { title: 'Pending Approvals', body: list.length ? html`<p>Approve only people you know.</p><ul class="cards">${list.map((u) => html`<li><b>${u.name}</b><small>${u.college}</small><small>${u.phone} · ${u.email}</small><small>Asked ${dateTime(u.created_at)}</small>
<div class="row"><form method="post" action="/approvals/${u.id}"><input type="hidden" name="decision" value="approve"><button class="primary" aria-label="Approve ${u.name}">Approve</button></form><form method="post" action="/approvals/${u.id}" data-confirm="Reject ${u.name}?"><input type="hidden" name="decision" value="reject"><button class="danger" aria-label="Reject ${u.name}">Reject</button></form></div></li>`)}</ul>` : html`<p class="empty">No one is waiting for your approval.</p>` }));
});
export async function decide(id, decision, l2Id) {
  if (!isUuid(id) || !['approve', 'reject'].includes(decision)) throw notFound();
  await tx(async (c) => {
    const u = (await c.query(`update users set status=$2 where id=$1 and status='pending' and ($3::uuid is null or parent_id=$3) returning id, email`, [id, decision === 'approve' ? 'active' : 'rejected', l2Id])).rows[0];
    if (!u) throw notFound();
    await queueEmail(c, decision === 'approve' ? 'approved' : 'rejected', u.id, u.email, 3);
  });
  return decision === 'approve' ? 'approved' : 'rejected';
}
portal.post('/approvals/:id', volunteer, onlyL2, async (req, res) => res.redirect(303, `/approvals?ok=${await decide(req.params.id, req.body.decision, req.viewer.id)}`));

// ID card: always the viewer's own, so there is no number in the link to change.
portal.get('/id-card', volunteer, (req, res) => res.send(page(req, { title: 'My ID Card', body: html`<img class="card-image" src="/id-card.png" alt="RFC 13 ID card for ${req.viewer.name}, L${req.viewer.level}" width="500" height="700"><p><a class="button primary" href="/id-card.png?download=1">Download ID card</a></p>` })));
portal.get('/id-card.png', volunteer, async (req, res) => {
  const png = await idCardPng(req.viewer);
  if (req.query.download) download(res, 'RFC13-ID-card.png', 'png', png); else res.type('png').send(png);
});

portal.get('/resources', volunteer, async (req, res) => {
  const list = await rows('select key, label, url from resources where min_level <= $1 order by position', [req.viewer.level]);
  res.send(page(req, { title: 'Resources', body: html`<div class="resource-grid">${list.map((r) => r.url ? html`<a class="button" href="/resources/${r.key}" target="_blank" rel="noopener">${r.label}</a>` : html`<span class="button off">${r.label}<small>Coming soon</small></span>`)}</div>` }));
});
portal.get('/resources/:key', volunteer, async (req, res) => {
  const r = await one(`select url from resources where key=$1 and min_level <= $2 and url <> ''`, [req.params.key, req.viewer.level]);
  if (!r) throw notFound();
  res.redirect(r.url);
});

portal.get('/reports', volunteer, (req, res) => res.send(page(req, { title: 'Reports', body: html`<ul class="cards"><li><b>Sales</b><small>${seesAll(req.viewer) ? 'Every sale in RFC 13.' : req.viewer.level === 1 ? 'Your own sales.' : 'Your own sales and your team’s.'}</small><a class="button primary" href="/reports/sales.xlsx">Download Excel</a></li>
${seesAll(req.viewer) ? html`<li><b>Volunteer database</b><small>Everyone’s details, senior, status and units.</small><a class="button primary" href="/reports/volunteers.xlsx">Download Excel</a></li>` : ''}</ul>` })));
portal.get('/reports/sales.xlsx', volunteer, async (req, res) => download(res, 'RFC13-sales.xlsx', XLSX, await salesReport(req.viewer)));
portal.get('/reports/volunteers.xlsx', volunteer, minLevel(6), async (req, res) => download(res, 'RFC13-volunteers.xlsx', XLSX, await volunteerReport()));
