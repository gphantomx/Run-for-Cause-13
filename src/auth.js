import { config } from './config.js';
import { one, query } from './db.js';
import { HttpError, sha256, token } from './util.js';

const COOKIE = config.production ? '__Host-rfc13' : 'rfc13';
const HOURS = { user: 24 * 14, admin: 12 };
const readCookie = (req) => (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
const cookieOptions = { httpOnly: true, secure: config.production, sameSite: 'lax', path: '/' };

export async function startSession(res, { userId = null, adminId = null }) {
  const t = token(), hours = adminId ? HOURS.admin : HOURS.user;
  await query(`insert into sessions (token_hash, user_id, admin_id, expires_at) values ($1,$2,$3, now() + make_interval(hours => $4))`, [sha256(t), userId, adminId, hours]);
  res.cookie(COOKIE, t, { ...cookieOptions, maxAge: hours * 3600e3 });
}
export async function endSession(req, res) {
  const t = readCookie(req);
  if (t) await query('delete from sessions where token_hash=$1', [sha256(t)]);
  res.clearCookie(COOKIE, cookieOptions);
}

// Looks the account up on every request, so deactivation and moves apply at once.
export async function loadViewer(req, res, next) {
  const t = readCookie(req);
  if (t) {
    const s = await one('select user_id, admin_id from sessions where token_hash=$1 and expires_at > now()', [sha256(t)]);
    if (s?.admin_id) {
      const a = await one('select id, email from admins where id=$1', [s.admin_id]);
      if (a) req.viewer = { admin: true, ...a };
    } else if (s?.user_id) {
      req.viewer = await one(
        `select u.id, u.name, u.phone, u.email, u.college, u.level, u.parent_id, u.is_scanner, u.must_change_password, u.volunteer_no, u.terms_at, p.name senior_name,
           (select count(*)::int from users k where k.parent_id=u.id and k.status='pending') pending
         from users u left join users p on p.id=u.parent_id where u.id=$1 and u.status='active'`, [s.user_id]);
    }
  }
  next();
}

export const nextStep = (v) => v.must_change_password ? '/welcome/password' : !v.terms_at ? '/welcome/terms' : null;

export const signedIn = (req, res, next) => req.viewer && !req.viewer.admin ? next() : res.redirect(303, req.viewer ? '/admin' : '/login');
export const volunteer = (req, res, next) => signedIn(req, res, () => {
  const step = nextStep(req.viewer);
  return step ? res.redirect(303, step) : next();
});
export const admin = (req, res, next) => {
  if (req.viewer?.admin) return next();
  if (req.viewer) throw new HttpError(403, 'Only Admin can open this page.');
  res.redirect(303, '/admin/login');
};
export const minLevel = (n) => (req, res, next) => {
  if (req.viewer.level < n) throw new HttpError(403, 'Your level cannot open this page.');
  next();
};

// Rejects form posts that come from another website.
export function sameOrigin(req, res, next) {
  if (['GET', 'HEAD'].includes(req.method)) return next();
  const origin = req.headers.origin;
  const ok = origin ? origin === new URL(config.baseUrl).origin : req.headers['sec-fetch-site'] === 'same-origin';
  if (!ok) throw new HttpError(403, 'This form was opened from the wrong address. Please reload the page and try again.');
  next();
}
