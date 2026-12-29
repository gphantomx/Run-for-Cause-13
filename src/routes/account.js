// Public pages, login, registration, password and onboarding.
import { Router } from 'express';
import { endSession, nextStep, signedIn, startSession, volunteer } from '../auth.js';
import { one, query, rows, tx } from '../db.js';
import { html, richText } from '../html.js';
import { field, newPasswordField, page, phoneField, problem } from '../layout.js';
import { queueEmail } from '../mail.js';
import { LOGOS, logoPng } from '../render.js';
import { PAGES, setting } from '../settings.js';
import { UserError, checkPassword, cleanText, hashPassword, isUuid, limiter, normalizeEmail, normalizePhone, notFound, sha256 } from '../util.js';

export const account = Router();
const perAccount = limiter(8, 15 * 60e3);
// Generous, because a whole college can share one address.
const perAddress = limiter(150, 15 * 60e3);
const registrations = limiter(60, 60 * 60e3);
const resets = limiter(3, 30 * 60e3);
const resetsPerAddress = limiter(40, 30 * 60e3);
const tooMany = 'Too many attempts. Please wait 15 minutes and try again.';

function passwordPair(body) {
  const p = String(body.password ?? '');
  if (p.length < 8 || p.length > 200) throw new UserError('Use a password of at least 8 characters.');
  if (p !== body.confirm) throw new UserError('The two passwords do not match.');
  return p;
}

account.get('/', (req, res) => res.redirect(req.viewer ? (req.viewer.admin ? '/admin' : '/dashboard') : '/login'));
for (const [key, title] of PAGES) {
  account.get(`/${key}`, (req, res) => res.send(page(req, { title, menu: false, wide: true, body: html`<article class="prose">${richText(setting(`page_${key}`))}</article>` })));
}
account.get('/brand/:key.png', async (req, res) => {
  if (!Object.hasOwn(LOGOS, req.params.key)) throw notFound();
  res.set('cache-control', 'public, max-age=300').type('png').send(await logoPng(req.params.key));
});

// Login
const loginPage = (req, error, phone) => page(req, { title: 'Volunteer login', menu: false, body: html`${problem(error)}
<form method="post" action="/login" class="stack">${phoneField(phone)}
${field('Password', 'password', { type: 'password', attrs: html`autocomplete="current-password"` })}<button class="primary">Log in</button></form>
<p class="links"><a href="/forgot">Forgot Password</a><a href="/register">Register as a new L1</a></p>` });
account.get('/login', (req, res) => req.viewer ? res.redirect('/') : res.send(loginPage(req)));
account.post('/login', async (req, res) => {
  const phone = normalizePhone(req.body.phone), key = phone || `invalid:${req.ip}`;
  if (perAddress.blocked(req.ip) || perAccount.blocked(key)) return res.status(429).send(loginPage(req, tooMany, req.body.phone));
  const u = phone && await one('select id, status, password_hash from users where phone=$1', [phone]);
  const ok = await checkPassword(String(req.body.password ?? ''), u?.password_hash);
  if (!ok || u.status === 'rejected') {
    perAddress.hit(req.ip); perAccount.hit(key);
    return res.status(401).send(loginPage(req, 'That phone number and password do not match.', req.body.phone));
  }
  if (u.status === 'pending') return res.status(403).send(loginPage(req, 'Your registration is waiting for your L2 to approve it. You will get an email when they do.', req.body.phone));
  if (u.status !== 'active') return res.status(403).send(loginPage(req, 'This account is deactivated. Please contact your senior.', req.body.phone));
  perAccount.clear(key);
  await endSession(req, res);
  await startSession(res, { userId: u.id });
  await query('update users set last_login_at=now() where id=$1', [u.id]);
  res.redirect(303, '/dashboard');
});
account.post('/logout', async (req, res) => {
  const wasAdmin = req.viewer?.admin;
  await endSession(req, res);
  res.redirect(303, wasAdmin ? '/admin/login' : '/login');
});

// Forgot password. The reply is the same for every phone number.
account.get('/forgot', (req, res) => res.send(page(req, { title: 'Forgot Password', menu: false, body: html`<p>Enter your phone number and we will email you a link to set a new password.</p>
<form method="post" action="/forgot" class="stack">${phoneField()}<button class="primary">Email me a link</button></form><p class="links"><a href="/login">Back to login</a></p>` })));
account.post('/forgot', async (req, res) => {
  const phone = normalizePhone(req.body.phone);
  if (phone && !resets.blocked(phone) && !resetsPerAddress.blocked(req.ip)) {
    resets.hit(phone); resetsPerAddress.hit(req.ip);
    await query(`insert into emails (kind, ref_id, to_email, priority) select 'reset', id, email, 1 from users where phone=$1 and status='active'`, [phone]);
  }
  res.send(page(req, { title: 'Check your email', menu: false, body: html`<p>If that phone number has an account, a link is on its way to its email address. The link works for 30 minutes.</p><p class="links"><a href="/login">Back to login</a></p>` }));
});
const findReset = (t) => one(`select r.user_id from password_resets r join users u on u.id=r.user_id where r.token_hash=$1 and r.expires_at > now() and u.status='active'`, [sha256(String(t ?? ''))]);
const resetPage = (req, t, error) => page(req, { title: 'Set a new password', menu: false, body: html`${problem(error)}<form method="post" action="/reset" class="stack">
<input type="hidden" name="t" value="${t}">${newPasswordField()}${newPasswordField('Repeat new password', 'confirm')}<button class="primary">Save password</button></form>` });
const deadLink = (req) => page(req, { title: 'This link has expired', menu: false, body: html`<p>Reset links work once, for 30 minutes.</p><p class="links"><a href="/forgot">Get a new link</a></p>` });
account.get('/reset', async (req, res) => (await findReset(req.query.t)) ? res.send(resetPage(req, req.query.t)) : res.status(400).send(deadLink(req)));
account.post('/reset', async (req, res) => {
  const r = await findReset(req.body.t);
  if (!r) return res.status(400).send(deadLink(req));
  let password;
  try { password = passwordPair(req.body); } catch (e) { return res.status(400).send(resetPage(req, req.body.t, e.message)); }
  const hash = await hashPassword(password);
  await tx(async (c) => {
    await c.query('update users set password_hash=$2, must_change_password=false where id=$1', [r.user_id, hash]);
    await c.query('delete from password_resets where user_id=$1', [r.user_id]);
    await c.query('delete from sessions where user_id=$1', [r.user_id]);
  });
  res.redirect(303, '/login?ok=reset');
});

// New L1 registration
const registerPage = async (req, error) => {
  const b = req.body || {};
  const seniors = await rows(`select id, name, college from users where level=2 and status='active' order by name`);
  return page(req, { title: 'Register as a new L1', menu: false, body: html`${problem(error)}
<form method="post" action="/register" class="stack">${field('Full name', 'name', { value: b.name, attrs: html`autocomplete="name" maxlength="80"` })}${phoneField(b.phone)}
${field('Email', 'email', { type: 'email', value: b.email, attrs: html`autocomplete="email"` })}${field('College', 'college', { value: b.college, attrs: html`maxlength="100"` })}
<label class="field"><span>Your L2</span><select name="senior" required><option value="">Choose your L2</option>${seniors.map((s) => html`<option value="${s.id}"${b.senior === s.id ? html` selected` : ''}>${s.name}${s.college ? ` (${s.college})` : ''}</option>`)}</select><small>They will approve your request.</small></label>
${newPasswordField('Create a password')}${newPasswordField('Repeat password', 'confirm')}<button class="primary">Send request</button></form><p class="links"><a href="/login">Back to login</a></p>` });
};
account.get('/register', async (req, res) => req.viewer ? res.redirect('/') : res.send(await registerPage(req)));
account.post('/register', async (req, res) => {
  try {
    if (registrations.blocked(req.ip)) throw new UserError('Too many registrations from this network. Please try again in an hour.');
    const name = cleanText(req.body.name, 80), college = cleanText(req.body.college), phone = normalizePhone(req.body.phone), email = normalizeEmail(req.body.email);
    if (!name || !college) throw new UserError('Enter your name and college.');
    if (!phone) throw new UserError('Enter a 10-digit Indian mobile number.');
    if (!email) throw new UserError('Enter a valid email address.');
    const password = passwordPair(req.body);
    const senior = isUuid(req.body.senior) && await one(`select id, email from users where id=$1 and level=2 and status='active'`, [req.body.senior]);
    if (!senior) throw new UserError('Choose your L2 from the list.');
    registrations.hit(req.ip);
    const hash = await hashPassword(password);
    await tx(async (c) => {
      await c.query(`delete from users where status='rejected' and (phone=$1 or email=$2)`, [phone, email]);
      const u = await c.query(`insert into users (name, phone, email, college, level, parent_id, status, password_hash) values ($1,$2,$3,$4,1,$5,'pending',$6) on conflict do nothing returning id`,
        [name, phone, email, college, senior.id, hash]);
      if (!u.rowCount) throw new UserError('That phone number or email is already registered. Try logging in, or use Forgot Password.');
      await queueEmail(c, 'approval_request', u.rows[0].id, senior.email, 3);
    });
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    return res.status(400).send(await registerPage(req, e.message));
  }
  res.send(page(req, { title: 'Request sent', menu: false, body: html`<p>Your L2 has been asked to approve you. You will get an email when they do, and then you can log in with your phone number and the password you just created.</p>` }));
});

// First login: password, terms, ID card. Registered L1s already chose a password.
const at = (path) => [signedIn, (req, res, next) => nextStep(req.viewer) === path ? next() : res.redirect(303, nextStep(req.viewer) || '/id-card')];

const firstPassword = (req, error) => page(req, { title: 'Set your password', menu: false, body: html`${problem(error)}<p>Choose a password to replace the temporary one from your email.</p>
<form method="post" class="stack">${newPasswordField()}${newPasswordField('Repeat new password', 'confirm')}<button class="primary">Save and continue</button></form>` });
account.get('/welcome/password', at('/welcome/password'), (req, res) => res.send(firstPassword(req)));
account.post('/welcome/password', at('/welcome/password'), async (req, res) => {
  try {
    const password = passwordPair(req.body);
    const { password_hash } = await one('select password_hash from users where id=$1', [req.viewer.id]);
    if (await checkPassword(password, password_hash)) throw new UserError('Choose a password that is different from the temporary one.');
    await query('update users set password_hash=$2, must_change_password=false where id=$1', [req.viewer.id, await hashPassword(password)]);
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    return res.status(400).send(firstPassword(req, e.message));
  }
  res.redirect(303, '/welcome/terms');
});

account.get('/welcome/terms', at('/welcome/terms'), (req, res) => res.send(page(req, { title: 'Terms and conditions', menu: false, body: html`
<article class="prose">${richText(setting('page_volunteer_terms'))}</article>
<form method="post" class="stack"><label class="check"><input type="checkbox" name="accept" value="yes" required> I accept these terms and conditions</label><button class="primary">Continue to my ID card</button></form>` })));
account.post('/welcome/terms', at('/welcome/terms'), async (req, res) => {
  if (req.body.accept !== 'yes') return res.redirect(303, '/welcome/terms');
  await query('update users set terms_at=now() where id=$1', [req.viewer.id]);
  res.redirect(303, '/id-card');
});

// Change password, shared by volunteers and Admin
const changePage = (req, error) => page(req, { title: 'Change Password', body: html`${problem(error)}<form method="post" class="stack">
${field('Current password', 'current', { type: 'password', attrs: html`autocomplete="current-password"` })}${newPasswordField()}${newPasswordField('Repeat new password', 'confirm')}<button class="primary">Change password</button></form>` });
export function changePassword(router, path, guard, table) {
  const users = table === 'users';
  router.get(path, guard, (req, res) => res.send(changePage(req)));
  router.post(path, guard, async (req, res) => {
    const id = req.viewer.id, key = `change:${id}`;
    try {
      if (perAccount.blocked(key)) throw new UserError(tooMany);
      const { password_hash } = await one(`select password_hash from ${table} where id=$1`, [id]);
      if (!(await checkPassword(String(req.body.current ?? ''), password_hash))) { perAccount.hit(key); throw new UserError('Your current password is not correct.'); }
      await query(`update ${table} set password_hash=$2 where id=$1`, [id, await hashPassword(passwordPair(req.body))]);
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      return res.status(400).send(changePage(req, e.message));
    }
    // Log out every other device, then keep this one signed in.
    await query(`delete from sessions where ${users ? 'user_id' : 'admin_id'}=$1`, [id]);
    await startSession(res, users ? { userId: id } : { adminId: id });
    res.redirect(303, `${req.baseUrl}${path}?ok=password`);
  });
}
changePassword(account, '/password', volunteer, 'users');
