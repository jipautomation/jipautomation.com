-- first_admin.sql — make the first hand-created user the admin of a brand-new project.
--
-- Before this: Authentication > Users > Add user > Create new user, with your own email, a
-- password of 12 or more characters, and "Auto Confirm User" ticked. The migration's trigger
-- already made a profiles row for that user (role client, no client).
--
-- 1. Replace the address on the marked line.
-- 2. pbcopy < ~/Desktop/threaded-site/supabase/setup/first_admin.sql, paste into a new
--    snippet in the SQL Editor, click Run. Expect one row: your email, admin, false.
-- It stops with an error if the address has no user yet, so a typo is caught here.

do $$
declare
  _email text := 'YOUR.EMAIL@EXAMPLE.COM';   -- <<< replace, keep the quotes
  _n int;
begin
  update public.profiles p
     set role = 'admin', client_id = null, display_name = 'Admin', initials = 'AD'
    from auth.users u
   where u.id = p.user_id and lower(u.email) = lower(_email);
  get diagnostics _n = row_count;
  if _n = 0 then
    raise exception 'no user with email %: create it first in Authentication > Users', _email;
  end if;
end $$;

select u.email, p.role, p.locked
  from public.profiles p join auth.users u on u.id = p.user_id
 where p.role = 'admin' order by 1;
