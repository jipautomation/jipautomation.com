-- 0002_identity.sql — Workspace backend, Session 2: server-checked identity.
--
-- Paste the whole file into the Supabase SQL editor and run it once (re-runnable).
-- Then enable the hook: Authentication > Hooks > Customize Access Token (JWT) Claims
--   > Postgres > schema public > function custom_access_token_hook.
--
-- What it adds
--   profiles.locked                 the admin-set lock flag
--   public.custom_access_token_hook  runs on every token issue and refresh: refuses a locked
--                                   user, and stamps user_role and client_id into the token
--   app.mfa_ok()                    true unless the user has a verified authenticator and the
--                                   current token is still single-factor (aal1)
--   helpers                         a locked user's helpers return nothing, so an access token
--                                   issued before the lock stops seeing rows at once
--   write policies                  admin writes and ticks also require app.mfa_ok()
--
-- No password, key or real client data is in this file.

-- ---------------------------------------------------------------------------
-- 1. Lock flag
-- ---------------------------------------------------------------------------
alter table public.profiles add column if not exists locked boolean not null default false;
comment on column public.profiles.locked is 'Admin-set lock. While true (or while locked_until is in the future) the user gets no token and sees no rows.';

-- Is the signed-in user allowed in at all? (not locked, no timed lock running)
create or replace function app.is_active()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce((
    select not p.locked and (p.locked_until is null or p.locked_until <= now())
    from public.profiles p where p.user_id = auth.uid()
  ), false)
$$;

-- ---------------------------------------------------------------------------
-- 2. Helpers now return nothing for a locked user
-- ---------------------------------------------------------------------------
create or replace function app.user_role()
returns text
language sql stable security definer
set search_path = ''
as $$
  select p.role from public.profiles p
  where p.user_id = auth.uid() and app.is_active()
$$;

create or replace function app.current_client_id()
returns uuid
language sql stable security definer
set search_path = ''
as $$
  select p.client_id from public.profiles p
  where p.user_id = auth.uid() and app.is_active()
$$;

create or replace function app.is_admin()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce((
    select p.role = 'admin' from public.profiles p
    where p.user_id = auth.uid() and app.is_active()
  ), false)
$$;

-- True unless the user has a verified authenticator and this token is still aal1.
-- Users with no authenticator are unaffected; an enrolled user must pass the challenge.
create or replace function app.mfa_ok()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2'
      or not exists (
        select 1 from auth.mfa_factors f
        where f.user_id = auth.uid() and f.status = 'verified'
      )
$$;

create or replace function app.can_tick(_client_id uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce((
    select ((p.role = 'admin') or (p.role = 'builder' and p.client_id = _client_id)) and app.mfa_ok()
    from public.profiles p where p.user_id = auth.uid() and app.is_active()
  ), false)
$$;

revoke all on function app.is_active(), app.mfa_ok() from public;
grant execute on function app.is_active(), app.mfa_ok() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Admin write policies also require the second factor when one is enrolled
-- ---------------------------------------------------------------------------
drop policy if exists clients_admin_write on public.clients;
create policy clients_admin_write on public.clients
  for all to authenticated
  using (app.is_admin() and app.mfa_ok()) with check (app.is_admin() and app.mfa_ok());

drop policy if exists profiles_admin_write on public.profiles;
create policy profiles_admin_write on public.profiles
  for all to authenticated
  using (app.is_admin() and app.mfa_ok()) with check (app.is_admin() and app.mfa_ok());

drop policy if exists client_data_admin_write on public.client_data;
create policy client_data_admin_write on public.client_data
  for all to authenticated
  using (app.is_admin() and app.mfa_ok()) with check (app.is_admin() and app.mfa_ok());

drop policy if exists metrics_daily_admin_write on public.metrics_daily;
create policy metrics_daily_admin_write on public.metrics_daily
  for all to authenticated
  using (app.is_admin() and app.mfa_ok()) with check (app.is_admin() and app.mfa_ok());

-- ---------------------------------------------------------------------------
-- 4. The access-token hook. Supabase Auth calls it as supabase_auth_admin on every
--    token issue and refresh. It must live in schema public to be selectable in the
--    dashboard. Returning an error refuses the token; a locked user cannot sign in
--    and an existing session cannot refresh.
-- ---------------------------------------------------------------------------
create or replace function public.custom_access_token_hook(event jsonb)
returns jsonb
language plpgsql stable
set search_path = ''
as $$
declare
  p record;
  claims jsonb;
begin
  select role, client_id, locked, locked_until
    into p
    from public.profiles
   where user_id = (event ->> 'user_id')::uuid;

  if coalesce(p.locked, false) or (p.locked_until is not null and p.locked_until > now()) then
    return jsonb_build_object('error', jsonb_build_object(
      'http_code', 403,
      'message', 'This account is locked. Contact Threaded Automation to have it unlocked.'));
  end if;

  claims := coalesce(event -> 'claims', '{}'::jsonb);
  claims := jsonb_set(claims, '{user_role}', to_jsonb(coalesce(p.role, 'client')));
  -- Supabase validates the claims: client_id must be a string when present, never JSON null.
  -- Admins have no client, so the key is removed rather than set to null.
  if p.client_id is not null then
    claims := jsonb_set(claims, '{client_id}', to_jsonb(p.client_id::text));
  else
    claims := claims - 'client_id';
  end if;
  return jsonb_set(event, '{claims}', claims);
end
$$;

grant usage on schema public to supabase_auth_admin;
grant execute on function public.custom_access_token_hook(jsonb) to supabase_auth_admin;
revoke execute on function public.custom_access_token_hook(jsonb) from authenticated, anon, public;

-- The hook reads profiles as supabase_auth_admin: a grant and a read-only policy for that role.
grant select on public.profiles to supabase_auth_admin;
drop policy if exists profiles_auth_admin_read on public.profiles;
create policy profiles_auth_admin_read on public.profiles
  for select to supabase_auth_admin using (true);

-- ---------------------------------------------------------------------------
-- 5. Self-check (run after enabling the hook): sign in on the test page as a user
--    whose profiles.locked is true and expect "This account is locked".
-- ---------------------------------------------------------------------------
-- select u.email, p.role, p.locked, p.locked_until from public.profiles p join auth.users u on u.id = p.user_id order by 1;
