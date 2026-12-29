create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  phone text not null unique,
  email text not null unique,
  college text not null default '',
  level int not null check (level in (1,2,4,6,8)),
  parent_id uuid references users(id),
  status text not null check (status in ('pending','active','inactive','rejected')),
  password_hash text,
  must_change_password boolean not null default false,
  welcome_sent_at timestamptz,
  volunteer_no int unique,
  terms_at timestamptz,
  is_scanner boolean not null default false,
  last_login_at timestamptz,
  created_at timestamptz not null default now(),
  check ((level = 8) = (parent_id is null))
);
alter table users add column if not exists self_registered boolean not null default false;
alter table users add column if not exists activated_at timestamptz;
alter table users add column if not exists deactivated_at timestamptz;
create index if not exists users_parent on users(parent_id);
-- One L8 and one L6.
create unique index if not exists users_single_top on users(level) where level in (6,8) and status = 'active';

-- Everyone gets a permanent number the first time their account becomes active,
-- however it was created. It never changes when they move or change level.
create sequence if not exists volunteer_number;
create or replace function give_volunteer_number() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and old.volunteer_no is not null then
    new.volunteer_no := old.volunteer_no;
  elsif new.status = 'active' then
    new.volunteer_no := nextval('volunteer_number');
  else
    new.volunteer_no := null;
  end if;
  -- Dates for the volunteer report. Only a registration starts as pending.
  if tg_op = 'INSERT' then new.self_registered := new.status = 'pending'; end if;
  if new.status = 'active' then
    new.activated_at := coalesce(new.activated_at, now());
    new.deactivated_at := null;
  elsif new.status = 'inactive' then
    new.deactivated_at := coalesce(new.deactivated_at, now());
  end if;
  return new;
end $$;
create or replace trigger users_volunteer_number before insert or update on users
  for each row execute function give_volunteer_number();

create table if not exists admins (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  password_hash text not null,
  created_at timestamptz not null default now()
);

create table if not exists sessions (
  token_hash text primary key,
  user_id uuid references users(id) on delete cascade,
  admin_id uuid references admins(id) on delete cascade,
  expires_at timestamptz not null,
  check ((user_id is null) <> (admin_id is null))
);

create table if not exists password_resets (
  token_hash text primary key,
  user_id uuid not null references users(id) on delete cascade,
  expires_at timestamptz not null
);

create table if not exists sales (
  id uuid primary key,
  volunteer_id uuid not null references users(id),
  buyer_name text not null,
  buyer_phone text not null,
  buyer_email text not null,
  type text not null check (type in ('pass','donation')),
  units int not null check (units > 0),
  amount_paise int not null,
  method text not null check (method in ('qr','link')),
  status text not null default 'creating'
    check (status in ('creating','pending','paid','expired','cancelled','failed','mismatch','refunded')),
  rzp_ref text unique,
  rzp_url text,
  expires_at timestamptz,
  payment_id text unique,
  doc_number text unique,
  pass_token text unique,
  paid_at timestamptz,
  refunded_at timestamptz,
  last_sent_at timestamptz,
  created_at timestamptz not null default now(),
  check (amount_paise = units * 10000),
  check (status not in ('paid','refunded') or (payment_id is not null and paid_at is not null and doc_number is not null))
);
create index if not exists sales_volunteer on sales(volunteer_id, created_at desc);
create index if not exists sales_status on sales(status);
create sequence if not exists pass_number;
create sequence if not exists receipt_number;

create table if not exists refunds (
  refund_id text primary key,
  payment_id text not null,
  amount_paise int not null,
  created_at timestamptz not null default now()
);
create index if not exists refunds_payment on refunds(payment_id);

-- Money that reached Razorpay but could not be counted: wrong amount or a second payment.
create table if not exists payment_issues (
  payment_id text primary key,
  sale_id uuid not null references sales(id),
  amount_paise int not null,
  reason text not null,
  created_at timestamptz not null default now()
);

create table if not exists webhook_events (
  event_id text primary key,
  event text not null,
  received_at timestamptz not null default now()
);

create table if not exists emails (
  id bigserial primary key,
  kind text not null,
  ref_id uuid not null,
  to_email text not null,
  priority int not null default 5,
  status text not null default 'queued' check (status in ('queued','sent','failed','skipped')),
  attempts int not null default 0,
  next_at timestamptz not null default now(),
  error text,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create index if not exists emails_queue on emails(priority, id) where status = 'queued';

create table if not exists settings (key text primary key, value text not null);
create table if not exists resources (
  key text primary key,
  label text not null,
  min_level int not null,
  url text not null default '',
  position int not null
);
insert into resources (key, label, min_level, position) values
  ('l1-kit','L1 Kit',1,1), ('l2-kit','L2 Kit',2,2), ('donor-kit','Donor Kit',1,3),
  ('main-deck','SC Main Deck',1,4), ('open-libraries','Open Libraries',1,5)
on conflict do nothing;
create table if not exists logos (key text primary key, png bytea not null, updated_at timestamptz not null default now());
create table if not exists imports (
  id uuid primary key default gen_random_uuid(),
  rows jsonb not null,
  created_at timestamptz not null default now()
);

-- Ready for the gate scanner release. Not used yet.
create table if not exists checkins (
  id bigserial primary key,
  sale_id uuid not null references sales(id),
  people int not null check (people > 0),
  scanned_by uuid not null references users(id),
  scanned_at timestamptz not null default now()
);
