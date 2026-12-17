-- TACLOBAN BEAUTIFIED LOYALTY CLUB
-- Run this entire file in Supabase SQL Editor for a secure, shared live website.
-- Customers can register themselves. Only user IDs added to public.admins can manage visits.

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null,
  email text not null,
  phone text not null default '',
  qr_token uuid not null default gen_random_uuid(),
  created_at timestamptz not null default now()
);

-- Safe migration for projects that already ran an earlier version of this schema.
alter table public.profiles add column if not exists qr_token uuid;
update public.profiles set qr_token = gen_random_uuid() where qr_token is null;
alter table public.profiles alter column qr_token set default gen_random_uuid();
alter table public.profiles alter column qr_token set not null;
create unique index if not exists profiles_qr_token_idx on public.profiles(qr_token);

create table if not exists public.admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default 'Clinic Admin',
  created_at timestamptz not null default now()
);

create table if not exists public.loyalty_cards (
  customer_id uuid primary key references public.profiles(id) on delete cascade,
  visits smallint not null default 0 check (visits between 0 and 6),
  cycle_number integer not null default 1 check (cycle_number >= 1),
  updated_at timestamptz not null default now()
);

create table if not exists public.visit_logs (
  id bigint generated always as identity primary key,
  customer_id uuid not null references public.profiles(id) on delete cascade,
  admin_id uuid references auth.users(id) on delete set null,
  action text not null check (action in ('add_visit', 'redeem_reward')),
  visit_number smallint not null check (visit_number between 1 and 6),
  notes text,
  created_at timestamptz not null default now()
);

create index if not exists visit_logs_customer_created_idx
  on public.visit_logs(customer_id, created_at desc);
create index if not exists profiles_name_idx on public.profiles using btree(full_name);

-- A new public account always receives a customer profile and an empty loyalty card.
-- The role is never accepted from browser metadata, so public registration cannot create admins.
create or replace function public.handle_new_loyalty_customer()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  member_birthday date;
  member_address text;
  new_card_customer_id uuid;
begin
  if nullif(trim(new.raw_user_meta_data ->> 'birthday'), '') is null then
    raise exception 'Birthday is required to create a loyalty membership account.';
  end if;
  member_birthday := (new.raw_user_meta_data ->> 'birthday')::date;
  if member_birthday > (now() at time zone 'Asia/Manila')::date then
    raise exception 'Birthday cannot be in the future.';
  end if;

  member_address := nullif(trim(new.raw_user_meta_data ->> 'address'), '');
  if member_address is null then
    raise exception 'Home address is required to create a loyalty membership account.';
  end if;

  insert into public.profiles (id, full_name, email, phone, birthday, address)
  values (
    new.id,
    coalesce(nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''), 'New Member'),
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data ->> 'phone', ''),
    member_birthday,
    member_address
  )
  on conflict (id) do update set
    full_name = excluded.full_name,
    email = excluded.email,
    phone = excluded.phone,
    birthday = excluded.birthday,
    address = excluded.address;

  -- Registration is the first visit and counts toward the Manila-day limit.
  insert into public.loyalty_cards (customer_id, visits, cycle_number)
  values (new.id, 1, 1)
  on conflict (customer_id) do nothing
  returning customer_id into new_card_customer_id;

  if new_card_customer_id is not null then
    insert into public.visit_logs (customer_id, admin_id, action, visit_number, notes)
    values (
      new.id,
      null,
      'add_visit',
      1,
      'Welcome bonus: first loyalty visit awarded automatically at registration.'
    );
  end if;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created_loyalty on auth.users;
create trigger on_auth_user_created_loyalty
after insert on auth.users
for each row execute procedure public.handle_new_loyalty_customer();

-- Only the auth.users trigger should invoke this SECURITY DEFINER function.
revoke all on function public.handle_new_loyalty_customer() from public, anon, authenticated;

-- SECURITY DEFINER keeps the admin check from being blocked by the admins table's RLS.
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
  select exists (
    select 1 from public.admins where user_id = auth.uid()
  );
$$;

-- Record exactly one visit. The row lock and database check prevent a seventh visit,
-- even if two admin requests happen at nearly the same time.
create or replace function public.admin_add_visit(p_customer_id uuid, p_notes text default null)
returns smallint
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  current_visits smallint;
  next_visits smallint;
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'Admin access required';
  end if;

  select visits into current_visits
  from public.loyalty_cards
  where customer_id = p_customer_id
  for update;

  if not found then
    raise exception 'Loyalty card not found';
  end if;

  if current_visits >= 6 then
    raise exception 'This loyalty card already has six visits. Redeem the reward first.';
  end if;

  if exists (
    select 1 from public.visit_logs
    where customer_id = p_customer_id
      and action = 'add_visit'
      and (created_at at time zone 'Asia/Manila')::date = (now() at time zone 'Asia/Manila')::date
  ) then
    raise exception 'A visit has already been recorded for this member today.';
  end if;

  next_visits := current_visits + 1;

  update public.loyalty_cards
  set visits = next_visits, updated_at = now()
  where customer_id = p_customer_id;

  insert into public.visit_logs (customer_id, admin_id, action, visit_number, notes)
  values (p_customer_id, auth.uid(), 'add_visit', next_visits, nullif(trim(coalesce(p_notes, '')), ''));

  return next_visits;
end;
$$;

-- Admin-only lookup: a scanned personal QR token resolves to the current member and card.
create or replace function public.admin_lookup_customer_by_qr(p_qr_token uuid)
returns table (
  customer_id uuid,
  full_name text,
  email text,
  phone text,
  visits smallint,
  cycle_number integer,
  visited_today boolean
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'Admin access required';
  end if;

  return query
  select
    p.id,
    p.full_name,
    p.email,
    p.phone,
    coalesce(c.visits, 0)::smallint,
    coalesce(c.cycle_number, 1)::integer,
    exists (
      select 1 from public.visit_logs vl
      where vl.customer_id = p.id
        and vl.action = 'add_visit'
        and (vl.created_at at time zone 'Asia/Manila')::date = (now() at time zone 'Asia/Manila')::date
    )
  from public.profiles p
  left join public.loyalty_cards c on c.customer_id = p.id
  where p.qr_token = p_qr_token;
end;
$$;

-- A scanned check-in re-verifies the QR token and applies the visit under a row lock.
-- It also blocks duplicate visits on the same Manila calendar day.
create or replace function public.admin_add_visit_by_qr(p_qr_token uuid)
returns smallint
language plpgsql
security definer
set search_path = public, pg_temp
set row_security = off
as $$
declare
  matched_customer_id uuid;
  current_visits smallint;
  next_visits smallint;
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'Admin access required';
  end if;

  select id into matched_customer_id
  from public.profiles
  where qr_token = p_qr_token;

  if not found then
    raise exception 'No loyalty member was found for this QR code.';
  end if;

  select visits into current_visits
  from public.loyalty_cards
  where customer_id = matched_customer_id
  for update;

  if not found then
    raise exception 'Loyalty card not found';
  end if;

  if current_visits >= 6 then
    raise exception 'This loyalty card already has six visits. Redeem the reward first.';
  end if;

  if exists (
    select 1 from public.visit_logs
    where customer_id = matched_customer_id
      and action = 'add_visit'
      and (created_at at time zone 'Asia/Manila')::date = (now() at time zone 'Asia/Manila')::date
  ) then
    raise exception 'A visit has already been recorded for this member today.';
  end if;

  next_visits := current_visits + 1;
  update public.loyalty_cards
  set visits = next_visits, updated_at = now()
  where customer_id = matched_customer_id;

  insert into public.visit_logs (customer_id, admin_id, action, visit_number, notes)
  values (matched_customer_id, auth.uid(), 'add_visit', next_visits, 'QR check-in');

  return next_visits;
end;
$$;

-- A completed card can be redeemed once. Redemption starts a fresh six-visit cycle.
create or replace function public.admin_redeem_reward(p_customer_id uuid)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  current_visits smallint;
  next_cycle integer;
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'Admin access required';
  end if;

  select visits, cycle_number into current_visits, next_cycle
  from public.loyalty_cards
  where customer_id = p_customer_id
  for update;

  if not found then
    raise exception 'Loyalty card not found';
  end if;

  if current_visits <> 6 then
    raise exception 'The reward can only be redeemed after six visits.';
  end if;

  update public.loyalty_cards
  set visits = 0, cycle_number = next_cycle + 1, updated_at = now()
  where customer_id = p_customer_id;

  insert into public.visit_logs (customer_id, admin_id, action, visit_number, notes)
  values (p_customer_id, auth.uid(), 'redeem_reward', 6, 'Reward redeemed; new card started');

  return next_cycle + 1;
end;
$$;

-- Enable row-level security on every table exposed to the app.
alter table public.profiles enable row level security;
alter table public.admins enable row level security;
alter table public.loyalty_cards enable row level security;
alter table public.visit_logs enable row level security;

-- Users can read their own profile; staff can read the member directory.
drop policy if exists "profiles_read_self_or_admin" on public.profiles;
create policy "profiles_read_self_or_admin"
on public.profiles for select to authenticated
using (id = auth.uid() or public.is_admin());

-- A member can read their card. Only admins can read all cards.
drop policy if exists "cards_read_self_or_admin" on public.loyalty_cards;
create policy "cards_read_self_or_admin"
on public.loyalty_cards for select to authenticated
using (customer_id = auth.uid() or public.is_admin());

-- Members can see their own activity; admins can see every member's activity.
drop policy if exists "logs_read_self_or_admin" on public.visit_logs;
create policy "logs_read_self_or_admin"
on public.visit_logs for select to authenticated
using (customer_id = auth.uid() or public.is_admin());

-- No direct browser access to the admin roster. The is_admin() function checks it safely.
-- There are intentionally no INSERT / UPDATE / DELETE policies on profiles, cards, or logs.
-- Changes to visits and redemptions must pass through the protected database functions.

revoke all on public.admins from anon, authenticated;
revoke all on public.profiles, public.loyalty_cards, public.visit_logs from anon, authenticated;
grant select on public.profiles, public.loyalty_cards, public.visit_logs to authenticated;
revoke all on function public.is_admin() from public, anon;
revoke all on function public.admin_add_visit(uuid, text) from public, anon;
revoke all on function public.admin_lookup_customer_by_qr(uuid) from public, anon;
revoke all on function public.admin_add_visit_by_qr(uuid) from public, anon;
revoke all on function public.admin_redeem_reward(uuid) from public, anon;
grant execute on function public.is_admin() to authenticated;
grant execute on function public.admin_add_visit(uuid, text) to authenticated;
grant execute on function public.admin_lookup_customer_by_qr(uuid) to authenticated;
grant execute on function public.admin_add_visit_by_qr(uuid) to authenticated;
grant execute on function public.admin_redeem_reward(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- PRODUCTION UPGRADE: birthdays, staff attribution, reports, and member notices
-- Safe to run after the base schema above. Existing members are retained.
-- -----------------------------------------------------------------------------

alter table public.profiles add column if not exists birthday date;
alter table public.visit_logs add column if not exists staff_name text;

create table if not exists public.member_notifications (
  id bigint generated always as identity primary key,
  customer_id uuid not null references public.profiles(id) on delete cascade,
  title text not null,
  message text not null,
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create index if not exists member_notifications_customer_created_idx
  on public.member_notifications(customer_id, created_at desc);

-- Recreate the auth trigger so new registrations also save an optional birthday.
create or replace function public.handle_new_loyalty_customer()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.profiles (id, full_name, email, phone, birthday)
  values (
    new.id,
    coalesce(nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''), 'New Member'),
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data ->> 'phone', ''),
    nullif(new.raw_user_meta_data ->> 'birthday', '')::date
  )
  on conflict (id) do update set
    full_name = excluded.full_name,
    email = excluded.email,
    phone = excluded.phone,
    birthday = excluded.birthday;

  insert into public.loyalty_cards (customer_id, visits, cycle_number)
  values (new.id, 0, 1)
  on conflict (customer_id) do nothing;

  return new;
end;
$$;

-- Visit by directory action. Keeps the one-per-Manila-day and six-stamp rules.
create or replace function public.admin_add_visit(p_customer_id uuid, p_notes text default null)
returns smallint
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  current_visits smallint;
  next_visits smallint;
  staff_label text;
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'Admin access required';
  end if;

  select display_name into staff_label from public.admins where user_id = auth.uid();
  select visits into current_visits from public.loyalty_cards where customer_id = p_customer_id for update;
  if not found then raise exception 'Loyalty card not found'; end if;
  if current_visits >= 6 then raise exception 'This loyalty card already has six visits. Redeem the reward first.'; end if;
  if exists (
    select 1 from public.visit_logs
    where customer_id = p_customer_id and action = 'add_visit'
      and (created_at at time zone 'Asia/Manila')::date = (now() at time zone 'Asia/Manila')::date
  ) then raise exception 'A visit has already been recorded for this member today.'; end if;

  next_visits := current_visits + 1;
  update public.loyalty_cards set visits = next_visits, updated_at = now() where customer_id = p_customer_id;
  insert into public.visit_logs (customer_id, admin_id, action, visit_number, notes, staff_name)
  values (p_customer_id, auth.uid(), 'add_visit', next_visits, nullif(trim(coalesce(p_notes, '')), ''), coalesce(staff_label, 'Clinic staff'));

  insert into public.member_notifications (customer_id, title, message)
  values (
    p_customer_id,
    case when next_visits = 6 then 'Your beauty reward is ready!' else 'Your visit has been recorded' end,
    case when next_visits = 6
      then 'You have completed all six visits. Please show your loyalty card to our team to redeem your reward.'
      else format('One loyalty stamp has been added. You now have %s of 6 visits on your card.', next_visits)
    end
  );
  return next_visits;
end;
$$;

-- QR check-in uses the same protected transaction and writes who processed it.
create or replace function public.admin_add_visit_by_qr(p_qr_token uuid)
returns smallint
language plpgsql
security definer
set search_path = public, pg_temp
set row_security = off
as $$
declare
  matched_customer_id uuid;
  current_visits smallint;
  next_visits smallint;
  staff_label text;
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'Admin access required'; end if;
  select display_name into staff_label from public.admins where user_id = auth.uid();
  select id into matched_customer_id from public.profiles where qr_token = p_qr_token;
  if not found then raise exception 'No loyalty member was found for this QR code.'; end if;
  select visits into current_visits from public.loyalty_cards where customer_id = matched_customer_id for update;
  if not found then raise exception 'Loyalty card not found'; end if;
  if current_visits >= 6 then raise exception 'This loyalty card already has six visits. Redeem the reward first.'; end if;
  if exists (
    select 1 from public.visit_logs
    where customer_id = matched_customer_id and action = 'add_visit'
      and (created_at at time zone 'Asia/Manila')::date = (now() at time zone 'Asia/Manila')::date
  ) then raise exception 'A visit has already been recorded for this member today.'; end if;

  next_visits := current_visits + 1;
  update public.loyalty_cards set visits = next_visits, updated_at = now() where customer_id = matched_customer_id;
  insert into public.visit_logs (customer_id, admin_id, action, visit_number, notes, staff_name)
  values (matched_customer_id, auth.uid(), 'add_visit', next_visits, 'QR check-in', coalesce(staff_label, 'Clinic staff'));
  insert into public.member_notifications (customer_id, title, message)
  values (
    matched_customer_id,
    case when next_visits = 6 then 'Your beauty reward is ready!' else 'Your visit has been recorded' end,
    case when next_visits = 6
      then 'You have completed all six visits. Please show your loyalty card to our team to redeem your reward.'
      else format('One loyalty stamp has been added. You now have %s of 6 visits on your card.', next_visits)
    end
  );
  return next_visits;
end;
$$;

create or replace function public.admin_redeem_reward(p_customer_id uuid)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  current_visits smallint;
  next_cycle integer;
  staff_label text;
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'Admin access required'; end if;
  select display_name into staff_label from public.admins where user_id = auth.uid();
  select visits, cycle_number into current_visits, next_cycle
  from public.loyalty_cards where customer_id = p_customer_id for update;
  if not found then raise exception 'Loyalty card not found'; end if;
  if current_visits <> 6 then raise exception 'The reward can only be redeemed after six visits.'; end if;

  update public.loyalty_cards set visits = 0, cycle_number = next_cycle + 1, updated_at = now()
  where customer_id = p_customer_id;
  insert into public.visit_logs (customer_id, admin_id, action, visit_number, notes, staff_name)
  values (p_customer_id, auth.uid(), 'redeem_reward', 6, 'Reward redeemed; new card started', coalesce(staff_label, 'Clinic staff'));
  insert into public.member_notifications (customer_id, title, message)
  values (p_customer_id, 'Your reward has been redeemed', 'Thank you for collecting six visits. Your new six-visit loyalty card has started.');
  return next_cycle + 1;
end;
$$;

-- Admin directory excludes team accounts so staff never appear as customers.
create or replace function public.admin_list_members()
returns table (
  id uuid,
  full_name text,
  email text,
  phone text,
  birthday date,
  qr_token uuid,
  created_at timestamptz,
  visits smallint,
  cycle_number integer,
  updated_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'Admin access required'; end if;
  return query
  select p.id, p.full_name, p.email, p.phone, p.birthday, p.qr_token, p.created_at,
         coalesce(c.visits, 0)::smallint, coalesce(c.cycle_number, 1)::integer, c.updated_at
  from public.profiles p
  left join public.loyalty_cards c on c.customer_id = p.id
  where not exists (select 1 from public.admins a where a.user_id = p.id)
  order by p.created_at desc;
end;
$$;

-- Reporting source for the staff dashboard. Counts are based on immutable visit logs.
create or replace function public.admin_dashboard_report()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
declare
  report jsonb;
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'Admin access required'; end if;

  select jsonb_build_object(
    'staff_name', (select display_name from public.admins where user_id = auth.uid()),
    'today_checkins', (
      select count(*)::integer from public.visit_logs vl
      where vl.action = 'add_visit'
        and (vl.created_at at time zone 'Asia/Manila')::date = (now() at time zone 'Asia/Manila')::date
        and not exists (select 1 from public.admins a where a.user_id = vl.customer_id)
    ),
    'total_redemptions', (select count(*)::integer from public.visit_logs vl
      where vl.action = 'redeem_reward'
        and not exists (select 1 from public.admins a where a.user_id = vl.customer_id)),
    'monthly_visits', coalesce((
      select jsonb_agg(jsonb_build_object('month', to_char(m.month_start, 'Mon YY'), 'visits', coalesce(v.visit_count, 0)) order by m.month_start)
      from generate_series(
        date_trunc('month', timezone('Asia/Manila', now())) - interval '5 months',
        date_trunc('month', timezone('Asia/Manila', now())),
        interval '1 month'
      ) as m(month_start)
      left join lateral (
        select count(*)::integer as visit_count from public.visit_logs vl
        where vl.action = 'add_visit'
          and date_trunc('month', timezone('Asia/Manila', vl.created_at)) = m.month_start
          and not exists (select 1 from public.admins a where a.user_id = vl.customer_id)
      ) v on true
    ), '[]'::jsonb),
    'birthdays', coalesce((
      select jsonb_agg(jsonb_build_object('full_name', p.full_name, 'birthday', p.birthday, 'phone', p.phone) order by extract(day from p.birthday), p.full_name)
      from public.profiles p
      where p.birthday is not null
        and extract(month from p.birthday) = extract(month from timezone('Asia/Manila', now()))
        and not exists (select 1 from public.admins a where a.user_id = p.id)
    ), '[]'::jsonb),
    'leaderboard', coalesce((
      select jsonb_agg(jsonb_build_object('full_name', ranked.full_name, 'total_visits', ranked.total_visits, 'total_redemptions', ranked.total_redemptions) order by ranked.total_visits desc, ranked.full_name)
      from (
        select p.full_name,
          count(*) filter (where vl.action = 'add_visit')::integer as total_visits,
          count(*) filter (where vl.action = 'redeem_reward')::integer as total_redemptions
        from public.profiles p
        join public.visit_logs vl on vl.customer_id = p.id
        where not exists (select 1 from public.admins a where a.user_id = p.id)
        group by p.id, p.full_name
        order by total_visits desc, p.full_name
        limit 5
      ) ranked
    ), '[]'::jsonb),
    'recent_activity', coalesce((
      select jsonb_agg(jsonb_build_object(
        'action', latest.action,
        'visit_number', latest.visit_number,
        'notes', latest.notes,
        'created_at', latest.created_at,
        'customer_name', latest.customer_name,
        'staff_name', latest.staff_name
      ) order by latest.created_at desc)
      from (
        select vl.action, vl.visit_number, vl.notes, vl.created_at,
               p.full_name as customer_name,
               coalesce(vl.staff_name, a.display_name, 'Former staff / unavailable') as staff_name
        from public.visit_logs vl
        join public.profiles p on p.id = vl.customer_id
        left join public.admins a on a.user_id = vl.admin_id
        where not exists (select 1 from public.admins team where team.user_id = p.id)
        order by vl.created_at desc
        limit 12
      ) latest
    ), '[]'::jsonb)
  ) into report;

  return report;
end;
$$;

-- Admin history includes the staff name saved at the time of each action.
create or replace function public.admin_get_member_history(p_customer_id uuid)
returns table (
  id bigint,
  action text,
  visit_number smallint,
  notes text,
  created_at timestamptz,
  staff_name text
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'Admin access required'; end if;
  return query
  select vl.id, vl.action, vl.visit_number, vl.notes, vl.created_at,
         coalesce(vl.staff_name, a.display_name, 'Former staff / unavailable')
  from public.visit_logs vl
  left join public.admins a on a.user_id = vl.admin_id
  where vl.customer_id = p_customer_id
  order by vl.created_at desc
  limit 50;
end;
$$;

-- Customers can mark their own in-app visit notices as read; no direct table updates are allowed.
create or replace function public.customer_mark_notifications_read()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  changed integer;
begin
  if auth.uid() is null then raise exception 'Sign-in required'; end if;
  update public.member_notifications set read_at = now()
  where customer_id = auth.uid() and read_at is null;
  get diagnostics changed = row_count;
  return changed;
end;
$$;

alter table public.member_notifications enable row level security;
drop policy if exists "notifications_read_own" on public.member_notifications;
create policy "notifications_read_own" on public.member_notifications
for select to authenticated using (customer_id = auth.uid());
revoke all on public.member_notifications from anon, authenticated;
grant select on public.member_notifications to authenticated;

revoke all on function public.admin_list_members() from public, anon;
revoke all on function public.admin_dashboard_report() from public, anon;
revoke all on function public.admin_get_member_history(uuid) from public, anon;
revoke all on function public.customer_mark_notifications_read() from public, anon;
grant execute on function public.admin_list_members() to authenticated;
grant execute on function public.admin_dashboard_report() to authenticated;
grant execute on function public.admin_get_member_history(uuid) to authenticated;
grant execute on function public.customer_mark_notifications_read() to authenticated;

-- The new production routines are executable only by signed-in accounts;
-- each admin routine independently verifies membership in public.admins.
revoke all on function public.admin_add_visit(uuid, text) from public, anon;
revoke all on function public.admin_add_visit_by_qr(uuid) from public, anon;
revoke all on function public.admin_redeem_reward(uuid) from public, anon;
grant execute on function public.admin_add_visit(uuid, text) to authenticated;
grant execute on function public.admin_add_visit_by_qr(uuid) to authenticated;
grant execute on function public.admin_redeem_reward(uuid) to authenticated;

-- Team accounts are not loyalty customers. Guard all admin write/QR routes against staff IDs.
create or replace function public.admin_lookup_customer_by_qr(p_qr_token uuid)
returns table (
  customer_id uuid,
  full_name text,
  email text,
  phone text,
  visits smallint,
  cycle_number integer,
  visited_today boolean
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'Admin access required'; end if;
  return query
  select p.id, p.full_name, p.email, p.phone,
         coalesce(c.visits, 0)::smallint, coalesce(c.cycle_number, 1)::integer,
         exists (
           select 1 from public.visit_logs vl
           where vl.customer_id = p.id and vl.action = 'add_visit'
             and (vl.created_at at time zone 'Asia/Manila')::date = (now() at time zone 'Asia/Manila')::date
         )
  from public.profiles p
  left join public.loyalty_cards c on c.customer_id = p.id
  where p.qr_token = p_qr_token
    and not exists (select 1 from public.admins a where a.user_id = p.id);
end;
$$;

-- Reinforce that staff IDs cannot receive customer stamps through direct RPC calls either.
create or replace function public.admin_add_visit(p_customer_id uuid, p_notes text default null)
returns smallint
language plpgsql
security definer
set search_path = public, pg_temp
set row_security = off
as $$
declare current_visits smallint; next_visits smallint; staff_label text;
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'Admin access required'; end if;
  if exists (select 1 from public.admins where user_id = p_customer_id) then raise exception 'Staff accounts are not customer loyalty members.'; end if;
  select display_name into staff_label from public.admins where user_id = auth.uid();
  select visits into current_visits from public.loyalty_cards where customer_id = p_customer_id for update;
  if not found then raise exception 'Loyalty card not found'; end if;
  if current_visits >= 6 then raise exception 'This loyalty card already has six visits. Redeem the reward first.'; end if;
  if exists (
    select 1 from public.visit_logs where customer_id = p_customer_id and action = 'add_visit'
      and (created_at at time zone 'Asia/Manila')::date = (now() at time zone 'Asia/Manila')::date
  ) then raise exception 'A visit has already been recorded for this member today.'; end if;
  next_visits := current_visits + 1;
  update public.loyalty_cards set visits = next_visits, updated_at = now() where customer_id = p_customer_id;
  insert into public.visit_logs (customer_id, admin_id, action, visit_number, notes, staff_name)
  values (p_customer_id, auth.uid(), 'add_visit', next_visits, nullif(trim(coalesce(p_notes, '')), ''), coalesce(staff_label, 'Clinic staff'));
  insert into public.member_notifications (customer_id, title, message)
  values (p_customer_id,
    case when next_visits = 6 then 'Your beauty reward is ready!' else 'Your visit has been recorded' end,
    case when next_visits = 6 then 'You have completed all six visits. Please show your loyalty card to our team to redeem your reward.'
      else format('One loyalty stamp has been added. You now have %s of 6 visits on your card.', next_visits) end);
  return next_visits;
end;
$$;

create or replace function public.admin_add_visit_by_qr(p_qr_token uuid)
returns smallint
language plpgsql
security definer
set search_path = public, pg_temp
set row_security = off
as $$
declare matched_customer_id uuid; current_visits smallint; next_visits smallint; staff_label text;
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'Admin access required'; end if;
  select display_name into staff_label from public.admins where user_id = auth.uid();
  select p.id into matched_customer_id
  from public.profiles p
  where p.qr_token = p_qr_token
    and not exists (select 1 from public.admins a where a.user_id = p.id);
  if not found then raise exception 'No customer loyalty member was found for this QR code.'; end if;
  select visits into current_visits from public.loyalty_cards where customer_id = matched_customer_id for update;
  if not found then raise exception 'Loyalty card not found'; end if;
  if current_visits >= 6 then raise exception 'This loyalty card already has six visits. Redeem the reward first.'; end if;
  if exists (
    select 1 from public.visit_logs where customer_id = matched_customer_id and action = 'add_visit'
      and (created_at at time zone 'Asia/Manila')::date = (now() at time zone 'Asia/Manila')::date
  ) then raise exception 'A visit has already been recorded for this member today.'; end if;
  next_visits := current_visits + 1;
  update public.loyalty_cards set visits = next_visits, updated_at = now() where customer_id = matched_customer_id;
  insert into public.visit_logs (customer_id, admin_id, action, visit_number, notes, staff_name)
  values (matched_customer_id, auth.uid(), 'add_visit', next_visits, 'QR check-in', coalesce(staff_label, 'Clinic staff'));
  insert into public.member_notifications (customer_id, title, message)
  values (matched_customer_id,
    case when next_visits = 6 then 'Your beauty reward is ready!' else 'Your visit has been recorded' end,
    case when next_visits = 6 then 'You have completed all six visits. Please show your loyalty card to our team to redeem your reward.'
      else format('One loyalty stamp has been added. You now have %s of 6 visits on your card.', next_visits) end);
  return next_visits;
end;
$$;

create or replace function public.admin_redeem_reward(p_customer_id uuid)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
set row_security = off
as $$
declare current_visits smallint; next_cycle integer; staff_label text;
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'Admin access required'; end if;
  if exists (select 1 from public.admins where user_id = p_customer_id) then raise exception 'Staff accounts are not customer loyalty members.'; end if;
  select display_name into staff_label from public.admins where user_id = auth.uid();
  select visits, cycle_number into current_visits, next_cycle
  from public.loyalty_cards where customer_id = p_customer_id for update;
  if not found then raise exception 'Loyalty card not found'; end if;
  if current_visits <> 6 then raise exception 'The reward can only be redeemed after six visits.'; end if;
  update public.loyalty_cards set visits = 0, cycle_number = next_cycle + 1, updated_at = now() where customer_id = p_customer_id;
  insert into public.visit_logs (customer_id, admin_id, action, visit_number, notes, staff_name)
  values (p_customer_id, auth.uid(), 'redeem_reward', 6, 'Reward redeemed; new card started', coalesce(staff_label, 'Clinic staff'));
  insert into public.member_notifications (customer_id, title, message)
  values (p_customer_id, 'Your reward has been redeemed', 'Thank you for collecting six visits. Your new six-visit loyalty card has started.');
  return next_cycle + 1;
end;
$$;

revoke all on function public.admin_lookup_customer_by_qr(uuid) from public, anon;
grant execute on function public.admin_lookup_customer_by_qr(uuid) to authenticated;

-- FINAL SECURITY HARDENING
-- Keep the signup helper callable by the auth.users trigger, not directly through the Data API.
revoke execute on function public.handle_new_loyalty_customer()
  from public, anon, authenticated;

-- Preserve the self-or-admin visibility rules while applying auth checks once per statement.
drop policy if exists cards_read_self_or_admin on public.loyalty_cards;
create policy cards_read_self_or_admin
  on public.loyalty_cards for select to authenticated
  using (customer_id = (select auth.uid()) or (select public.is_admin()));

drop policy if exists profiles_read_self_or_admin on public.profiles;
create policy profiles_read_self_or_admin
  on public.profiles for select to authenticated
  using (id = (select auth.uid()) or (select public.is_admin()));

drop policy if exists logs_read_self_or_admin on public.visit_logs;
create policy logs_read_self_or_admin
  on public.visit_logs for select to authenticated
  using (customer_id = (select auth.uid()) or (select public.is_admin()));

drop policy if exists notifications_read_own on public.member_notifications;
create policy notifications_read_own
  on public.member_notifications for select to authenticated
  using (customer_id = (select auth.uid()));

revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;

-- Index staff attribution for efficient activity and history lookups.
create index if not exists visit_logs_admin_id_idx on public.visit_logs(admin_id);


-- ADMIN MEMBERSHIP ACTIVITY FEED: includes member names and contact numbers.
create index if not exists visit_logs_created_at_id_idx
  on public.visit_logs (created_at desc, id desc);

create or replace function public.admin_list_membership_activity(
  p_limit integer default 100,
  p_offset integer default 0
)
returns table (
  id bigint,
  customer_id uuid,
  customer_name text,
  customer_phone text,
  customer_email text,
  action text,
  visit_number smallint,
  notes text,
  created_at timestamptz,
  staff_name text
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'Admin access required';
  end if;

  return query
  select vl.id, vl.customer_id, p.full_name, nullif(trim(p.phone), ''), p.email,
         vl.action, vl.visit_number, vl.notes, vl.created_at,
         coalesce(nullif(trim(vl.staff_name), ''), a.display_name, 'Former staff / unavailable')
  from public.visit_logs vl
  join public.profiles p on p.id = vl.customer_id
  left join public.admins customer_admin on customer_admin.user_id = p.id
  left join public.admins a on a.user_id = vl.admin_id
  where customer_admin.user_id is null
  order by vl.created_at desc, vl.id desc
  limit least(greatest(coalesce(p_limit, 100), 1), 250)
  offset greatest(coalesce(p_offset, 0), 0);
end;
$$;

revoke all on function public.admin_list_membership_activity(integer, integer)
  from public, anon;
grant execute on function public.admin_list_membership_activity(integer, integer)
  to authenticated;

-- Require a real birthday for every new customer signup. Existing profiles with
-- missing birthdays remain intact and visible for follow-up by the clinic team.
create or replace function public.handle_new_loyalty_customer()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  member_birthday date;
begin
  if nullif(trim(new.raw_user_meta_data ->> 'birthday'), '') is null then
    raise exception 'Birthday is required to create a loyalty membership account.';
  end if;
  member_birthday := (new.raw_user_meta_data ->> 'birthday')::date;
  if member_birthday > (now() at time zone 'Asia/Manila')::date then
    raise exception 'Birthday cannot be in the future.';
  end if;

  insert into public.profiles (id, full_name, email, phone, birthday)
  values (
    new.id,
    coalesce(nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''), 'New Member'),
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data ->> 'phone', ''),
    member_birthday
  )
  on conflict (id) do update set
    full_name = excluded.full_name,
    email = excluded.email,
    phone = excluded.phone,
    birthday = excluded.birthday;

  insert into public.loyalty_cards (customer_id, visits, cycle_number)
  values (new.id, 0, 1)
  on conflict (customer_id) do nothing;
  return new;
end;
$$;

revoke execute on function public.handle_new_loyalty_customer()
  from public, anon, authenticated;


-- Member address capture and admin-only directory access.
alter table public.profiles
  add column if not exists address text not null default '';

create or replace function public.handle_new_loyalty_customer()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  member_birthday date;
  member_address text;
begin
  if nullif(trim(new.raw_user_meta_data ->> 'birthday'), '') is null then
    raise exception 'Birthday is required to create a loyalty membership account.';
  end if;
  member_birthday := (new.raw_user_meta_data ->> 'birthday')::date;
  if member_birthday > (now() at time zone 'Asia/Manila')::date then
    raise exception 'Birthday cannot be in the future.';
  end if;

  member_address := nullif(trim(new.raw_user_meta_data ->> 'address'), '');
  if member_address is null then
    raise exception 'Home address is required to create a loyalty membership account.';
  end if;

  insert into public.profiles (id, full_name, email, phone, birthday, address)
  values (
    new.id,
    coalesce(nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''), 'New Member'),
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data ->> 'phone', ''),
    member_birthday,
    member_address
  )
  on conflict (id) do update set
    full_name = excluded.full_name,
    email = excluded.email,
    phone = excluded.phone,
    birthday = excluded.birthday,
    address = excluded.address;

  insert into public.loyalty_cards (customer_id, visits, cycle_number)
  values (new.id, 0, 1)
  on conflict (customer_id) do nothing;
  return new;
end;
$$;

revoke execute on function public.handle_new_loyalty_customer()
  from public, anon, authenticated;

create or replace function public.admin_list_members_v2()
returns table (
  id uuid,
  full_name text,
  email text,
  phone text,
  birthday date,
  address text,
  qr_token uuid,
  created_at timestamptz,
  visits smallint,
  cycle_number integer,
  updated_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'Admin access required';
  end if;
  return query
  select p.id, p.full_name, p.email, p.phone, p.birthday, p.address,
         p.qr_token, p.created_at, coalesce(c.visits, 0)::smallint,
         coalesce(c.cycle_number, 1)::integer, c.updated_at
  from public.profiles p
  left join public.loyalty_cards c on c.customer_id = p.id
  where not exists (select 1 from public.admins a where a.user_id = p.id)
  order by p.created_at desc;
end;
$$;

revoke all on function public.admin_list_members_v2() from public, anon;
grant execute on function public.admin_list_members_v2() to authenticated;

-- MISSED VISIT CORRECTIONS: preserve actual visit date separately from entry timestamp.
alter table public.visit_logs add column if not exists visit_date date;
update public.visit_logs set visit_date=(created_at at time zone 'Asia/Manila')::date where visit_date is null;
alter table public.visit_logs alter column visit_date set default ((now() at time zone 'Asia/Manila')::date);
alter table public.visit_logs alter column visit_date set not null;
create index if not exists visit_logs_customer_visit_date_idx on public.visit_logs(customer_id,visit_date desc);
create unique index if not exists visit_logs_one_visit_per_member_day_idx on public.visit_logs(customer_id,visit_date) where action='add_visit';

create or replace function public.admin_add_visit(p_customer_id uuid,p_notes text default null)
returns smallint language plpgsql security definer set search_path=public,pg_temp set row_security=off as $$
declare current_visits smallint; next_visits smallint; staff_label text; today_manila date := (now() at time zone 'Asia/Manila')::date;
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'Admin access required'; end if;
  if exists(select 1 from public.admins where user_id=p_customer_id) then raise exception 'Staff accounts are not customer loyalty members.'; end if;
  select display_name into staff_label from public.admins where user_id=auth.uid();
  select visits into current_visits from public.loyalty_cards where customer_id=p_customer_id for update;
  if not found then raise exception 'Loyalty card not found'; end if;
  if current_visits>=6 then raise exception 'This loyalty card already has six visits. Redeem the reward first.'; end if;
  if exists(select 1 from public.visit_logs where customer_id=p_customer_id and action='add_visit' and visit_date=today_manila) then raise exception 'A visit has already been recorded for this member today.'; end if;
  next_visits:=current_visits+1;
  update public.loyalty_cards set visits=next_visits,updated_at=now() where customer_id=p_customer_id;
  insert into public.visit_logs(customer_id,admin_id,action,visit_number,notes,staff_name,visit_date)
  values(p_customer_id,auth.uid(),'add_visit',next_visits,nullif(trim(coalesce(p_notes,'')),''),coalesce(staff_label,'Clinic staff'),today_manila);
  insert into public.member_notifications(customer_id,title,message)
  values(p_customer_id,case when next_visits=6 then 'Your beauty reward is ready!' else 'Your visit has been recorded' end,
    case when next_visits=6 then 'You have completed all six visits. Please show your loyalty card to our team to redeem your reward.'
      else format('One loyalty stamp has been added. You now have %s of 6 visits on your card.',next_visits) end);
  return next_visits;
end $$;

create or replace function public.admin_add_visit_by_qr(p_qr_token uuid)
returns smallint language plpgsql security definer set search_path=public,pg_temp set row_security=off as $$
declare matched_customer_id uuid; current_visits smallint; next_visits smallint; staff_label text; today_manila date := (now() at time zone 'Asia/Manila')::date;
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'Admin access required'; end if;
  select display_name into staff_label from public.admins where user_id=auth.uid();
  select p.id into matched_customer_id from public.profiles p where p.qr_token=p_qr_token and not exists(select 1 from public.admins a where a.user_id=p.id);
  if not found then raise exception 'No customer loyalty member was found for this QR code.'; end if;
  select visits into current_visits from public.loyalty_cards where customer_id=matched_customer_id for update;
  if not found then raise exception 'Loyalty card not found'; end if;
  if current_visits>=6 then raise exception 'This loyalty card already has six visits. Redeem the reward first.'; end if;
  if exists(select 1 from public.visit_logs where customer_id=matched_customer_id and action='add_visit' and visit_date=today_manila) then raise exception 'A visit has already been recorded for this member today.'; end if;
  next_visits:=current_visits+1;
  update public.loyalty_cards set visits=next_visits,updated_at=now() where customer_id=matched_customer_id;
  insert into public.visit_logs(customer_id,admin_id,action,visit_number,notes,staff_name,visit_date)
  values(matched_customer_id,auth.uid(),'add_visit',next_visits,'QR check-in',coalesce(staff_label,'Clinic staff'),today_manila);
  insert into public.member_notifications(customer_id,title,message)
  values(matched_customer_id,case when next_visits=6 then 'Your beauty reward is ready!' else 'Your visit has been recorded' end,
    case when next_visits=6 then 'You have completed all six visits. Please show your loyalty card to our team to redeem your reward.'
      else format('One loyalty stamp has been added. You now have %s of 6 visits on your card.',next_visits) end);
  return next_visits;
end $$;

create or replace function public.admin_redeem_reward(p_customer_id uuid)
returns integer language plpgsql security definer set search_path=public,pg_temp set row_security=off as $$
declare current_visits smallint; next_cycle integer; staff_label text; today_manila date := (now() at time zone 'Asia/Manila')::date;
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'Admin access required'; end if;
  if exists(select 1 from public.admins where user_id=p_customer_id) then raise exception 'Staff accounts are not customer loyalty members.'; end if;
  select display_name into staff_label from public.admins where user_id=auth.uid();
  select visits,cycle_number into current_visits,next_cycle from public.loyalty_cards where customer_id=p_customer_id for update;
  if not found then raise exception 'Loyalty card not found'; end if;
  if current_visits<>6 then raise exception 'The reward can only be redeemed after six visits.'; end if;
  update public.loyalty_cards set visits=0,cycle_number=next_cycle+1,updated_at=now() where customer_id=p_customer_id;
  insert into public.visit_logs(customer_id,admin_id,action,visit_number,notes,staff_name,visit_date)
  values(p_customer_id,auth.uid(),'redeem_reward',6,'Reward redeemed; new card started',coalesce(staff_label,'Clinic staff'),today_manila);
  insert into public.member_notifications(customer_id,title,message)
  values(p_customer_id,'Your reward has been redeemed','Thank you for collecting six visits. Your new six-visit loyalty card has started.');
  return next_cycle+1;
end $$;

create or replace function public.admin_add_missed_visit(p_customer_id uuid,p_visit_date date,p_reason text)
returns smallint language plpgsql security definer set search_path=public,pg_temp set row_security=off as $$
declare current_visits smallint; next_visits smallint; staff_label text; member_created_date date; last_redemption_date date;
  today_manila date := (now() at time zone 'Asia/Manila')::date; clean_reason text := trim(coalesce(p_reason,''));
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'Admin access required'; end if;
  if exists(select 1 from public.admins where user_id=p_customer_id) then raise exception 'Staff accounts are not customer loyalty members.'; end if;
  if p_visit_date is null then raise exception 'Please choose the actual date the member visited.'; end if;
  if p_visit_date>today_manila then raise exception 'A missed visit date cannot be in the future.'; end if;
  if length(clean_reason)<5 then raise exception 'Please enter a short reason for adding this missed visit.'; end if;
  if length(clean_reason)>250 then raise exception 'Please keep the reason within 250 characters.'; end if;
  select (p.created_at at time zone 'Asia/Manila')::date into member_created_date from public.profiles p where p.id=p_customer_id;
  if not found then raise exception 'Member account not found'; end if;
  if p_visit_date<member_created_date then raise exception 'The visit date cannot be earlier than the member registration date.'; end if;
  select max(vl.visit_date) into last_redemption_date from public.visit_logs vl where vl.customer_id=p_customer_id and vl.action='redeem_reward';
  if last_redemption_date is not null and p_visit_date<=last_redemption_date then raise exception 'That date belongs to a card cycle that has already been redeemed. Choose a date after the last redemption.'; end if;
  select visits into current_visits from public.loyalty_cards where customer_id=p_customer_id for update;
  if not found then raise exception 'Loyalty card not found'; end if;
  if current_visits>=6 then raise exception 'This card already has six visits. Redeem the reward before adding another visit.'; end if;
  if exists(select 1 from public.visit_logs where customer_id=p_customer_id and action='add_visit' and visit_date=p_visit_date) then raise exception 'A visit is already recorded for this member on that date.'; end if;
  select display_name into staff_label from public.admins where user_id=auth.uid();
  next_visits:=current_visits+1;
  update public.loyalty_cards set visits=next_visits,updated_at=now() where customer_id=p_customer_id;
  insert into public.visit_logs(customer_id,admin_id,action,visit_number,notes,staff_name,visit_date)
  values(p_customer_id,auth.uid(),'add_visit',next_visits,'MISSED VISIT CORRECTION: '||clean_reason,coalesce(staff_label,'Clinic staff'),p_visit_date);
  insert into public.member_notifications(customer_id,title,message)
  values(p_customer_id,case when next_visits=6 then 'Your beauty reward is ready!' else 'A missed visit has been added' end,
    case when next_visits=6 then format('The clinic recorded your visit for %s. Your six-visit reward is now ready.',to_char(p_visit_date,'Mon DD, YYYY'))
      else format('The clinic recorded your missed visit for %s. You now have %s of 6 visits on your card.',to_char(p_visit_date,'Mon DD, YYYY'),next_visits) end);
  return next_visits;
end $$;
revoke all on function public.admin_add_missed_visit(uuid,date,text) from public,anon;
grant execute on function public.admin_add_missed_visit(uuid,date,text) to authenticated;
revoke all on function public.admin_add_visit(uuid,text) from public,anon;
revoke all on function public.admin_add_visit_by_qr(uuid) from public,anon;
revoke all on function public.admin_redeem_reward(uuid) from public,anon;
grant execute on function public.admin_add_visit(uuid,text) to authenticated;
grant execute on function public.admin_add_visit_by_qr(uuid) to authenticated;
grant execute on function public.admin_redeem_reward(uuid) to authenticated;

drop function if exists public.admin_get_member_history(uuid);
create function public.admin_get_member_history(p_customer_id uuid)
returns table(id bigint,action text,visit_number smallint,notes text,created_at timestamptz,staff_name text,visit_date date)
language plpgsql stable security definer set search_path=public,pg_temp set row_security=off as $$
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'Admin access required'; end if;
  return query
  select vl.id,vl.action,vl.visit_number,vl.notes,vl.created_at,coalesce(vl.staff_name,a.display_name,'Former staff / unavailable'),vl.visit_date
  from public.visit_logs vl left join public.admins a on a.user_id=vl.admin_id
  where vl.customer_id=p_customer_id order by vl.created_at desc limit 50;
end $$;
revoke all on function public.admin_get_member_history(uuid) from public,anon;
grant execute on function public.admin_get_member_history(uuid) to authenticated;

drop function if exists public.admin_list_membership_activity(integer,integer);
create function public.admin_list_membership_activity(p_limit integer default 100,p_offset integer default 0)
returns table(id bigint,customer_id uuid,customer_name text,customer_phone text,customer_email text,action text,visit_number smallint,notes text,created_at timestamptz,staff_name text,visit_date date)
language plpgsql stable security definer set search_path=public,pg_temp set row_security=off as $$
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'Admin access required'; end if;
  return query
  select vl.id,vl.customer_id,p.full_name,nullif(trim(p.phone),''),p.email,vl.action,vl.visit_number,vl.notes,vl.created_at,
    coalesce(nullif(trim(vl.staff_name),''),a.display_name,'Former staff / unavailable'),vl.visit_date
  from public.visit_logs vl join public.profiles p on p.id=vl.customer_id
  left join public.admins customer_admin on customer_admin.user_id=p.id left join public.admins a on a.user_id=vl.admin_id
  where customer_admin.user_id is null order by vl.created_at desc,vl.id desc
  limit least(greatest(coalesce(p_limit,100),1),250) offset greatest(coalesce(p_offset,0),0);
end $$;
revoke all on function public.admin_list_membership_activity(integer,integer) from public,anon;
grant execute on function public.admin_list_membership_activity(integer,integer) to authenticated;

create or replace function public.admin_dashboard_report()
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp set row_security=off as $$
declare report jsonb;
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'Admin access required'; end if;
  select jsonb_build_object(
    'staff_name',(select display_name from public.admins where user_id=auth.uid()),
    'today_checkins',(select count(*)::integer from public.visit_logs vl where vl.action='add_visit'
      and vl.visit_date=(now() at time zone 'Asia/Manila')::date
      and not exists(select 1 from public.admins a where a.user_id=vl.customer_id)),
    'total_redemptions',(select count(*)::integer from public.visit_logs vl where vl.action='redeem_reward'
      and not exists(select 1 from public.admins a where a.user_id=vl.customer_id)),
    'monthly_visits',coalesce((
      select jsonb_agg(jsonb_build_object('month',to_char(m.month_start,'Mon YY'),'visits',coalesce(v.visit_count,0)) order by m.month_start)
      from generate_series(date_trunc('month',timezone('Asia/Manila',now()))-interval '5 months',
        date_trunc('month',timezone('Asia/Manila',now())),interval '1 month') as m(month_start)
      left join lateral(select count(*)::integer as visit_count from public.visit_logs vl where vl.action='add_visit'
        and date_trunc('month',vl.visit_date::timestamp)=m.month_start
        and not exists(select 1 from public.admins a where a.user_id=vl.customer_id)) v on true
    ),'[]'::jsonb),
    'birthdays',coalesce((
      select jsonb_agg(jsonb_build_object('full_name',p.full_name,'birthday',p.birthday,'phone',p.phone)
        order by extract(day from p.birthday),p.full_name)
      from public.profiles p where p.birthday is not null
        and extract(month from p.birthday)=extract(month from timezone('Asia/Manila',now()))
        and not exists(select 1 from public.admins a where a.user_id=p.id)
    ),'[]'::jsonb),
    'leaderboard',coalesce((
      select jsonb_agg(jsonb_build_object('full_name',ranked.full_name,'total_visits',ranked.total_visits,'total_redemptions',ranked.total_redemptions)
        order by ranked.total_visits desc,ranked.full_name)
      from(select p.full_name,count(*) filter(where vl.action='add_visit')::integer as total_visits,
        count(*) filter(where vl.action='redeem_reward')::integer as total_redemptions
        from public.profiles p join public.visit_logs vl on vl.customer_id=p.id
        where not exists(select 1 from public.admins a where a.user_id=p.id)
        group by p.id,p.full_name order by total_visits desc,p.full_name limit 5) ranked
    ),'[]'::jsonb),
    'recent_activity',coalesce((
      select jsonb_agg(jsonb_build_object('action',latest.action,'visit_number',latest.visit_number,'notes',latest.notes,
        'created_at',latest.created_at,'visit_date',latest.visit_date,'customer_name',latest.customer_name,'staff_name',latest.staff_name)
        order by latest.created_at desc)
      from(select vl.action,vl.visit_number,vl.notes,vl.created_at,vl.visit_date,p.full_name as customer_name,
        coalesce(vl.staff_name,a.display_name,'Former staff / unavailable') as staff_name
        from public.visit_logs vl join public.profiles p on p.id=vl.customer_id
        left join public.admins a on a.user_id=vl.admin_id
        where not exists(select 1 from public.admins team where team.user_id=p.id)
        order by vl.created_at desc limit 12) latest
    ),'[]'::jsonb)
  ) into report;
  return report;
end $$;
revoke all on function public.admin_dashboard_report() from public,anon;
grant execute on function public.admin_dashboard_report() to authenticated;


-- AUTOMATIC SIX-VISIT CYCLE RESET + REWARD BALANCE
-- The sixth visit starts a fresh card automatically; rewards remain pending until staff gives them.
alter table public.loyalty_cards
  add column if not exists rewards_available integer not null default 0
  check (rewards_available >= 0);
update public.loyalty_cards
set rewards_available=rewards_available+1,visits=0,cycle_number=cycle_number+1,updated_at=now()
where visits=6;

create or replace function public.admin_add_visit(p_customer_id uuid,p_notes text default null)
returns smallint language plpgsql security definer
set search_path=public,pg_temp set row_security=off as $$
declare current_visits smallint; next_visits smallint; staff_label text; today_manila date := (now() at time zone 'Asia/Manila')::date;
begin
 if auth.uid() is null or not public.is_admin() then raise exception 'Admin access required'; end if;
 if exists(select 1 from public.admins where user_id=p_customer_id) then raise exception 'Staff accounts are not customer loyalty members.'; end if;
 select display_name into staff_label from public.admins where user_id=auth.uid();
 select visits into current_visits from public.loyalty_cards where customer_id=p_customer_id for update;
 if not found then raise exception 'Loyalty card not found'; end if;
 if current_visits>=6 then raise exception 'This loyalty card already has six visits.'; end if;
 if exists(select 1 from public.visit_logs where customer_id=p_customer_id and action='add_visit' and visit_date=today_manila) then raise exception 'A visit has already been recorded for this member today.'; end if;
 next_visits:=current_visits+1;
 if next_visits=6 then
   update public.loyalty_cards set visits=0,cycle_number=cycle_number+1,rewards_available=rewards_available+1,updated_at=now() where customer_id=p_customer_id;
 else
   update public.loyalty_cards set visits=next_visits,updated_at=now() where customer_id=p_customer_id;
 end if;
 insert into public.visit_logs(customer_id,admin_id,action,visit_number,notes,staff_name,visit_date)
 values(p_customer_id,auth.uid(),'add_visit',next_visits,
   case when next_visits=6 then 'Sixth visit completed; new six-visit card started automatically. '||coalesce(nullif(trim(p_notes),''),'')
     else nullif(trim(coalesce(p_notes,'')),'') end,
   coalesce(staff_label,'Clinic staff'),today_manila);
 insert into public.member_notifications(customer_id,title,message)
 values(p_customer_id,case when next_visits=6 then 'Your six-visit reward is ready!' else 'Your visit has been recorded' end,
   case when next_visits=6 then 'Congratulations! You completed six visits. Your next loyalty card has automatically started at 0 of 6. Your reward is waiting for you at the clinic.'
     else format('One loyalty stamp has been added. You now have %s of 6 visits on your card.',next_visits) end);
 return case when next_visits=6 then 0 else next_visits end;
end $$;

create or replace function public.admin_add_visit_by_qr(p_qr_token uuid)
returns smallint language plpgsql security definer
set search_path=public,pg_temp set row_security=off as $$
declare matched_customer_id uuid; current_visits smallint; next_visits smallint; staff_label text; today_manila date := (now() at time zone 'Asia/Manila')::date;
begin
 if auth.uid() is null or not public.is_admin() then raise exception 'Admin access required'; end if;
 select display_name into staff_label from public.admins where user_id=auth.uid();
 select p.id into matched_customer_id from public.profiles p where p.qr_token=p_qr_token and not exists(select 1 from public.admins a where a.user_id=p.id);
 if not found then raise exception 'No loyalty member was found for this QR code.'; end if;
 select visits into current_visits from public.loyalty_cards where customer_id=matched_customer_id for update;
 if not found then raise exception 'Loyalty card not found'; end if;
 if current_visits>=6 then raise exception 'This loyalty card already has six visits.'; end if;
 if exists(select 1 from public.visit_logs where customer_id=matched_customer_id and action='add_visit' and visit_date=today_manila) then raise exception 'A visit has already been recorded for this member today.'; end if;
 next_visits:=current_visits+1;
 if next_visits=6 then
   update public.loyalty_cards set visits=0,cycle_number=cycle_number+1,rewards_available=rewards_available+1,updated_at=now() where customer_id=matched_customer_id;
 else
   update public.loyalty_cards set visits=next_visits,updated_at=now() where customer_id=matched_customer_id;
 end if;
 insert into public.visit_logs(customer_id,admin_id,action,visit_number,notes,staff_name,visit_date)
 values(matched_customer_id,auth.uid(),'add_visit',next_visits,
   case when next_visits=6 then 'QR check-in; sixth visit completed; new card automatically started.' else 'QR check-in' end,
   coalesce(staff_label,'Clinic staff'),today_manila);
 insert into public.member_notifications(customer_id,title,message)
 values(matched_customer_id,case when next_visits=6 then 'Your six-visit reward is ready!' else 'Your visit has been recorded' end,
   case when next_visits=6 then 'Congratulations! You completed six visits. Your next loyalty card has automatically started at 0 of 6. Your reward is waiting for you at the clinic.'
     else format('One loyalty stamp has been added. You now have %s of 6 visits on your card.',next_visits) end);
 return case when next_visits=6 then 0 else next_visits end;
end $$;

create or replace function public.admin_add_missed_visit(p_customer_id uuid,p_visit_date date,p_reason text)
returns smallint language plpgsql security definer
set search_path=public,pg_temp set row_security=off as $$
declare current_visits smallint; next_visits smallint; staff_label text; member_created_date date;
 last_cycle_end_date date; today_manila date := (now() at time zone 'Asia/Manila')::date; clean_reason text := trim(coalesce(p_reason,''));
begin
 if auth.uid() is null or not public.is_admin() then raise exception 'Admin access required'; end if;
 if exists(select 1 from public.admins where user_id=p_customer_id) then raise exception 'Staff accounts are not customer loyalty members.'; end if;
 if p_visit_date is null then raise exception 'Please choose the actual date the member visited.'; end if;
 if p_visit_date>today_manila then raise exception 'A missed visit date cannot be in the future.'; end if;
 if length(clean_reason)<5 then raise exception 'Please enter a short reason for adding this missed visit.'; end if;
 if length(clean_reason)>250 then raise exception 'Please keep the reason within 250 characters.'; end if;
 select (p.created_at at time zone 'Asia/Manila')::date into member_created_date from public.profiles p where p.id=p_customer_id;
 if not found then raise exception 'Member account not found'; end if;
 if p_visit_date<member_created_date then raise exception 'The visit date cannot be earlier than the member registration date.'; end if;
 select greatest(
  coalesce((select max(vl.visit_date) from public.visit_logs vl where vl.customer_id=p_customer_id and vl.action='redeem_reward'),'-infinity'::date),
  coalesce((select max(vl.visit_date) from public.visit_logs vl where vl.customer_id=p_customer_id and vl.action='add_visit' and vl.visit_number=6),'-infinity'::date)
 ) into last_cycle_end_date;
 if last_cycle_end_date is not null and last_cycle_end_date<>'-infinity'::date and p_visit_date<=last_cycle_end_date then raise exception 'That date belongs to a previous card cycle. Choose a date after the last completed six-visit cycle.'; end if;
 select visits into current_visits from public.loyalty_cards where customer_id=p_customer_id for update;
 if not found then raise exception 'Loyalty card not found'; end if;
 if current_visits>=6 then raise exception 'This card already has six visits.'; end if;
 if exists(select 1 from public.visit_logs where customer_id=p_customer_id and action='add_visit' and visit_date=p_visit_date) then raise exception 'A visit is already recorded for this member on that date.'; end if;
 select display_name into staff_label from public.admins where user_id=auth.uid();
 next_visits:=current_visits+1;
 if next_visits=6 then
   update public.loyalty_cards set visits=0,cycle_number=cycle_number+1,rewards_available=rewards_available+1,updated_at=now() where customer_id=p_customer_id;
 else
   update public.loyalty_cards set visits=next_visits,updated_at=now() where customer_id=p_customer_id;
 end if;
 insert into public.visit_logs(customer_id,admin_id,action,visit_number,notes,staff_name,visit_date)
 values(p_customer_id,auth.uid(),'add_visit',next_visits,
   'MISSED VISIT CORRECTION: '||clean_reason||case when next_visits=6 then ' Sixth visit completed; new card automatically started.' else '' end,
   coalesce(staff_label,'Clinic staff'),p_visit_date);
 insert into public.member_notifications(customer_id,title,message)
 values(p_customer_id,case when next_visits=6 then 'Your six-visit reward is ready!' else 'A missed visit has been added' end,
   case when next_visits=6 then format('The clinic recorded your sixth visit for %s. Your next card has automatically started at 0 of 6. Your reward is waiting for you.',to_char(p_visit_date,'Mon DD, YYYY'))
     else format('The clinic recorded your missed visit for %s. You now have %s of 6 visits on your card.',to_char(p_visit_date,'Mon DD, YYYY'),next_visits) end);
 return case when next_visits=6 then 0 else next_visits end;
end $$;

create or replace function public.admin_redeem_reward(p_customer_id uuid)
returns integer language plpgsql security definer
set search_path=public,pg_temp set row_security=off as $$
declare pending integer; staff_label text; today_manila date := (now() at time zone 'Asia/Manila')::date;
begin
 if auth.uid() is null or not public.is_admin() then raise exception 'Admin access required'; end if;
 if exists(select 1 from public.admins where user_id=p_customer_id) then raise exception 'Staff accounts are not customer loyalty members.'; end if;
 select display_name into staff_label from public.admins where user_id=auth.uid();
 select rewards_available into pending from public.loyalty_cards where customer_id=p_customer_id for update;
 if not found then raise exception 'Loyalty card not found'; end if;
 if pending<1 then raise exception 'There is no unclaimed reward waiting for this member.'; end if;
 update public.loyalty_cards set rewards_available=rewards_available-1,updated_at=now() where customer_id=p_customer_id;
 insert into public.visit_logs(customer_id,admin_id,action,visit_number,notes,staff_name,visit_date)
 values(p_customer_id,auth.uid(),'redeem_reward',6,'Reward given to member; new card was already started automatically.',coalesce(staff_label,'Clinic staff'),today_manila);
 insert into public.member_notifications(customer_id,title,message)
 values(p_customer_id,'Your beauty reward has been given','Enjoy your Tacloban Beautified reward! Your new loyalty card is already underway.');
 return pending-1;
end $$;

drop function if exists public.admin_list_members_v2();
create function public.admin_list_members_v2()
returns table (
 id uuid,full_name text,email text,phone text,birthday date,address text,qr_token uuid,created_at timestamptz,
 visits smallint,cycle_number integer,rewards_available integer,updated_at timestamptz
)
language plpgsql stable security definer
set search_path=public,pg_temp set row_security=off as $$
begin
 if auth.uid() is null or not public.is_admin() then raise exception 'Admin access required'; end if;
 return query
 select p.id,p.full_name,p.email,p.phone,p.birthday,p.address,p.qr_token,p.created_at,
  coalesce(c.visits,0)::smallint,coalesce(c.cycle_number,1)::integer,coalesce(c.rewards_available,0)::integer,c.updated_at
 from public.profiles p left join public.loyalty_cards c on c.customer_id=p.id
 where not exists(select 1 from public.admins a where a.user_id=p.id)
 order by p.created_at desc;
end $$;
revoke all on function public.admin_list_members_v2() from public,anon;
grant execute on function public.admin_list_members_v2() to authenticated;


-- PRIVATE MEMBER PROFILE PHOTOS: only authenticated clinic admins can upload/read/replace photos.
alter table public.profiles add column if not exists photo_path text;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('member-profile-photos','member-profile-photos',false,null,null)
on conflict(id) do update set public=false,file_size_limit=null,allowed_mime_types=null;

drop policy if exists "Admins can view member profile photos" on storage.objects;
create policy "Admins can view member profile photos" on storage.objects for select to authenticated
using(bucket_id='member-profile-photos' and public.is_admin());
drop policy if exists "Admins can upload member profile photos" on storage.objects;
create policy "Admins can upload member profile photos" on storage.objects for insert to authenticated
with check(bucket_id='member-profile-photos' and public.is_admin() and name ~ '^[0-9a-fA-F-]{36}/profile[.]webp$');
drop policy if exists "Admins can replace member profile photos" on storage.objects;
create policy "Admins can replace member profile photos" on storage.objects for update to authenticated
using(bucket_id='member-profile-photos' and public.is_admin())
with check(bucket_id='member-profile-photos' and public.is_admin() and name ~ '^[0-9a-fA-F-]{36}/profile[.]webp$');
drop policy if exists "Admins can remove member profile photos" on storage.objects;
create policy "Admins can remove member profile photos" on storage.objects for delete to authenticated
using(bucket_id='member-profile-photos' and public.is_admin());

create or replace function public.admin_set_member_photo(p_customer_id uuid,p_photo_path text)
returns void language plpgsql security definer set search_path=public,pg_temp set row_security=off as $$
begin
 if auth.uid() is null or not public.is_admin() then raise exception 'Admin access required'; end if;
 if p_photo_path is not null and p_photo_path <> p_customer_id::text || '/profile.webp' then raise exception 'Invalid member photo path.'; end if;
 update public.profiles set photo_path=p_photo_path where id=p_customer_id
   and not exists(select 1 from public.admins a where a.user_id=p_customer_id);
 if not found then raise exception 'Loyalty member not found.'; end if;
end $$;
revoke all on function public.admin_set_member_photo(uuid,text) from public,anon;
grant execute on function public.admin_set_member_photo(uuid,text) to authenticated;

drop function if exists public.admin_list_members_v2();
create function public.admin_list_members_v2()
returns table (
 id uuid,full_name text,email text,phone text,birthday date,address text,qr_token uuid,created_at timestamptz,
 visits smallint,cycle_number integer,rewards_available integer,updated_at timestamptz,photo_path text
)
language plpgsql stable security definer set search_path=public,pg_temp set row_security=off as $$
begin
 if auth.uid() is null or not public.is_admin() then raise exception 'Admin access required'; end if;
 return query
 select p.id,p.full_name,p.email,p.phone,p.birthday,p.address,p.qr_token,p.created_at,
  coalesce(c.visits,0)::smallint,coalesce(c.cycle_number,1)::integer,coalesce(c.rewards_available,0)::integer,c.updated_at,p.photo_path
 from public.profiles p left join public.loyalty_cards c on c.customer_id=p.id
 where not exists(select 1 from public.admins a where a.user_id=p.id)
 order by p.created_at desc;
end $$;
revoke all on function public.admin_list_members_v2() from public,anon;
grant execute on function public.admin_list_members_v2() to authenticated;
comment on column public.profiles.photo_path is 'Private Storage object path of member profile photo. Accessible to authenticated clinic admins only.';


-- OPTIONAL SELF-SERVICE MEMBER PHOTOS
-- Members may upload/view/replace/remove only their own profile image; admins retain directory photo management.
drop policy if exists "Admins can view member profile photos" on storage.objects;
drop policy if exists "Admins can upload member profile photos" on storage.objects;
drop policy if exists "Admins can replace member profile photos" on storage.objects;
drop policy if exists "Admins can remove member profile photos" on storage.objects;
drop policy if exists "Members and admins can view profile photos" on storage.objects;
drop policy if exists "Members and admins can upload profile photos" on storage.objects;
drop policy if exists "Members and admins can replace profile photos" on storage.objects;
drop policy if exists "Members and admins can remove profile photos" on storage.objects;

create policy "Members and admins can view profile photos"
on storage.objects for select to authenticated
using(bucket_id='member-profile-photos' and (public.is_admin() or split_part(name,'/',1)=auth.uid()::text));

create policy "Members and admins can upload profile photos"
on storage.objects for insert to authenticated
with check(bucket_id='member-profile-photos'
  and name ~ '^[0-9a-fA-F-]{36}/profile[.]webp$'
  and (public.is_admin() or split_part(name,'/',1)=auth.uid()::text));

create policy "Members and admins can replace profile photos"
on storage.objects for update to authenticated
using(bucket_id='member-profile-photos' and (public.is_admin() or split_part(name,'/',1)=auth.uid()::text))
with check(bucket_id='member-profile-photos'
  and name ~ '^[0-9a-fA-F-]{36}/profile[.]webp$'
  and (public.is_admin() or split_part(name,'/',1)=auth.uid()::text));

create policy "Members and admins can remove profile photos"
on storage.objects for delete to authenticated
using(bucket_id='member-profile-photos' and (public.is_admin() or split_part(name,'/',1)=auth.uid()::text));

create or replace function public.set_own_member_photo(p_photo_path text)
returns void language plpgsql security definer
set search_path=public,pg_temp set row_security=off as $$
begin
  if auth.uid() is null then raise exception 'Please sign in to update your profile photo.'; end if;
  if p_photo_path is not null and p_photo_path <> auth.uid()::text || '/profile.webp' then
    raise exception 'You can only set the photo for your own member profile.';
  end if;
  update public.profiles set photo_path=p_photo_path where id=auth.uid();
  if not found then raise exception 'Member profile not found.'; end if;
end $$;
revoke all on function public.set_own_member_photo(text) from public,anon;
grant execute on function public.set_own_member_photo(text) to authenticated;
