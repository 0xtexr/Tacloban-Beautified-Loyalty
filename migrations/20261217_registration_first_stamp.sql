-- Tacloban Beautified: preserve signup requirements and award the first loyalty stamp.
-- Existing production migration: validation of birthday/address is retained.
begin;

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

commit;
