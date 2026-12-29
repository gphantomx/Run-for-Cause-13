import { html } from '../html.js';
import { page, pageNumber, pager } from '../layout.js';
import { REPORTS, cell, mayOpen, period, periodText, reportData, reportFile, salesReport } from '../reports.js';
import { HttpError, notFound } from '../util.js';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', PER_PAGE = 50;
const send = (res, name, data) => res.set('content-disposition', `attachment; filename="${name}"`).type(XLSX).send(data);
const table = (columns, list, cls = '') => html`<div class="table ${cls}" tabindex="0"><table><thead><tr>${columns.map((c) => html`<th${cell(c, list[0]).right ? html` class="n"` : ''}>${c[0]}</th>`)}</tr></thead><tbody>${list.map((r) => html`<tr>${columns.map((c) => { const v = cell(c, r); return html`<td${v.right ? html` class="n"` : ''}>${v.text}</td>`; })}</tr>`)}</tbody></table></div>`;

const check = (req) => {
  if (!Object.hasOwn(REPORTS, req.params.kind)) throw notFound();
  if (!mayOpen(req.viewer, req.params.kind)) throw new HttpError(403, 'Your level cannot open this report.');
};

// The same report screens for volunteers and Admin. The viewer decides which rows are included.
export function addReports(router, guard, base) {
  router.get('/reports', ...guard, (req, res) => res.send(page(req, { title: 'Reports', body: html`<p>${mayOpen(req.viewer, 'volunteers') ? 'These cover all of RFC 13.' : req.viewer.level === 1 ? 'These cover your own sales.' : 'These cover your own sales and your team’s.'} All dates and times are Indian time.</p>
<ul class="cards">${Object.entries(REPORTS).filter(([k]) => mayOpen(req.viewer, k)).map(([k, r]) => html`<li><b>${r.title}</b><small>${r.about}</small><div class="row"><a class="button primary" href="${base}/reports/${k}">Open</a><a class="button" href="${base}/reports/${k}.xlsx">Excel</a></div></li>`)}
<li><b>All sales, one sheet</b><small>Passes and donations together, in every status.</small><div class="row"><a class="button" href="${base}/reports/sales.xlsx">Excel</a></div></li></ul>` })));
  router.get('/reports/sales.xlsx', ...guard, async (req, res) => send(res, 'RFC13-sales.xlsx', await salesReport(req.viewer)));
  router.get('/reports/:kind.xlsx', ...guard, async (req, res) => {
    check(req);
    const dates = period(req.query);
    send(res, `RFC13-${[req.params.kind, dates.from, dates.to].filter(Boolean).join('-')}.xlsx`, await reportFile(req.viewer, req.params.kind, dates));
  });
  router.get('/reports/:kind', ...guard, async (req, res) => {
    const { kind } = req.params;
    check(req);
    const dates = period(req.query), d = await reportData(req.viewer, kind, dates), p = Math.min(pageNumber(req), Math.max(1, Math.ceil(d.list.length / PER_PAGE))), r = REPORTS[kind];
    const day = (ago) => new Date(Date.now() + 5.5 * 3600e3 - ago * 864e5).toISOString().slice(0, 10), here = `${base}/reports/${kind}`, asked = new URLSearchParams(Object.entries(dates).filter(([, v]) => v)).toString();
    res.send(page(req, { title: r.title, body: html`<form class="filters report-dates"><label class="field"><span>${r.dates} from</span><input type="date" name="from" value="${dates.from}"></label><label class="field"><span>To</span><input type="date" name="to" value="${dates.to}"></label><button>Show</button></form>
<p class="links"><a href="${here}?from=${day(0)}&to=${day(0)}">Today</a><a href="${here}?from=${day(1)}&to=${day(1)}">Yesterday</a><a href="${here}?from=${day(6)}&to=${day(0)}">Last 7 days</a><a href="${here}">All dates</a></p>
<dl class="stats">${d.stats.map(([k, v]) => html`<div><dt>${k}</dt><dd>${v}</dd></div>`)}</dl>
<p><a class="button primary" href="${here}.xlsx${asked ? `?${asked}` : ''}">Download Excel</a></p>
${d.days?.length ? html`<div class="boards"><section><h2>By day</h2>${table(d.dayColumns, d.days.toReversed(), 'by-time')}</section><section><h2>By hour</h2>${table(d.hourColumns, d.hours, 'by-time')}</section></div>` : ''}
<section><h2>Details</h2>${d.list.length ? html`<p>${periodText(dates)}. Scroll sideways to see every column.</p>${table(d.columns, d.list.slice((p - 1) * PER_PAGE, p * PER_PAGE), 'all-fields')}${pager(req, p, d.list.length > p * PER_PAGE)}` : html`<p class="empty">Nothing in these dates.</p>`}</section>` }));
  });
}
