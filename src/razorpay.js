import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from './config.js';

const { apiBase, keyId, keySecret, webhookSecret } = config.razorpay;

async function call(method, path, body) {
  const res = await fetch(apiBase + path, {
    method,
    headers: {
      authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Razorpay ${method} ${path}: ${res.status} ${data.error?.description || ''}`);
  return data;
}

const unix = (d) => Math.floor(d.getTime() / 1000);

export const createQr = (sale, expires) => call('POST', '/payments/qr_codes', {
  type: 'upi_qr',
  name: 'RFC 13',
  usage: 'single_use',
  fixed_amount: true,
  payment_amount: sale.amount_paise,
  description: sale.type === 'pass' ? `RFC 13 pass x ${sale.units}` : 'RFC 13 donation',
  close_by: unix(expires),
  notes: { sale_id: sale.id },
});

export const createLink = (sale, expires) => call('POST', '/payment_links', {
  amount: sale.amount_paise,
  currency: 'INR',
  accept_partial: false,
  expire_by: unix(expires),
  reference_id: sale.id,
  description: sale.type === 'pass' ? `RFC 13 (Run for a Cause) pass x ${sale.units}` : 'RFC 13 (Run for a Cause) donation',
  customer: { name: sale.buyer_name, email: sale.buyer_email, contact: `+91${sale.buyer_phone}` },
  notify: { sms: true, email: true },
  notes: { sale_id: sale.id },
});

export const cancel = (sale) => sale.method === 'qr'
  ? call('POST', `/payments/qr_codes/${encodeURIComponent(sale.rzp_ref)}/close`)
  : call('POST', `/payment_links/${encodeURIComponent(sale.rzp_ref)}/cancel`);

// Asks Razorpay directly for captured payments on a sale. Covers a missed webhook.
export async function capturedPayments(sale) {
  const ref = encodeURIComponent(sale.rzp_ref);
  if (sale.method === 'qr') {
    const list = await call('GET', `/payments/qr_codes/${ref}/payments`);
    return (list.items || []).filter((p) => p.status === 'captured' || p.status === 'refunded');
  }
  const link = await call('GET', `/payment_links/${ref}`);
  const found = [];
  for (const p of link.payments || []) {
    if (p.status !== 'captured' && p.status !== 'refunded') continue;
    found.push(await call('GET', `/payments/${encodeURIComponent(p.payment_id)}`));
  }
  return found;
}

export function validSignature(rawBody, signature) {
  if (!webhookSecret || typeof signature !== 'string') return false;
  const expected = Buffer.from(createHmac('sha256', webhookSecret).update(rawBody).digest('hex'));
  const got = Buffer.from(signature);
  return got.length === expected.length && timingSafeEqual(got, expected);
}
