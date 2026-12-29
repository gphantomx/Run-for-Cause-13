// Every change to a sale's money status happens in this file, and only from
// something Razorpay said: a signed webhook or a reply from Razorpay's API.
import { one, query, tx, rows } from './db.js';
import { config } from './config.js';
import * as razorpay from './razorpay.js';
import { queueEmail } from './mail.js';
import { UserError, token } from './util.js';

export const MAX_QR_RUPEES = 100000;   // usual UPI limit for one payment
export const MAX_LINK_RUPEES = 500000;

export async function createSale(volunteer, input) {
  // The form carries the sale ID, so a double tap returns the same sale.
  const inserted = await one(
    `insert into sales (id, volunteer_id, buyer_name, buyer_phone, buyer_email, type, units, amount_paise, method)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict (id) do nothing returning *`,
    [input.id, volunteer.id, input.name, input.phone, input.email, input.type, input.units, input.units * 10000, input.method]);
  if (!inserted) return input.id;

  const life = input.method === 'qr' ? config.razorpay.qrMinutes * 60e3 : config.razorpay.linkHours * 3600e3;
  const expires = new Date(Date.now() + life);
  try {
    const r = input.method === 'qr' ? await razorpay.createQr(inserted, expires) : await razorpay.createLink(inserted, expires);
    const url = r.image_url || r.short_url;
    if (!r.id || !/^https?:\/\//.test(url || '')) throw new Error('Razorpay reply had no id or url');
    await query(`update sales set status='pending', rzp_ref=$2, rzp_url=$3, expires_at=$4 where id=$1`, [inserted.id, r.id, url, expires]);
  } catch (e) {
    console.error('sale could not start', inserted.id, e.message);
    await query(`update sales set status='failed' where id=$1`, [inserted.id]);
  }
  return inserted.id;
}

const refundedTotal = async (c, paymentId) =>
  Number((await c.query('select coalesce(sum(amount_paise),0) n from refunds where payment_id=$1', [paymentId])).rows[0].n);

async function issue(c, sale, payment, reason) {
  await c.query('insert into payment_issues (payment_id, sale_id, amount_paise, reason) values ($1,$2,$3,$4) on conflict do nothing',
    [payment.id, sale.id, payment.amount, reason]);
}

// Counts a payment once. Safe to call any number of times with the same payment.
export async function creditPayment(c, rzpRef, payment) {
  const sale = (await c.query('select * from sales where rzp_ref=$1 for update', [rzpRef])).rows[0];
  if (!sale) return 'not-ours'; // The Razorpay account is shared with other Street Cause payments.
  if (!payment?.id || !['captured', 'refunded'].includes(payment.status)) return 'not-captured';
  if (sale.payment_id === payment.id) return 'duplicate';
  if (sale.payment_id) { await issue(c, sale, payment, 'Second payment on the same sale'); return 'extra'; }
  if (payment.amount !== sale.amount_paise || payment.currency !== 'INR') {
    await issue(c, sale, payment, 'Amount does not match the sale');
    await c.query(`update sales set status='mismatch' where id=$1`, [sale.id]);
    return 'mismatch';
  }
  // A real, matching payment counts even if it lands just after the QR expired.
  const pass = sale.type === 'pass';
  const n = (await c.query(`select nextval($1) n`, [pass ? 'pass_number' : 'receipt_number'])).rows[0].n;
  const doc = `RFC13-${pass ? 'P' : 'D'}-${String(n).padStart(5, '0')}`;
  await c.query(`update sales set status='paid', payment_id=$2, paid_at=now(), doc_number=$3, pass_token=$4 where id=$1`,
    [sale.id, payment.id, doc, pass ? token(24) : null]);
  if (!(await applyRefund(c, payment.id))) await queueEmail(c, pass ? 'pass' : 'receipt', sale.id, sale.buyer_email, 1);
  return 'paid';
}

// Reverses a sale once the whole amount has been refunded.
async function applyRefund(c, paymentId) {
  const sale = (await c.query('select * from sales where payment_id=$1 for update', [paymentId])).rows[0];
  if (!sale || (await refundedTotal(c, paymentId)) < sale.amount_paise) return false;
  await c.query(`update sales set status='refunded', refunded_at=coalesce(refunded_at, now()) where id=$1`, [sale.id]);
  return true;
}

export async function handleWebhook(eventId, body) {
  return tx(async (c) => {
    const first = await c.query('insert into webhook_events (event_id, event) values ($1,$2) on conflict do nothing', [eventId, String(body.event)]);
    if (!first.rowCount) return 'duplicate';
    const entity = (k) => body.payload?.[k]?.entity;
    switch (body.event) {
      case 'qr_code.credited': return creditPayment(c, entity('qr_code')?.id, entity('payment'));
      case 'payment_link.paid': return creditPayment(c, entity('payment_link')?.id, entity('payment'));
      case 'payment_link.expired': case 'payment_link.cancelled': {
        const to = body.event.endsWith('expired') ? 'expired' : 'cancelled';
        await c.query(`update sales set status=$2 where rzp_ref=$1 and status='pending'`, [entity('payment_link')?.id, to]);
        return to;
      }
      case 'refund.processed': {
        const r = entity('refund');
        if (!r?.id || !r.payment_id) return 'ignored';
        await c.query('insert into refunds (refund_id, payment_id, amount_paise) values ($1,$2,$3) on conflict do nothing', [r.id, r.payment_id, r.amount]);
        return (await applyRefund(c, r.payment_id)) ? 'refunded' : 'noted';
      }
      default: return 'ignored';
    }
  });
}

// Checks a sale with Razorpay's API and settles it if it was paid.
export async function reconcile(sale) {
  for (const p of await razorpay.capturedPayments(sale)) await tx((c) => creditPayment(c, sale.rzp_ref, p));
}

const lastCheck = new Map();
export async function reconcileSoon(sale) {
  if (sale.status !== 'pending' || Date.now() - (lastCheck.get(sale.id) || 0) < 10000) return;
  lastCheck.set(sale.id, Date.now());
  await reconcile(sale).catch((e) => console.error('payment check failed', sale.id, e.message));
}

export async function sweepSales() {
  for (const [k, t] of lastCheck) if (Date.now() - t > 3600e3) lastCheck.delete(k);
  await query(`update sales set status='failed' where status='creating' and created_at < now() - interval '5 minutes'`);
  // A minute's grace, then ask Razorpay one last time before calling it expired.
  for (const sale of await rows(`select * from sales where status='pending' and expires_at < now() - interval '1 minute' order by expires_at limit 100`)) {
    try {
      await reconcile(sale);
      await query(`update sales set status='expired' where id=$1 and status='pending'`, [sale.id]);
    } catch (e) { console.error('expiry check failed', sale.id, e.message); }
  }
}

export async function cancelSale(sale) {
  if (sale.status !== 'pending') throw new UserError('This sale can no longer be cancelled.');
  try { await razorpay.cancel(sale); } catch (e) {
    console.error('cancel failed', sale.id, e.message);
    await reconcile(sale).catch(() => {});
    throw new UserError('Razorpay could not cancel this payment. Check whether it has just been paid, then try again.');
  }
  await query(`update sales set status='cancelled' where id=$1 and status='pending'`, [sale.id]);
}

export async function resend(sale) {
  if (sale.status !== 'paid') throw new UserError('Only a paid sale has a pass or receipt to send.');
  const ok = await query(`update sales set last_sent_at=now() where id=$1 and (last_sent_at is null or last_sent_at < now() - interval '1 minute')`, [sale.id]);
  if (!ok.rowCount) throw new UserError('That was sent less than a minute ago. Please wait a little before sending again.');
  await queueEmail({ query }, sale.type === 'pass' ? 'pass' : 'receipt', sale.id, sale.buyer_email, 1);
}
