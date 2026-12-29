// Local demo with a fake Razorpay and made-up people. WIPES the database in DEMO_DATABASE_URL,
// whose name must end in _demo. Emails are printed as failed because no mail server is set.
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { fakeRazorpay } from './fake-razorpay.js';

const url = process.env.DEMO_DATABASE_URL || 'postgres://postgres@localhost:5433/rfc13_demo';
if (!/_demo$/.test(new URL(url).pathname)) throw new Error('The demo database name must end in _demo');
const wipe = new pg.Client({ connectionString: url });
await wipe.connect(); await wipe.query('drop schema public cascade; create schema public'); await wipe.end();
Object.assign(process.env, { NODE_ENV: 'development', PORT: '3000', BASE_URL: 'http://localhost:3000', DATABASE_URL: url, RAZORPAY_API_BASE: 'http://localhost:3001/v1', RAZORPAY_KEY_ID: 'rzp_test_demo', RAZORPAY_KEY_SECRET: 'demo', RAZORPAY_WEBHOOK_SECRET: 'demo', SMTP_HOST: '127.0.0.1', SMTP_PORT: '1' });
const rzp = await fakeRazorpay({ port: 3001, appUrl: 'http://localhost:3000', webhookSecret: 'demo' });
await import('../server.js');
const { one, query } = await import('../src/db.js');
const { hashPassword } = await import('../src/util.js');
const { createSale } = await import('../src/sales.js');
const hash = await hashPassword('demo-pass');
await query('insert into admins (email, password_hash) values ($1,$2)', ['admin@demo.test', hash]);
const ids = {};
// 8 more L2s and 42 more L1s, so the leaderboards are full.
const more = [];
const first = ['Aarav', 'Bhavya', 'Charan', 'Deepika', 'Eshan', 'Gayatri', 'Hemanth', 'Ishita', 'Jayanth', 'Keerthi', 'Lokesh', 'Mounika', 'Naveen', 'Pallavi', 'Rahul', 'Sahithi', 'Tejaswi', 'Uday', 'Varsha', 'Yash'], last = ['Reddy', 'Khan', 'Rao', 'Sharma', 'Naidu', 'Thomas', 'Goud'];
for (let i = 0; i < 50; i++) more.push([101 + i, `${first[i % 20]} ${last[(i * 3 + Math.floor(i / 20)) % 7]}`, i < 8 ? 2 : 1, i < 8 ? [3, 4, 15][i % 3] : [101 + (i % 8), 6, 11, 16][i % 4 ? 0 : (i / 4) % 4], 2 + (i * 11) % 23]);
for (const [n, name, level, senior, sold] of [[1, 'Ananya Rao', 8, null, 3], [2, 'Karthik Reddy', 6, 1, 5], [3, 'Meghana Iyer', 4, 2, 12], [4, 'Rohan Varma', 4, 2, 8], [5, 'Sai Priya', 2, 3, 21], [6, 'Imran Khan', 2, 4, 17], [7, 'Divya Nair', 1, 5, 34], [8, 'Arjun Das', 1, 5, 9], [9, 'Sneha Kulkarni', 1, 6, 26], [10, 'New Volunteer', 1, 5, 0],
  [11, 'Harsha Vardhan', 2, 3, 6], [12, 'Kavya Nambiar', 1, 11, 14], [13, 'Aditya Joshi', 1, 6, 7], [15, 'Fatima Sheikh', 4, 2, 0], [16, 'Tarun Bose', 2, 15, 11], [17, 'Ritika Jain', 1, 16, 18], ...more]) {
  const u = await one(`insert into users (name, phone, email, college, level, parent_id, status, password_hash, terms_at) values ($1,$2,$3,$8,$4,$5,'active',$6,$7) returning id`,
    [name, String(9000000000 + n), `demo${n}@demo.test`, level, senior ? ids[senior] : null, hash, n === 10 ? null : new Date(), ['Demo Engineering College', 'Sample Degree College', 'Example Institute of Technology', 'Model Women’s College'][n % 4]]);
  ids[n] = u.id;
  for (let left = sold; left > 0;) {
    const units = Math.min(left, 1 + (left * 7) % 10); left -= units;
    const id = await createSale(u, { id: randomUUID(), name: ['Lakshmi Prasad', 'Farhan Ali', 'Neha Gupta', 'Vikram Shetty'][left % 4], phone: '9848022338', email: 'buyer@demo.test', type: units > 5 ? 'donation' : 'pass', units, method: 'qr' });
    await rzp.pay((await one('select rzp_ref from sales where id=$1', [id])).rzp_ref);
  }
}
await query(`insert into users (name, phone, email, college, level, parent_id, status, password_hash) values ('Pooja Menon','9000000020','demo20@demo.test','Demo College',1,$1,'pending',$2)`, [ids[5], hash]);
// Spread the made-up registrations and sales over the last two weeks, so the reports have something to show.
await query(`update users set created_at = now() - interval '18 days' + (coalesce(volunteer_no, 70) * interval '97 minutes')`);
await query(`update users set activated_at = created_at + interval '3 hours', welcome_sent_at = created_at + interval '2 minutes', terms_at = case when terms_at is null then null else created_at + interval '5 hours' end, last_login_at = case when terms_at is null then null else now() - (volunteer_no * interval '43 minutes') end where status='active'`);
await query(`with s as (select id, row_number() over (order by payment_id) n from sales) update sales set created_at = t.at, paid_at = t.at + interval '74 seconds', expires_at = t.at + interval '20 minutes'
  from (select id, date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata' - ((1 + n % 13) * interval '1 day') + interval '9 hours' + ((n * 7919) % 43000) * interval '1 second' as at from s) t where t.id = sales.id`);
console.log(`\nDemo ready at http://localhost:3000\nVolunteers: phones 9000000001 (L8), 2 (L6), 3 (L4), 5 (L2), 7 (L1), 9000000010 (first login)\nAdmin: /admin/login, admin@demo.test\nPassword for all: demo-pass\nTo pay a demo sale, scan or open its fake Razorpay link and press Pay.`);
