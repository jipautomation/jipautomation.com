-- 0005_no_self_lock.sql — an admin cannot lock their own account.
--
-- Paste into the Supabase SQL editor and run once. Re-runnable.
-- The Users panel on the admin page hides the Lock button on the admin's own row; this trigger
-- refuses the write at the database too, so no crafted request can lock the only admin out.
-- The row-level policy already limits the write to an admin with the second factor; the trigger
-- adds one rule on top: new.locked may not become true on the signed-in user's own row.

create or replace function app.refuse_self_lock()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.locked and not coalesce(old.locked, false) and new.user_id = auth.uid() then
    raise exception 'You cannot lock your own account. Ask another admin, or use the SQL editor.'
      using errcode = 'P0001';
  end if;
  return new;
end $$;
revoke all on function app.refuse_self_lock() from public;

drop trigger if exists profiles_no_self_lock on public.profiles;
create trigger profiles_no_self_lock
  before update of locked on public.profiles
  for each row execute function app.refuse_self_lock();

-- Self-check (paste after running): one row, tgenabled = O
-- select tgname, tgenabled from pg_trigger where tgname = 'profiles_no_self_lock';
