// Expired sales, using its own database so it can run beside the main tests.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, test } from 'node:test';
import pg from 'pg';
import { fakeRazorpay } from '../scripts/fake-razorpay.js';

const main = new URL(process.env.TEST_DATABASE_URL || 'postgres://postgres@localhost:5433/rfc13_test');
const root = new pg.Client({ connectionString: main.href });
await root.connect();
await root.query('drop database if exists rfc13_expiry_test');
await root.query('create database rfc13_expiry_test');
await root.end();
main.pathname = '/rfc13_expiry_test';
Object.assign(process.env, { DATABASE_URL: main.href, RAZORPAY_API_BASE: 'http://localhost:4201/v1' });
const { migrate, one, pool, query } = await import('../src/db.js');
const { createSale, sweepSales } = await import('../src/sales.js');
const rzp = await fakeRazorpay({ port: 4201, appUrl: 'http://localhost:1', webhookSecret: 'x' });
await migrate();
after(async () => { rzp.close(); await pool.end(); });

test('an unpaid sale expires; one paid at the last moment still counts', async () => {
  const v = await one(`insert into users (name, phone, email, level, status) values ('V','9000000001','v@sc.test',8,'active') returning id`);
  const make = async () => { const id = await createSale(v, { id: randomUUID(), name: 'B', phone: '9848022338', email: 'b@b.test', type: 'pass', units: 2, method: 'qr' }); return one('select * from sales where id=$1', [id]); };
  const unpaid = await make(), late = await make(), open = await make();
  await rzp.pay(late.rzp_ref, { webhook: false });
  await query(`update sales set expires_at = now() - interval '2 minutes' where id = any($1)`, [[unpaid.id, late.id]]);
  await sweepSales();
  const status = async (s) => (await one('select status from sales where id=$1', [s.id])).status;
  assert.deepEqual([await status(unpaid), await status(late), await status(open)], ['expired', 'paid', 'pending']);
});
