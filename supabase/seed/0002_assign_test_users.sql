-- 0002_assign_test_users.sql — give the four hand-created test users a client and a role.
-- Paste into the SQL editor AFTER you have created these users in
-- Authentication > Users > Add user > Create new user (tick "Auto Confirm User"):
--   admin@example.com              -> admin, no client
--   northwind.client@example.com   -> client of northwind
--   northwind.builder@example.com  -> builder of northwind
--   demo.client@example.com        -> client of demo
-- The migration's trigger already made a profile row for each; this fills it in.
-- It stops with an error naming any email it cannot find, so a typo is caught here.

do $$
declare
  missing text;
begin
  select string_agg(e, ', ') into missing
  from unnest(array['admin@example.com', 'northwind.client@example.com',
                    'northwind.builder@example.com', 'demo.client@example.com']) as e
  where not exists (select 1 from auth.users u where lower(u.email) = e);
  if missing is not null then
    raise exception 'create these users first in Authentication > Users: %', missing;
  end if;

  update public.profiles p set role = 'admin', client_id = null, display_name = 'Test admin', initials = 'TA'
  from auth.users u where u.id = p.user_id and lower(u.email) = 'admin@example.com';

  update public.profiles p set role = 'client', display_name = 'Northwind client', initials = 'NC',
    client_id = (select id from public.clients where slug = 'northwind')
  from auth.users u where u.id = p.user_id and lower(u.email) = 'northwind.client@example.com';

  update public.profiles p set role = 'builder', display_name = 'Northwind builder', initials = 'NB',
    client_id = (select id from public.clients where slug = 'northwind')
  from auth.users u where u.id = p.user_id and lower(u.email) = 'northwind.builder@example.com';

  update public.profiles p set role = 'client', display_name = 'Demo client', initials = 'DC',
    client_id = (select id from public.clients where slug = 'demo')
  from auth.users u where u.id = p.user_id and lower(u.email) = 'demo.client@example.com';
end $$;

-- Review: every test user with its client and role.
select u.email, p.role, c.slug as client
from public.profiles p join auth.users u on u.id = p.user_id
left join public.clients c on c.id = p.client_id
order by u.email;
