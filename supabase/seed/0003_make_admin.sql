-- 0003_make_admin.sql — make a hand-created user an admin (for testing password reset
-- with an address that can actually receive mail: the built-in mailer only delivers to
-- members of your Supabase organisation).
-- 1. Authentication > Users > Add user > Create new user with YOUR email, a password of
--    12+ characters, Auto Confirm User ticked.
-- 2. Replace the address on the next line, paste the file into the SQL editor, run.

update public.profiles p
   set role = 'admin', client_id = null, display_name = 'Admin', initials = 'AD'
  from auth.users u
 where u.id = p.user_id and lower(u.email) = lower('YOUR.EMAIL@EXAMPLE.COM');

select u.email, p.role, p.locked from public.profiles p join auth.users u on u.id = p.user_id order by 1;
