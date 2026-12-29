import { one, rows } from './db.js';

export const seesAll = (viewer) => viewer.admin || viewer.level >= 6;

const TREE = `with recursive team as (
  select id from users where parent_id = $1
  union select u.id from users u join team t on u.parent_id = t.id)`;

// IDs of everyone below a person. Rejected and pending registrations are not team members.
export const downlineIds = async (id) =>
  (await rows(`${TREE} select u.id from users u join team using (id) where u.status in ('active','inactive')`, [id])).map((r) => r.id);

// IDs whose sales this viewer may see. null means everyone.
export const visibleIds = async (viewer) => seesAll(viewer) ? null : [viewer.id, ...(await downlineIds(viewer.id))];

export async function canSee(viewer, userId) {
  const ids = await visibleIds(viewer);
  return ids === null || ids.includes(userId);
}

export const totals = (ids) => one(
  `select coalesce(sum(units),0)::int units, coalesce(sum(amount_paise),0)::bigint amount, count(*)::int sales,
     coalesce(sum(units) filter (where type='pass'),0)::int passes, count(*) filter (where type='donation')::int donations,
     coalesce(sum(units) filter (where type='donation'),0)::int donation_units
   from sales where status='paid' and ($1::uuid[] is null or volunteer_id = any($1))`, [ids]);

// The people who report straight to someone.
export const directIds = async (id) =>
  (await rows(`select id from users where parent_id=$1 and status in ('active','inactive')`, [id])).map((r) => r.id);

// The seniors between a viewer and someone in their team, nearest to the viewer first.
export const pathDown = (viewerId, id) => rows(
  `with recursive up as (
     select u.id, u.name, u.parent_id, 0 step from users u where u.id = (select parent_id from users where id=$2)
     union all select u.id, u.name, u.parent_id, up.step + 1 from users u join up on u.id = up.parent_id where up.id <> $1)
   select id, name from up where id <> $1 order by step desc`, [viewerId, id]);

// People with their own counts, all_* counts that add everyone below them, and how many active
// people of each level are below them (waiting: L1s not approved yet).
export const teamList = (ids) => rows(
  `with recursive own as (
     select volunteer_id id, sum(units)::int units, sum(amount_paise)::bigint amount,
       coalesce(sum(units) filter (where type='pass'),0)::int passes, count(*) filter (where type='donation')::int donations
     from sales where status='paid' group by 1),
   tree as (
     select id root, id from users where id = any($1)
     union all select t.root, u.id from users u join tree t on u.parent_id = t.id),
   team as (select root id, sum(o.units)::int units, sum(o.passes)::int passes, sum(o.donations)::int donations from tree join own o using (id) group by root),
   heads as (
     select t.root id, count(*) filter (where u.level=6 and u.status='active')::int l6s, count(*) filter (where u.level=4 and u.status='active')::int l4s,
       count(*) filter (where u.level=2 and u.status='active')::int l2s, count(*) filter (where u.level=1 and u.status='active')::int l1s,
       count(*) filter (where u.status='pending')::int waiting
     from tree t join users u on u.id=t.id where t.id <> t.root group by t.root)
   select u.id, u.name, u.volunteer_no, u.level, u.college, u.phone, u.status, p.name senior, g.name grand_senior,
     coalesce(o.units,0) units, coalesce(o.amount,0) amount,
     coalesce(t.units,0) all_units, coalesce(t.passes,0) all_passes, coalesce(t.donations,0) all_donations,
     coalesce(h.l6s,0) l6s, coalesce(h.l4s,0) l4s, coalesce(h.l2s,0) l2s, coalesce(h.l1s,0) l1s, coalesce(h.waiting,0) waiting,
     rank() over (order by coalesce(o.units,0) desc)::int rank
   from users u left join users p on p.id=u.parent_id left join users g on g.id=p.parent_id left join own o on o.id=u.id left join team t on t.id=u.id left join heads h on h.id=u.id
   where u.id = any($1) and u.status in ('active','inactive') order by rank, u.name`, [ids]);
