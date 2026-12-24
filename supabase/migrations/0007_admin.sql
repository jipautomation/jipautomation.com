-- 0007_admin.sql — the admin page: settings, status, users, hub import with a kept copy,
-- and a record of admin actions.
--
-- Paste into the Supabase SQL editor and run once. Re-runnable.
--
-- What it adds
--   profiles.email                 copied from auth.users and kept in sync, so the admin page can
--                                  send a password-reset email without any secret
--   refuse_self_lock               now also refuses an admin changing their own role
--   public.admin_actions           who did what, to which client, when; admins read it; written
--                                  by triggers and the functions below (security definer logger),
--                                  plus one page-side entry (reset email sent)
--   public.client_data_previous    the hub copy an import replaced; one row per client; Restore swaps
--   public.set_client_status       edits model.status (and meta) inside client_data in place
--   public.import_client_data      keeps the current copy, writes the new one, logs it
--   public.restore_client_data     swaps the current and previous copies, logs it
-- Every function runs as the caller (security invoker), so row-level security decides, and each
-- one also checks app.is_admin() first so a non-admin gets a refusal, not a silent no-op.
-- app.is_admin() already requires the second factor once an authenticator is enrolled.

-- ---------------------------------------------------------------------------
-- 1. profiles.email
-- ---------------------------------------------------------------------------
alter table public.profiles add column if not exists email text;
comment on column public.profiles.email is 'Copy of auth.users.email, kept in sync by trigger. Read by admins only (profiles_select).';
update public.profiles p set email = u.email from auth.users u where u.id = p.user_id and p.email is distinct from u.email;

create or replace function app.handle_new_user()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  insert into public.profiles (user_id, display_name, email)
  values (new.id, split_part(coalesce(new.email, ''), '@', 1), new.email)
  on conflict (user_id) do update set email = excluded.email;
  return new;
end
$$;
grant execute on function app.handle_new_user() to supabase_auth_admin;

create or replace function app.sync_profile_email()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  update public.profiles set email = new.email where user_id = new.id and email is distinct from new.email;
  return new;
end
$$;
revoke all on function app.sync_profile_email() from public;
grant execute on function app.sync_profile_email() to supabase_auth_admin;
drop trigger if exists on_auth_user_email_changed on auth.users;
create trigger on_auth_user_email_changed after update of email on auth.users
  for each row execute function app.sync_profile_email();

-- ---------------------------------------------------------------------------
-- 2. Self-protection: no self-lock (as before) and no changing your own admin role
-- ---------------------------------------------------------------------------
create or replace function app.refuse_self_lock()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.user_id = auth.uid() then
    if new.locked and not coalesce(old.locked, false) then
      raise exception 'You cannot lock your own account. Ask another admin, or use the SQL editor.'
        using errcode = 'P0001';
    end if;
    if old.role = 'admin' and new.role is distinct from 'admin' then
      raise exception 'You cannot change your own admin role. Ask another admin, or use the SQL editor.'
        using errcode = 'P0001';
    end if;
  end if;
  return new;
end $$;
revoke all on function app.refuse_self_lock() from public;
drop trigger if exists profiles_no_self_lock on public.profiles;
create trigger profiles_no_self_lock
  before update of locked, role on public.profiles
  for each row execute function app.refuse_self_lock();

-- ---------------------------------------------------------------------------
-- 3. Record of admin actions
-- ---------------------------------------------------------------------------
create table if not exists public.admin_actions (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  actor      uuid references auth.users (id) on delete set null,
  action     text not null,
  client_id  uuid references public.clients (id) on delete set null,
  detail     jsonb not null default '{}'::jsonb
);
alter table public.admin_actions enable row level security;
alter table public.admin_actions force row level security;
comment on table public.admin_actions is 'Who did what on the admin page: settings, status, user changes, hub imports and restores, reset emails. Admins read; triggers and functions write.';
drop policy if exists admin_actions_select on public.admin_actions;
create policy admin_actions_select on public.admin_actions
  for select to authenticated using (app.is_admin());
-- The page itself writes one kind of entry (a reset email was sent); it must name the writer.
drop policy if exists admin_actions_insert on public.admin_actions;
create policy admin_actions_insert on public.admin_actions
  for insert to authenticated with check (app.is_admin() and actor = auth.uid() and action = 'user.reset_email');
grant select, insert on public.admin_actions to authenticated, service_role, anon;

-- Logger used by triggers and functions. Security definer so a trigger fired by an admin's
-- ordinary update can write the entry; it always names the caller as the actor.
create or replace function app.log_admin_action(_action text, _client_id uuid, _detail jsonb)
returns void
language sql security definer
set search_path = ''
as $$
  insert into public.admin_actions (actor, action, client_id, detail)
  values (auth.uid(), _action, _client_id, coalesce(_detail, '{}'::jsonb));
$$;
revoke all on function app.log_admin_action(text, uuid, jsonb) from public;
grant execute on function app.log_admin_action(text, uuid, jsonb) to authenticated, service_role;

-- Changed columns of a clients or profiles row, old and new, as one entry.
create or replace function app.log_row_change()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  o jsonb := to_jsonb(old); n jsonb := to_jsonb(new); d jsonb := '{}'::jsonb; k text;
begin
  for k in select key from jsonb_object_keys(n) as key loop
    if k in ('updated_at', 'created_at') then continue; end if;
    if n -> k is distinct from o -> k then
      d := d || jsonb_build_object(k, jsonb_build_object('from', o -> k, 'to', n -> k));
    end if;
  end loop;
  if d = '{}'::jsonb then return new; end if;
  -- read ids from the jsonb: plpgsql would otherwise reject new.client_id for the clients table
  if tg_table_name = 'profiles' then d := d || jsonb_build_object('user_id', n -> 'user_id', 'email', n -> 'email'); end if;
  insert into public.admin_actions (actor, action, client_id, detail)
  values (auth.uid(), tg_argv[0], case when tg_table_name = 'clients' then (n ->> 'id')::uuid else (n ->> 'client_id')::uuid end, d);
  return new;
end $$;
revoke all on function app.log_row_change() from public;
drop trigger if exists clients_log_change on public.clients;
create trigger clients_log_change after update on public.clients
  for each row execute function app.log_row_change('client.settings');
drop trigger if exists profiles_log_change on public.profiles;
create trigger profiles_log_change after update of role, client_id, locked, locked_until, display_name on public.profiles
  for each row execute function app.log_row_change('user.update');

-- ---------------------------------------------------------------------------
-- 4. The previous hub copy
-- ---------------------------------------------------------------------------
create table if not exists public.client_data_previous (
  client_id     uuid primary key references public.clients (id) on delete cascade,
  seed_version  text,
  data          jsonb not null default '{}'::jsonb,
  imported_at   timestamptz,
  imported_by   uuid references auth.users (id) on delete set null,
  replaced_at   timestamptz not null default now(),
  replaced_by   uuid references auth.users (id) on delete set null
);
alter table public.client_data_previous enable row level security;
alter table public.client_data_previous force row level security;
comment on table public.client_data_previous is 'The client_data row an import replaced, one per client. Restore swaps it back. Admins only.';
drop policy if exists client_data_previous_admin on public.client_data_previous;
create policy client_data_previous_admin on public.client_data_previous
  for all to authenticated using (app.is_admin()) with check (app.is_admin());
grant select, insert, update, delete on public.client_data_previous to authenticated, service_role, anon;

-- ---------------------------------------------------------------------------
-- 5. Functions the page calls through /rest/v1/rpc/...
-- ---------------------------------------------------------------------------
-- Edit the status block (and optionally meta) of a client's hub in place. Only the keys given
-- change; everything else in model.status / model.meta stays.
create or replace function public.set_client_status(_client_id uuid, _status jsonb, _meta jsonb default null)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  cur jsonb; merged_status jsonb; merged_meta jsonb;
begin
  if not app.is_admin() then raise exception 'Admin only.' using errcode = '42501'; end if;
  if _status is null or jsonb_typeof(_status) <> 'object' then raise exception 'status must be a JSON object' using errcode = '22023'; end if;
  if _meta is not null and jsonb_typeof(_meta) <> 'object' then raise exception 'meta must be a JSON object' using errcode = '22023'; end if;
  select data into cur from public.client_data where client_id = _client_id for update;
  if not found or cur -> 'model' is null then raise exception 'No hub is loaded for this client.' using errcode = 'P0002'; end if;
  merged_status := coalesce(cur #> '{model,status}', '{}'::jsonb) || _status;
  merged_meta   := coalesce(cur #> '{model,meta}', '{}'::jsonb) || coalesce(_meta, '{}'::jsonb);
  update public.client_data
     set data = jsonb_set(jsonb_set(data, '{model,status}', merged_status, true), '{model,meta}', merged_meta, true)
   where client_id = _client_id;
  perform app.log_admin_action('status.edit', _client_id,
    jsonb_build_object('status_keys', (select coalesce(jsonb_agg(k), '[]'::jsonb) from jsonb_object_keys(_status) k),
                       'meta_keys',   (select coalesce(jsonb_agg(k), '[]'::jsonb) from jsonb_object_keys(coalesce(_meta, '{}'::jsonb)) k)));
  return jsonb_build_object('status', merged_status, 'meta', merged_meta);
end $$;

-- Replace a client's hub copy, keeping the one it replaces.
create or replace function public.import_client_data(_client_id uuid, _seed_version text, _data jsonb)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  prev_seed text;
begin
  if not app.is_admin() then raise exception 'Admin only.' using errcode = '42501'; end if;
  if _data is null or jsonb_typeof(_data) <> 'object' or _data -> 'model' is null or _data -> 'checklist' is null then
    raise exception 'The hub must have model and checklist.' using errcode = '22023';
  end if;
  if coalesce(_seed_version, '') = '' then raise exception 'seed_version is required.' using errcode = '22023'; end if;
  if not exists (select 1 from public.clients where id = _client_id) then raise exception 'No such client.' using errcode = 'P0002'; end if;
  insert into public.client_data_previous (client_id, seed_version, data, imported_at, imported_by, replaced_at, replaced_by)
    select client_id, seed_version, data, imported_at, imported_by, now(), auth.uid() from public.client_data where client_id = _client_id
  on conflict (client_id) do update
    set seed_version = excluded.seed_version, data = excluded.data, imported_at = excluded.imported_at,
        imported_by = excluded.imported_by, replaced_at = now(), replaced_by = auth.uid();
  select seed_version into prev_seed from public.client_data_previous where client_id = _client_id;
  insert into public.client_data (client_id, seed_version, data, imported_at, imported_by)
  values (_client_id, _seed_version, _data, now(), auth.uid())
  on conflict (client_id) do update
    set seed_version = excluded.seed_version, data = excluded.data, imported_at = now(), imported_by = auth.uid();
  perform app.log_admin_action('hub.import', _client_id,
    jsonb_build_object('seed_version', _seed_version, 'release', _data #>> '{model,meta,release}', 'replaced_seed_version', prev_seed, 'bytes', length(_data::text)));
  return jsonb_build_object('ok', true, 'seed_version', _seed_version, 'previous_seed_version', prev_seed);
end $$;

-- Swap the current and previous copies, so a restore can itself be undone.
create or replace function public.restore_client_data(_client_id uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  cur public.client_data%rowtype; prev public.client_data_previous%rowtype;
begin
  if not app.is_admin() then raise exception 'Admin only.' using errcode = '42501'; end if;
  select * into prev from public.client_data_previous where client_id = _client_id for update;
  if not found then raise exception 'There is no previous copy to restore for this client.' using errcode = 'P0002'; end if;
  select * into cur from public.client_data where client_id = _client_id for update;
  insert into public.client_data (client_id, seed_version, data, imported_at, imported_by)
  values (_client_id, prev.seed_version, prev.data, prev.imported_at, prev.imported_by)
  on conflict (client_id) do update
    set seed_version = excluded.seed_version, data = excluded.data, imported_at = excluded.imported_at, imported_by = excluded.imported_by;
  if cur.client_id is not null then
    update public.client_data_previous
       set seed_version = cur.seed_version, data = cur.data, imported_at = cur.imported_at, imported_by = cur.imported_by,
           replaced_at = now(), replaced_by = auth.uid()
     where client_id = _client_id;
  else
    delete from public.client_data_previous where client_id = _client_id;
  end if;
  perform app.log_admin_action('hub.restore', _client_id,
    jsonb_build_object('seed_version', prev.seed_version, 'release', prev.data #>> '{model,meta,release}', 'replaced_seed_version', cur.seed_version));
  return jsonb_build_object('ok', true, 'seed_version', prev.seed_version, 'previous_seed_version', cur.seed_version);
end $$;

revoke all on function public.set_client_status(uuid, jsonb, jsonb), public.import_client_data(uuid, text, jsonb), public.restore_client_data(uuid) from public, anon;
grant execute on function public.set_client_status(uuid, jsonb, jsonb), public.import_client_data(uuid, text, jsonb), public.restore_client_data(uuid) to authenticated, service_role;

-- Self-checks (paste after running)
-- select tablename, rowsecurity from pg_tables where schemaname = 'public' and tablename in ('admin_actions', 'client_data_previous');  -- both true
-- select proname, prosecdef from pg_proc where proname in ('set_client_status', 'import_client_data', 'restore_client_data');       -- prosecdef false (run as caller)
-- select email from public.profiles order by 1;   -- every test user's address
