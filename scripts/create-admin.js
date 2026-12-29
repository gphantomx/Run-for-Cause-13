// Creates an Admin login, or sets a new password for an existing one.
import { migrate, pool, query, one } from '../src/db.js';
import { hashPassword, normalizeEmail, tempPassword } from '../src/util.js';

const email = normalizeEmail(process.argv[2]);
if (!email) { console.error('Usage: npm run create-admin -- you@example.org'); process.exit(1); }
await migrate();
const password = tempPassword() + tempPassword();
const a = await one('insert into admins (email, password_hash) values ($1,$2) on conflict (email) do update set password_hash=excluded.password_hash returning id', [email, await hashPassword(password)]);
await query('delete from sessions where admin_id=$1', [a.id]);
console.log(`Admin login: ${email}\nPassword: ${password}\nLog in at /admin/login and change it.`);
await pool.end();
