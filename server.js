import { createHash } from 'node:crypto';
import express from 'express';
import { loadViewer, sameOrigin } from './src/auth.js';
import { config } from './src/config.js';
import { migrate, pool, query } from './src/db.js';
import { html } from './src/html.js';
import { page } from './src/layout.js';
import { sendQueued } from './src/mail.js';
import { validSignature } from './src/razorpay.js';
import { account } from './src/routes/account.js';
import { adminRoutes } from './src/routes/admin.js';
import { portal } from './src/routes/portal.js';
import { handleWebhook, sweepSales } from './src/sales.js';
import { loadSettings } from './src/settings.js';
import { UserError, notFound } from './src/util.js';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', config.production ? 1 : false);
app.set('query parser', 'simple');

const images = `'self' blob: https:${config.production ? '' : ' http:'}`;
app.use((req, res, next) => {
  res.set({
    'content-security-policy': `default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src ${images}; media-src 'self' blob:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
    'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', 'permissions-policy': 'camera=(), microphone=(), geolocation=()',
    ...(config.production ? { 'strict-transport-security': 'max-age=31536000' } : {}),
  });
  next();
});
app.use(express.static(new URL('./public', import.meta.url).pathname, { maxAge: config.production ? '1h' : 0 }));
app.get('/healthz', async (req, res) => { await query('select 1'); res.send('ok'); });

// Razorpay confirmations. The signature covers the exact bytes, so read the raw body.
app.post('/webhooks/razorpay', express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !validSignature(req.body, req.get('x-razorpay-signature'))) return res.status(400).send('bad signature');
  const id = req.get('x-razorpay-event-id') || createHash('sha256').update(req.body).digest('hex');
  // An error here returns 500, and Razorpay tries again later.
  res.send(await handleWebhook(id, JSON.parse(req.body.toString('utf8'))));
});

app.use((req, res, next) => { res.set('cache-control', 'private, no-store'); next(); });
app.use(sameOrigin, express.urlencoded({ extended: false, limit: '500kb' }), loadViewer);
app.use((req, res, next) => { req.body ??= {}; next(); });
app.use(account);
app.use(portal);
app.use('/admin', adminRoutes);
app.use((req, res, next) => next(notFound()));
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err instanceof UserError ? 400 : err.status || (err.code === 'LIMIT_FILE_SIZE' ? 413 : 500);
  if (status >= 500) console.error(req.method, req.path, err);
  const text = err instanceof UserError || err.constructor.name === 'HttpError' ? err.message : status === 413 ? 'That file is too large.' : status < 500 ? 'That request could not be read.' : 'Something went wrong on our side. Please try again.';
  res.status(status).send(page(req, { title: status === 404 ? 'Page not found' : status >= 500 ? 'Something went wrong' : 'That did not work', body: html`<p>${text}</p><p><a href="/">Go to the home page</a></p>`, menu: Boolean(req.viewer) }));
});

async function cleanUp() {
  await query('delete from sessions where expires_at < now()');
  await query('delete from password_resets where expires_at < now()');
  await query(`delete from imports where created_at < now() - interval '1 day'`);
}
const every = (ms, fn) => setInterval(() => fn().catch((e) => console.error('background job failed', e.message)), ms);

await migrate();
await loadSettings();
const server = app.listen(config.port, () => console.log(`RFC 13 portal on ${config.baseUrl}`));
const timers = [every(3000, sendQueued), every(60e3, sweepSales), every(3600e3, cleanUp)];
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => {
  timers.forEach(clearInterval);
  server.close(() => pool.end().then(() => process.exit(0)));
  setTimeout(() => process.exit(0), 8000).unref();
});
