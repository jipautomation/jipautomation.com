-- 0001_init.sql — Workspace backend, Session 1: schema and separation.
--
-- Paste the whole file into the Supabase SQL editor and run it once.
-- It is written to be re-runnable (every statement is "if not exists" or "or replace").
--
-- What it creates
--   schema app            helper functions used by the policies; not exposed by the Data API
--   public.clients        one row per client, with the settings the admin page will edit
--   public.profiles       one row per sign-in user: which client, which role, lock state
--   public.client_data    the hub JSON (model + checklist) the Workspace renders, one row per client
--   public.metrics_daily  one row per client per day, written by n8n (Session 4)
--   public.checklist_ticks  shared ticks, one row per client per checklist item
--
-- Separation
--   Every table has row level security on. A signed-in user sees rows whose client_id
--   matches their profile. role = 'admin' sees and edits everything. Nobody signed out
--   sees anything. Profiles are only writable by admins, so a user cannot change
--   their own role or client.
--
-- Roles
--   client   a person at the client: reads their client's rows
--   builder  the builder's view of one client (today's "legacyadmin"): also writes ticks
--   admin    you: every client, every table, the admin page
--
-- No password, key or real client data is in this file.

-- ---------------------------------------------------------------------------
-- 0. Helper schema
-- ---------------------------------------------------------------------------
create schema if not exists app;
grant usage on schema app to authenticated, anon, service_role, supabase_auth_admin;

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------
create table if not exists public.clients (
  id                        uuid primary key default gen_random_uuid(),
  slug                      text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,40}$'),
  name                      text not null,
  short_name                text,
  -- settings the admin page edits; the Metrics page computes value from them
  manual_minutes_per_doc    numeric(8,2),
  reviewer_minutes_per_doc  numeric(8,2),
  loaded_hourly_rate        numeric(10,2),
  build_cost                numeric(12,2),
  monthly_run_cost          numeric(12,2),
  go_live_date              date,
  created_at                timestamptz not null default now(),
  updated_at                timestamptz not null default now()
);
comment on table public.clients is 'One row per client workspace. Settings columns are edited on the admin page.';

create table if not exists public.profiles (
  user_id       uuid primary key references auth.users (id) on delete cascade,
  client_id     uuid references public.clients (id) on delete set null,
  role          text not null default 'client' check (role in ('client', 'builder', 'admin')),
  display_name  text,
  initials      text,
  locked_until  timestamptz,          -- Session 2: the access-token hook refuses sign-in while this is in the future
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
comment on table public.profiles is 'Which client and role each auth user has. Only admins write here. A new auth user gets a row with no client and sees nothing until an admin assigns one.';

create table if not exists public.client_data (
  client_id     uuid primary key references public.clients (id) on delete cascade,
  seed_version  text,
  data          jsonb not null default '{}'::jsonb,   -- same shape as the decrypted hub blob: { model, checklist, docs }
  imported_at   timestamptz,
  imported_by   uuid references auth.users (id) on delete set null,
  updated_at    timestamptz not null default now()
);
comment on table public.client_data is 'The trimmed Build Hub copy the Workspace renders (model + checklist), one row per client.';

create table if not exists public.metrics_daily (
  client_id                        uuid not null references public.clients (id) on delete cascade,
  day                              date not null,
  docs_received                    integer not null default 0,
  orders_filed                     integer not null default 0,
  invoices_filed                   integer not null default 0,
  hours_upload_to_approval         numeric(8,2),
  exceptions                       jsonb not null default '{}'::jsonb,   -- { "<type>": count, ... }
  variances_caught_count           integer not null default 0,
  variances_caught_usd             numeric(12,2) not null default 0,
  duplicates_blocked_count         integer not null default 0,
  duplicates_blocked_usd           numeric(12,2) not null default 0,
  tariff_freight_corrections_usd   numeric(12,2) not null default 0,
  fields_shown                     integer not null default 0,
  fields_changed                   integer not null default 0,
  rows_without_approval            integer not null default 0,
  notices_sent                     integer not null default 0,
  source                           text not null default 'n8n',
  created_at                       timestamptz not null default now(),
  updated_at                       timestamptz not null default now(),
  primary key (client_id, day),
  constraint metrics_daily_exceptions_is_object check (jsonb_typeof(exceptions) = 'object')
);
comment on table public.metrics_daily is 'One row per client per day. Unique on (client_id, day) via the primary key. Written by n8n from Session 4.';

create table if not exists public.checklist_ticks (
  client_id   uuid not null references public.clients (id) on delete cascade,
  item_id     text not null,
  done        boolean not null default true,
  ticked_by   uuid references auth.users (id) on delete set null,
  ticked_at   timestamptz not null default now(),
  primary key (client_id, item_id)
);
comment on table public.checklist_ticks is 'Shared checklist ticks. One row per client per item; done=false keeps a record of an untick.';

create index if not exists metrics_daily_day_idx on public.metrics_daily (day);
create index if not exists profiles_client_idx on public.profiles (client_id);

-- ---------------------------------------------------------------------------
-- 2. Helper functions (security definer so they can read profiles without
--    tripping the profiles policies; search_path pinned as Supabase advises)
-- ---------------------------------------------------------------------------
create or replace function app.user_role()
returns text
language sql stable security definer
set search_path = ''
as $$
  select p.role from public.profiles p where p.user_id = auth.uid()
$$;

create or replace function app.current_client_id()
returns uuid
language sql stable security definer
set search_path = ''
as $$
  select p.client_id from public.profiles p where p.user_id = auth.uid()
$$;

create or replace function app.is_admin()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce((select p.role = 'admin' from public.profiles p where p.user_id = auth.uid()), false)
$$;

-- Can the signed-in user write ticks? Builders of the client, and admins.
create or replace function app.can_tick(_client_id uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce((
    select (p.role = 'admin') or (p.role = 'builder' and p.client_id = _client_id)
    from public.profiles p where p.user_id = auth.uid()
  ), false)
$$;

revoke all on function app.user_role(), app.current_client_id(), app.is_admin(), app.can_tick(uuid) from public;
grant execute on function app.user_role(), app.current_client_id(), app.is_admin(), app.can_tick(uuid) to authenticated, service_role;

-- updated_at maintenance
create or replace function app.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end
$$;

drop trigger if exists set_updated_at on public.clients;
create trigger set_updated_at before update on public.clients
  for each row execute function app.set_updated_at();
drop trigger if exists set_updated_at on public.profiles;
create trigger set_updated_at before update on public.profiles
  for each row execute function app.set_updated_at();
drop trigger if exists set_updated_at on public.client_data;
create trigger set_updated_at before update on public.client_data
  for each row execute function app.set_updated_at();
drop trigger if exists set_updated_at on public.metrics_daily;
create trigger set_updated_at before update on public.metrics_daily
  for each row execute function app.set_updated_at();

-- A new auth user gets a profile with no client and the 'client' role, so they
-- see nothing until an admin assigns a client. Runs as the auth service.
create or replace function app.handle_new_user()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  insert into public.profiles (user_id, display_name)
  values (new.id, split_part(coalesce(new.email, ''), '@', 1))
  on conflict (user_id) do nothing;
  return new;
end
$$;
grant execute on function app.handle_new_user() to supabase_auth_admin;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function app.handle_new_user();

-- ---------------------------------------------------------------------------
-- 3. Row level security: on for every table, no policy for anon
-- ---------------------------------------------------------------------------
alter table public.clients         enable row level security;
alter table public.profiles        enable row level security;
alter table public.client_data     enable row level security;
alter table public.metrics_daily   enable row level security;
alter table public.checklist_ticks enable row level security;

-- clients: read your own client; admins read and write all
drop policy if exists clients_select on public.clients;
create policy clients_select on public.clients
  for select to authenticated
  using (id = app.current_client_id() or app.is_admin());
drop policy if exists clients_admin_write on public.clients;
create policy clients_admin_write on public.clients
  for all to authenticated
  using (app.is_admin()) with check (app.is_admin());

-- profiles: read your own row; admins read and write all. Nobody else writes.
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles
  for select to authenticated
  using (user_id = auth.uid() or app.is_admin());
drop policy if exists profiles_admin_write on public.profiles;
create policy profiles_admin_write on public.profiles
  for all to authenticated
  using (app.is_admin()) with check (app.is_admin());

-- client_data: read your own client's; admins write (the Session 5 import replaces it)
drop policy if exists client_data_select on public.client_data;
create policy client_data_select on public.client_data
  for select to authenticated
  using (client_id = app.current_client_id() or app.is_admin());
drop policy if exists client_data_admin_write on public.client_data;
create policy client_data_admin_write on public.client_data
  for all to authenticated
  using (app.is_admin()) with check (app.is_admin());

-- metrics_daily: read your own client's; admins write. n8n's own role is added in Session 4.
drop policy if exists metrics_daily_select on public.metrics_daily;
create policy metrics_daily_select on public.metrics_daily
  for select to authenticated
  using (client_id = app.current_client_id() or app.is_admin());
drop policy if exists metrics_daily_admin_write on public.metrics_daily;
create policy metrics_daily_admin_write on public.metrics_daily
  for all to authenticated
  using (app.is_admin()) with check (app.is_admin());

-- checklist_ticks: read your own client's; builders of that client and admins write,
-- and a tick is always stamped with the writer's own user id.
drop policy if exists ticks_select on public.checklist_ticks;
create policy ticks_select on public.checklist_ticks
  for select to authenticated
  using (client_id = app.current_client_id() or app.is_admin());
drop policy if exists ticks_insert on public.checklist_ticks;
create policy ticks_insert on public.checklist_ticks
  for insert to authenticated
  with check (app.can_tick(client_id) and ticked_by = auth.uid());
drop policy if exists ticks_update on public.checklist_ticks;
create policy ticks_update on public.checklist_ticks
  for update to authenticated
  using (app.can_tick(client_id))
  with check (app.can_tick(client_id) and ticked_by = auth.uid());
drop policy if exists ticks_delete on public.checklist_ticks;
create policy ticks_delete on public.checklist_ticks
  for delete to authenticated
  using (app.can_tick(client_id));

-- ---------------------------------------------------------------------------
-- 4. Grants. The project setting "grant API access to new tables automatically"
--    normally does this; stated here so the file stands on its own.
-- ---------------------------------------------------------------------------
grant select, insert, update, delete on public.clients, public.profiles, public.client_data,
  public.metrics_daily, public.checklist_ticks to authenticated, service_role;
-- anon gets table grants too (the Data API needs them to answer at all) but has no
-- policy on any table, so every anon query returns no rows and every anon write fails.
grant select, insert, update, delete on public.clients, public.profiles, public.client_data,
  public.metrics_daily, public.checklist_ticks to anon;

-- ---------------------------------------------------------------------------
-- 5. Self-check: every public table must report rls = true. Run after the migration.
-- ---------------------------------------------------------------------------
-- select tablename, rowsecurity as rls from pg_tables where schemaname = 'public' order by 1;
