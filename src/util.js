import { randomBytes, createHash, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);
const COST = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scryptAsync(password.normalize('NFKC'), salt, 32, COST);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}
const DUMMY = `scrypt$${Buffer.alloc(16).toString('base64')}$${Buffer.alloc(32).toString('base64')}`;
// Does the same work when there is no account, so timing does not reveal which phones exist.
export async function checkPassword(password, stored) {
  const [, salt, key] = (stored || DUMMY).split('$');
  const got = await scryptAsync(String(password).normalize('NFKC'), Buffer.from(salt, 'base64'), 32, COST);
  return timingSafeEqual(got, Buffer.from(key, 'base64')) && Boolean(stored);
}
export const token = (bytes = 32) => randomBytes(bytes).toString('base64url');
export const sha256 = (s) => createHash('sha256').update(s).digest('hex');
// No look-alike characters: people type this from an email.
export function tempPassword() {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789';
  let out = '';
  while (out.length < 10) for (const b of randomBytes(16)) if (b < 248 && out.length < 10) out += abc[b % 31];
  return out;
}

export function normalizePhone(v) {
  let d = String(v ?? '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? d : null;
}
export function normalizeEmail(v) {
  const e = String(v ?? '').trim().toLowerCase();
  return e.length <= 200 && /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[a-z0-9-]{2,}$/.test(e) ? e : null;
}
export const cleanText = (v, max = 100) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
export const volunteerId = (n) => n ? `V${String(n).padStart(4, '0')}` : '';
export const isUuid = (v) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(String(v));

const nf = new Intl.NumberFormat('en-IN');
export const num = (n) => nf.format(Number(n));
export const rupees = (paise) => `₹${nf.format(Number(paise) / 100)}`;
const IST = 'Asia/Kolkata';
export const dateTime = (d) => d ? new Intl.DateTimeFormat('en-IN', { timeZone: IST, day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(d) : '';
export const shortDate = (d) => new Intl.DateTimeFormat('en-GB', { timeZone: IST, day: '2-digit', month: 'short', year: 'numeric' }).format(d);
export const clock = (d) => new Intl.DateTimeFormat('en-US', { timeZone: IST, hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(d);
export const dateOnly = (d) => new Intl.DateTimeFormat('en-GB', { timeZone: IST, day: 'numeric', month: 'long', year: 'numeric' }).format(d);

export class UserError extends Error {}
export class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
export const notFound = () => new HttpError(404, 'We could not find that page.');

// Small in-memory limiter. The portal runs as one process.
export function limiter(max, windowMs) {
  const hits = new Map();
  setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (v.until < now) hits.delete(k); }, windowMs).unref();
  return {
    blocked: (key) => { const h = hits.get(key); return Boolean(h && h.until > Date.now() && h.n >= max); },
    hit: (key) => { const h = hits.get(key); if (h && h.until > Date.now()) h.n++; else hits.set(key, { n: 1, until: Date.now() + windowMs }); },
    clear: (key) => hits.delete(key),
  };
}
