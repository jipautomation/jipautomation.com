-- 0003_admin_reads_mfa.sql — admin READS also require the second factor once enrolled.
--
-- Paste into the SQL editor and run once (re-runnable).
--
-- Before: only the admin write policies called app.mfa_ok(), so an admin token obtained
-- with the password alone (aal1) could still read every client's rows through the Data API.
-- Now app.is_admin() itself is false until the token is aal2 for a user with a verified
-- authenticator, so every policy that grants "admin sees all" is gated too. A user with no
-- authenticator is unaffected. The admin's own profile row stays readable at aal1
-- (profiles_select has "user_id = auth.uid()"), which the page needs to show the lock state.
--
-- No password, key or real client data is in this file.

create or replace function app.is_admin()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce((
    select p.role = 'admin' from public.profiles p
    where p.user_id = auth.uid() and app.is_active()
  ), false) and app.mfa_ok()
$$;

-- Self-check (run after enrolling an authenticator on the admin and signing in with the
-- password only): the check script's --expect-mfa-gate case must pass.
