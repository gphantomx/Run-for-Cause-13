// Outgoing email goes through a queue in the database, so a slow or failing mail
// server never blocks a sale. Passwords and reset links are made at the moment of
// sending and only their hashes are stored.
import nodemailer from 'nodemailer';
import { config } from './config.js';
import { one, query } from './db.js';
import { html } from './html.js';
import { passPng, receiptPng } from './render.js';
import { eventDate, setting } from './settings.js';
import { hashPassword, rupees, sha256, tempPassword, token } from './util.js';

const { smtp, baseUrl } = config;
let transport = nodemailer.createTransport({
  host: smtp.host || '127.0.0.1', port: smtp.port, secure: smtp.port === 465,
  requireTLS: config.production && smtp.port !== 465,
  auth: smtp.user ? { user: smtp.user, pass: smtp.pass } : undefined,
  connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000,
});

// Lower priority number is sent first, so a big import never delays a buyer's pass.
export const queueEmail = (db, kind, refId, to, priority = 5) =>
  db.query('insert into emails (kind, ref_id, to_email, priority) values ($1,$2,$3,$4)', [kind, refId, to, priority]);

const button = (url, label) => html`<p style="margin:24px 0"><a href="${url}" style="background:#ffc72c;color:#081427;padding:12px 22px;border-radius:8px;text-decoration:none;font-weight:bold">${label}</a></p>`;
const wrap = (body) => html`<!doctype html><html><body style="margin:0;background:#eaf0f8;padding:24px 12px;font-family:Arial,Helvetica,sans-serif;color:#081427">
<div style="max-width:560px;margin:auto;background:#fff;border-radius:12px;overflow:hidden"><div style="background:#081427;color:#ffc72c;padding:18px 24px;font-size:20px;font-weight:bold">RFC 13 · Run for a Cause</div>
<div style="padding:24px;font-size:16px;line-height:1.5">${body}</div></div></body></html>`.toString();

const saleFor = (id) => one(`select s.*, u.name volunteer_name from sales s join users u on u.id=s.volunteer_id where s.id=$1`, [id]);
const userFor = (id) => one('select * from users where id=$1', [id]);

// Each builder returns null when the email no longer applies.
const builders = {
  async welcome(id) {
    const u = await userFor(id);
    if (!u || u.status !== 'active' || !u.must_change_password) return null;
    const password = tempPassword();
    await query('update users set password_hash=$2 where id=$1 and must_change_password', [id, await hashPassword(password)]);
    return {
      subject: 'Your RFC 13 volunteer login',
      text: `Hi ${u.name},\n\nYour RFC 13 volunteer account is ready.\n\nLogin page: ${baseUrl}/login\nPhone number: ${u.phone}\nTemporary password: ${password}\n\nYou will set your own password when you log in. If you have more than one of these emails, use the newest.`,
      html: wrap(html`<p>Hi ${u.name},</p><p>Your RFC 13 volunteer account is ready.</p><p>Phone number: <b>${u.phone}</b><br>Temporary password: <b style="font-family:monospace;font-size:18px">${password}</b></p>${button(`${baseUrl}/login`, 'Log in')}<p>You will set your own password when you log in. If you have more than one of these emails, use the newest.</p>`),
      after: () => query('update users set welcome_sent_at=now() where id=$1', [id]),
    };
  },
  async reset(id) {
    const u = await userFor(id);
    if (!u || u.status !== 'active') return null;
    const t = token();
    await query(`insert into password_resets (token_hash, user_id, expires_at) values ($1,$2, now() + interval '30 minutes')`, [sha256(t), id]);
    const url = `${baseUrl}/reset?t=${t}`;
    return {
      subject: 'Reset your RFC 13 password',
      text: `Hi ${u.name},\n\nSet a new password here within 30 minutes:\n${url}\n\nIf you did not ask for this, ignore this email.`,
      html: wrap(html`<p>Hi ${u.name},</p><p>Use this button within 30 minutes to set a new password.</p>${button(url, 'Set new password')}<p>If you did not ask for this, ignore this email.</p>`),
    };
  },
  async approval_request(id) {
    const u = await userFor(id);
    const l2 = u?.status === 'pending' && await userFor(u.parent_id);
    if (!l2) return null;
    const url = `${baseUrl}/approvals`;
    return {
      subject: `${u.name} wants to join your team`,
      text: `Hi ${l2.name},\n\n${u.name} (${u.college}) has registered as an L1 on your team. Approve or reject the request here:\n${url}`,
      html: wrap(html`<p>Hi ${l2.name},</p><p><b>${u.name}</b> (${u.college}) has registered as an L1 on your team.</p>${button(url, 'Review request')}`),
    };
  },
  async approved(id) {
    const u = await userFor(id);
    if (!u || u.status !== 'active') return null;
    return {
      subject: 'You are approved for RFC 13',
      text: `Hi ${u.name},\n\nYour registration is approved. Log in with your phone number and the password you chose:\n${baseUrl}/login`,
      html: wrap(html`<p>Hi ${u.name},</p><p>Your registration is approved. Log in with your phone number and the password you chose, then accept the terms to get your ID card.</p>${button(`${baseUrl}/login`, 'Log in')}`),
    };
  },
  async rejected(id) {
    const u = await userFor(id);
    if (!u || u.status !== 'rejected') return null;
    return {
      subject: 'Your RFC 13 registration',
      text: `Hi ${u.name},\n\nYour L2 did not approve this registration. If you chose the wrong L2, you can register again:\n${baseUrl}/register`,
      html: wrap(html`<p>Hi ${u.name},</p><p>Your L2 did not approve this registration. If you chose the wrong L2, you can register again.</p>${button(`${baseUrl}/register`, 'Register again')}`),
    };
  },
  async pass(id) {
    const s = await saleFor(id);
    if (s?.status !== 'paid') return null;
    return {
      subject: `Your RFC 13 pass ${s.doc_number}`,
      text: `Hi ${s.buyer_name},\n\nThank you. Your payment of ${rupees(s.amount_paise)} is confirmed.\n\nBooking number: ${s.doc_number}\nPasses: ${s.units}\nDate: ${eventDate()}\nVenue: ${setting('venue')}\nVolunteer: ${s.volunteer_name}\n\nYour QR pass is attached. Show it at the gate and keep it private.`,
      html: wrap(html`<p>Hi ${s.buyer_name},</p><p>Thank you. Your payment of ${rupees(s.amount_paise)} is confirmed. Show this QR pass at the gate and keep it private.</p><p><img src="cid:doc" alt="RFC 13 QR pass ${s.doc_number}, admits ${s.units}" width="512" style="width:100%;height:auto;border-radius:8px"></p><p>Booking number: <b>${s.doc_number}</b><br>Passes: <b>${s.units}</b><br>Date: ${eventDate()}<br>Venue: ${setting('venue')}</p>`),
      attachments: [{ filename: `${s.doc_number}.png`, content: await passPng(s), cid: 'doc' }],
    };
  },
  async receipt(id) {
    const s = await saleFor(id);
    if (s?.status !== 'paid') return null;
    return {
      subject: `Thank you for your RFC 13 donation (${s.doc_number})`,
      text: `Hi ${s.buyer_name},\n\nThank you for donating ${rupees(s.amount_paise)} to RFC 13.\n\nReceipt number: ${s.doc_number}\nRazorpay payment ID: ${s.payment_id}\nVolunteer: ${s.volunteer_name}\n\nThis receipt is not an entry pass and is not an 80G tax certificate.`,
      html: wrap(html`<p>Hi ${s.buyer_name},</p><p>Thank you for donating <b>${rupees(s.amount_paise)}</b> to RFC 13. Your receipt is below.</p><p><img src="cid:doc" alt="Donation receipt ${s.doc_number}" width="512" style="width:100%;height:auto;border-radius:8px"></p>`),
      attachments: [{ filename: `${s.doc_number}.png`, content: await receiptPng(s), cid: 'doc' }],
    };
  },
};

let running = false;
export async function sendQueued() {
  if (running) return;
  running = true;
  try {
    for (;;) {
      const job = await one(`select * from emails where status='queued' and next_at <= now() order by priority, id limit 1`);
      if (!job) return;
      const started = Date.now();
      try {
        const m = await builders[job.kind](job.ref_id);
        if (!m) { await query(`update emails set status='skipped' where id=$1`, [job.id]); continue; }
        const { after, ...message } = m;
        await transport.sendMail({ from: smtp.from, replyTo: smtp.replyTo, to: job.to_email, ...message });
        await query(`update emails set status='sent', sent_at=now(), attempts=attempts+1, error=null where id=$1`, [job.id]);
        await after?.();
      } catch (e) {
        // Retries after 1, 4, 16, 64 and 256 minutes, then stays visible to Admin as failed.
        console.error('email failed', job.id, job.kind, e.message);
        await query(`update emails set attempts=attempts+1, error=$2, status=case when attempts >= 5 then 'failed' else 'queued' end,
          next_at = now() + (interval '1 minute' * power(4, attempts)) where id=$1`, [job.id, String(e.message).slice(0, 300)]);
      }
      await new Promise((r) => setTimeout(r, Math.max(0, 60000 / smtp.perMinute - (Date.now() - started))));
    }
  } finally { running = false; }
}
