// Tagged template that escapes every value unless it is itself html`` output.
class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
const MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escape = (v) => String(v).replace(/[&<>"']/g, (c) => MAP[c]);
const put = (v) => {
  if (v === null || v === undefined || v === false || v === true) return '';
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(put).join('');
  return escape(v);
};
export const html = (parts, ...values) =>
  new Raw(parts.reduce((out, p, i) => out + p + (i < values.length ? put(values[i]) : ''), ''));

// Admin-edited page text: "## heading", "- list item", blank line between paragraphs.
export function richText(text) {
  return String(text).replace(/\r/g, '').split(/\n{2,}/).map((b) => b.trim()).filter(Boolean).map((block) => {
    if (block.startsWith('## ')) return html`<h2>${block.slice(3)}</h2>`;
    const lines = block.split('\n');
    if (lines.every((l) => l.startsWith('- '))) return html`<ul>${lines.map((l) => html`<li>${l.slice(2)}</li>`)}</ul>`;
    return html`<p>${lines.map((l, i) => html`${i ? html`<br>` : ''}${l}`)}</p>`;
  });
}
