-- Tacloban Beautified: automatically award the first loyalty stamp at signup.
-- Run once in Supabase SQL Editor for an existing production project.
begin;

create or replace function public.handle_new_loyalty_customer()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.profiles (id, full_name, email, phone)
  values (
    new.id,
    coalesce(nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''), 'New Member'),
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data ->> 'phone', '')
  );

  insert into public.loyalty_cards (customer_id, visits, cycle_number)
  values (new.id, 1, 1);

  insert into public.visit_logs (customer_id, admin_id, action, visit_number, notes)
  values (
    new.id,
    null,
    'add_visit',
    1,
    'Welcome bonus: first loyalty visit awarded automatically at registration.'
  );

  return new;
end;
$$;

drop trigger if exists on_auth_user_created_loyalty on auth.users;
create trigger on_auth_user_created_loyalty
after insert on auth.users
for each row execute procedure public.handle_new_loyalty_customer();

commit;
