import { html } from './html.js';
import { PAGES } from './settings.js';
import { num, rupees } from './util.js';

const volunteerMenu = (v) => [
  ['/dashboard', 'Dashboard', true], ['/sales/new', 'New Sale', true], ['/sales', 'My Sales', true],
  ['/team', 'My Team', v.level >= 2], ['/leaderboard', 'Leaderboard', v.level >= 4], ['/approvals', v.pending ? `Pending Approvals (${v.pending})` : 'Pending Approvals', v.level === 2],
  ['/id-card', 'My ID Card', true], ['/resources', 'Resources', true], ['/reports', 'Reports', true],
  ['/password', 'Change Password', true],
].filter((m) => m[2]);
const adminMenu = [['/admin', 'Overview'], ['/admin/people', 'People'], ['/admin/import', 'Import'], ['/admin/transactions', 'Transactions'],
  ['/admin/reports', 'Reports'], ['/admin/content', 'Website content'], ['/admin/emails', 'Emails'], ['/admin/password', 'Change Password']];

// Messages are looked up by code, so a link cannot put its own words on the page.
const MESSAGES = {
  saved: 'Saved.', password: 'Password changed.', reset: 'Password changed. You can log in now.', sent: 'It is on its way to the buyer.',
  approved: 'Approved. They have been emailed.', rejected: 'Rejected. They have been emailed.', cancelled: 'Sale cancelled.',
  added: 'Added. Their login email is queued.', added_quiet: 'Added. No login email has been sent yet.', login_sent: 'Login email queued.',
  deactivated: 'Account deactivated and logged out.', reactivated: 'Account reactivated.',
  retry: 'Queued to send again.', moved: 'Moved.',
};
const message = (code) => (Object.hasOwn(MESSAGES, String(code)) ? MESSAGES[code] : null);

// Everything is in units (₹100 each), so passes + donations always equals the total.
const donationCount = (t) => `${num(t.donations)} ${t.donations === 1 ? 'donation' : 'donations'}`;
export const salesCounts = (t) => html`<dl class="stats counts"><div><dt>Passes</dt><dd>${num(t.passes)}</dd></div>
<div><dt>Donations</dt><dd>${num(t.donation_units)}</dd><dd class="sub">${donationCount(t)}</dd></div>
<div><dt>Total units</dt><dd>${num(t.units)}</dd><dd class="sub">${rupees(t.amount)}</dd></div></dl>`;
// Total team sales = the team's passes + donations. Total sales = total team sales + individual sales.
export const teamCounts = (own, team) => {
  const total = Object.fromEntries(['passes', 'donations', 'donation_units', 'units', 'amount'].map((k) => [k, Number(own[k]) + Number(team[k])]));
  const row = (label, t) => html`<tr><th scope="row">${label}</th><td class="n">${num(t.passes)}</td><td class="n">${num(t.donation_units)}<small>${donationCount(t)}</small></td><td class="n">${num(t.units)}<small>${rupees(t.amount)}</small></td></tr>`;
  return html`<div class="table count-table"><table><thead><tr><th>Units</th><th class="n">Passes</th><th class="n">Donations</th><th class="n">Total</th></tr></thead><tbody>${row('Total team sales', team)}${row('Individual sales', own)}</tbody><tfoot>${row('Total sales', total)}</tfoot></table></div>`;
};

export function page(req, { title, body, menu = true, wide = false, script, poll }) {
  const v = menu ? req.viewer : null;
  const items = v ? (v.admin ? adminMenu : volunteerMenu(v)) : null;
  const ok = message(req.query?.ok);
  return html`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#081427"><meta name="robots" content="noindex">
<title>${title} · RFC 13</title><link rel="stylesheet" href="/app.css"><link rel="icon" href="/img/icon.png">
<script src="/js/app.js" defer></script>${script ? html`<script src="/js/${script}" defer></script>` : ''}</head>
<body${poll ? html` data-poll="${poll}"` : ''}>
<a class="skip" href="#main">Skip to content</a>
<header class="brand"><img src="/brand/vision2030.png" alt="Vision 2030"><a href="/"><img class="main-logo" src="/brand/rfc13.png" alt="RFC 13, home"></a><img src="/brand/years17.png" alt="17 Years"></header>
<div class="${items ? 'shell' : wide ? 'wide' : 'narrow'}">
${items ? html`<nav aria-label="Main"><button type="button" class="menu-button" aria-expanded="false" aria-controls="menu" hidden>Menu</button>
<ul id="menu">${items.map(([href, label]) => html`<li><a href="${href}"${req.path === href ? html` aria-current="page"` : ''}>${label}</a></li>`)}
<li><form method="post" action="/logout"><button class="linklike">Logout</button></form></li></ul></nav>` : ''}
<main id="main"><h1>${title}</h1>
${ok ? html`<p class="note good" role="status">${ok}</p>` : ''}
${body}</main></div>
<footer>${PAGES.map(([k, label]) => html`<a href="/${k}">${label}</a>`)}</footer>
</body></html>`.toString();
}

export const field = (label, name, { type = 'text', value = '', hint, attrs = '', required = true } = {}) => html`<label class="field"><span>${label}</span>
<input type="${type}" name="${name}" value="${value}"${required ? html` required` : ''} ${attrs}>${hint ? html`<small>${hint}</small>` : ''}</label>`;
export const phoneField = (value = '', label = 'Phone number') => field(label, 'phone', { type: 'tel', value, attrs: html`inputmode="numeric" autocomplete="tel-national" maxlength="16"` });
export const newPasswordField = (label = 'New password', name = 'password') => field(label, name, { type: 'password', hint: name === 'password' ? 'At least 8 characters.' : '', attrs: html`minlength="8" maxlength="200" autocomplete="new-password"` });
export const problem = (text) => text ? html`<p class="note bad" role="alert">${text}</p>` : '';
export const badge = (status, label) => html`<span class="badge ${status}">${label}</span>`;
export const pager = (req, pageNo, more) => {
  const link = (n) => { const q = new URLSearchParams(req.query); q.delete('ok'); q.set('page', n); return `${req.path}?${q}`; };
  return pageNo > 1 || more ? html`<p class="pager">${pageNo > 1 ? html`<a href="${link(pageNo - 1)}">Previous</a>` : ''}<span>Page ${pageNo}</span>${more ? html`<a href="${link(pageNo + 1)}">Next</a>` : ''}</p>` : '';
};
export const pageNumber = (req) => Math.max(1, Math.min(10000, parseInt(req.query.page, 10) || 1));
