// A stand-in for Razorpay, for tests and the local demo only. It is never part of
// the running portal: the portal talks to it only when RAZORPAY_API_BASE says so.
import { createHmac, randomBytes } from 'node:crypto';
import express from 'express';
import QRCode from 'qrcode';

export function fakeRazorpay({ port, appUrl, webhookSecret }) {
  const base = `http://localhost:${port}`, items = new Map(), payments = new Map();
  const id = (p) => `${p}_${randomBytes(7).toString('hex')}`;
  const app = express();
  app.use(express.json());
  const need = (req, res, next) => (items.has(req.params.id) ? next() : res.status(404).json({ error: { description: 'not found' } }));

  const send = async (event, payload, { secret = webhookSecret, eventId = id('evt') } = {}) => {
    const body = JSON.stringify({ entity: 'event', event, payload });
    const r = await fetch(`${appUrl}/webhooks/razorpay`, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-razorpay-event-id': eventId, 'x-razorpay-signature': createHmac('sha256', secret).update(body).digest('hex') } });
    return { status: r.status, text: await r.text() };
  };
  async function pay(ref, { amount, webhook = true, ...options } = {}) {
    const item = items.get(ref);
    const p = { id: id('pay'), entity: 'payment', amount: amount ?? (item.payment_amount || item.amount), currency: 'INR', status: 'captured', method: 'upi' };
    payments.set(p.id, p); item.paid.push(p);
    if (!webhook) return { payment: p };
    return { payment: p, reply: ref.startsWith('qr_') ? await send('qr_code.credited', { payment: { entity: p }, qr_code: { entity: item } }, options) : await send('payment_link.paid', { payment_link: { entity: item }, payment: { entity: p } }, options) };
  }
  const refund = (paymentId, amount = payments.get(paymentId).amount) =>
    send('refund.processed', { refund: { entity: { id: id('rfnd'), payment_id: paymentId, amount, status: 'processed' } }, payment: { entity: payments.get(paymentId) } });

  app.post('/v1/payments/qr_codes', (req, res) => { const q = { ...req.body, id: id('qr'), status: 'active', paid: [] }; q.image_url = `${base}/qr/${q.id}.png`; items.set(q.id, q); res.json(q); });
  app.get('/v1/payments/qr_codes/:id/payments', need, (req, res) => res.json({ items: items.get(req.params.id).paid }));
  app.post('/v1/payments/qr_codes/:id/close', need, (req, res) => res.json({ ...items.get(req.params.id), status: 'closed' }));
  app.post('/v1/payment_links', (req, res) => { const l = { ...req.body, id: id('plink'), status: 'created', paid: [] }; l.short_url = `${base}/pay/${l.id}`; items.set(l.id, l); res.json(l); });
  app.get('/v1/payment_links/:id', need, (req, res) => { const l = items.get(req.params.id); res.json({ ...l, payments: l.paid.map((p) => ({ payment_id: p.id, amount: p.amount, status: p.status })) }); });
  app.post('/v1/payment_links/:id/cancel', need, (req, res) => res.json({ ...items.get(req.params.id), status: 'cancelled' }));
  app.get('/v1/payments/:id', (req, res) => res.json(payments.get(req.params.id)));
  app.get('/qr/:id.png', async (req, res) => res.type('png').send(await QRCode.toBuffer(`${base}/pay/${req.params.id}`, { width: 600 })));
  app.get('/pay/:id', need, (req, res) => { const i = items.get(req.params.id); res.send(`<h1>Fake Razorpay</h1><p>Demo only. No real money.</p><form method="post"><button>Pay ₹${(i.payment_amount || i.amount) / 100}</button></form>`); });
  app.post('/pay/:id', need, async (req, res) => { await pay(req.params.id); res.send('<h1>Paid (demo)</h1>'); });

  return new Promise((resolve) => { const server = app.listen(port, () => resolve({ pay, refund, send, items, close: () => server.close() })); });
}
