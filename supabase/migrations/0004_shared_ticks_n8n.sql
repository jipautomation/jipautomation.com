-- 0004_shared_ticks_n8n.sql — Session 4: shared ticks, the n8n writer, a linter fix.
--
-- Paste the whole file into the Supabase SQL editor and run it once. Re-runnable.
-- No password is in this file: the n8n_writer password is set by hand afterwards.
--
-- What it does
--   1. Realtime: adds public.checklist_ticks to the supabase_realtime publication, so a tick
--      made in one browser reaches every other viewer of the same client. Row-level security
--      still applies to Realtime: a subscriber only receives rows its select policy allows.
--   2. n8n writer: a login role, n8n_writer, that can do exactly one thing: call
--      app.n8n_upsert_metrics(...), which upserts one metrics_daily row for one client and day.
--      Design: one narrow SECURITY DEFINER function and no table grants at all, because
--        - the role then needs no select on clients (the function resolves the slug itself),
--          no insert/update on metrics_daily, and no policy to reason about;
--        - the column list is fixed by the function's signature, so n8n cannot write
--          created_at, updated_at or a client_id of its choosing;
--        - "run twice for the same day" is an update, not an error, by the function's
--          on conflict clause;
--        - the function lives in schema app, which the Data API does not expose, so it cannot
--          be reached through /rest/v1/rpc by anyone.
--      The role is refused on profiles, client_data, checklist_ticks and clients: it holds no
--      grant on any table in public, and the Supabase default privileges only cover anon,
--      authenticated and service_role.
--   3. Linter fix: public.rls_auto_enable() is the event-trigger function behind the project
--      setting "enable RLS on new tables automatically". It is SECURITY DEFINER and the
--      dashboard created it executable by PUBLIC, so anon and authenticated could call it via
--      /rest/v1/rpc. Execute is revoked from public, anon and authenticated. The event
--      trigger keeps working: Postgres does not check EXECUTE on a trigger function when the
--      trigger fires, only at creation, and the owner (postgres) keeps execute anyway.

-- ---------------------------------------------------------------------------
-- 1. Realtime for ticks
-- ---------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime'
                     and schemaname = 'public' and tablename = 'checklist_ticks') then
    alter publication supabase_realtime add table public.checklist_ticks;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 2. n8n writer
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'n8n_writer') then
    -- login role with no password yet: it cannot connect until one is set by hand
    create role n8n_writer login noinherit nocreatedb nocreaterole nosuperuser nobypassrls connection limit 5;
  end if;
  execute format('grant connect on database %I to n8n_writer', current_database());
end $$;
alter role n8n_writer set statement_timeout = '15s';
grant usage on schema app to n8n_writer;
-- Belt and braces: no table in public, now or later, for this role.
revoke all on all tables in schema public from n8n_writer;
revoke all on all sequences in schema public from n8n_writer;

-- Dropped first so a changed signature or return type can be re-applied; grants are re-issued below.
drop function if exists app.n8n_upsert_metrics(text, date, integer, integer, integer, numeric, jsonb, integer, numeric, integer, numeric, numeric, integer, integer, integer, integer, text);
create function app.n8n_upsert_metrics(
  _client_slug text,
  _day date,
  _docs_received integer,
  _orders_filed integer,
  _invoices_filed integer,
  _hours_upload_to_approval numeric,
  _exceptions jsonb,
  _variances_caught_count integer,
  _variances_caught_usd numeric,
  _duplicates_blocked_count integer,
  _duplicates_blocked_usd numeric,
  _tariff_freight_corrections_usd numeric,
  _fields_shown integer,
  _fields_changed integer,
  _rows_without_approval integer,
  _notices_sent integer,
  _source text default 'n8n'
)
returns table (client_slug text, day_written date, action text)
language plpgsql security definer
set search_path = ''
as $$
declare
  _cid uuid;
  _inserted boolean;
begin
  select c.id into _cid from public.clients c where c.slug = _client_slug;
  if _cid is null then
    raise exception 'n8n_upsert_metrics: no client with slug %', _client_slug using errcode = 'P0002';
  end if;
  if _day is null then
    raise exception 'n8n_upsert_metrics: day is required' using errcode = '22004';
  end if;
  if _exceptions is not null and jsonb_typeof(_exceptions) <> 'object' then
    raise exception 'n8n_upsert_metrics: exceptions must be a JSON object such as {"missing_po": 2}' using errcode = '22023';
  end if;
  insert into public.metrics_daily as m (
    client_id, day, docs_received, orders_filed, invoices_filed, hours_upload_to_approval, exceptions,
    variances_caught_count, variances_caught_usd, duplicates_blocked_count, duplicates_blocked_usd,
    tariff_freight_corrections_usd, fields_shown, fields_changed, rows_without_approval, notices_sent, source)
  values (
    _cid, _day, coalesce(_docs_received, 0), coalesce(_orders_filed, 0), coalesce(_invoices_filed, 0),
    _hours_upload_to_approval, coalesce(_exceptions, '{}'::jsonb),
    coalesce(_variances_caught_count, 0), coalesce(_variances_caught_usd, 0), coalesce(_duplicates_blocked_count, 0),
    coalesce(_duplicates_blocked_usd, 0), coalesce(_tariff_freight_corrections_usd, 0), coalesce(_fields_shown, 0),
    coalesce(_fields_changed, 0), coalesce(_rows_without_approval, 0), coalesce(_notices_sent, 0), coalesce(_source, 'n8n'))
  on conflict (client_id, day) do update set
    docs_received = excluded.docs_received, orders_filed = excluded.orders_filed, invoices_filed = excluded.invoices_filed,
    hours_upload_to_approval = excluded.hours_upload_to_approval, exceptions = excluded.exceptions,
    variances_caught_count = excluded.variances_caught_count, variances_caught_usd = excluded.variances_caught_usd,
    duplicates_blocked_count = excluded.duplicates_blocked_count, duplicates_blocked_usd = excluded.duplicates_blocked_usd,
    tariff_freight_corrections_usd = excluded.tariff_freight_corrections_usd, fields_shown = excluded.fields_shown,
    fields_changed = excluded.fields_changed, rows_without_approval = excluded.rows_without_approval,
    notices_sent = excluded.notices_sent, source = excluded.source
  returning (xmax = 0) into _inserted;
  client_slug := _client_slug; day_written := _day; action := case when _inserted then 'inserted' else 'updated' end;
  return next;
end $$;
comment on function app.n8n_upsert_metrics is 'The only thing n8n_writer may do: upsert one metrics_daily row for one client (by slug) and one day. Run twice for the same day, it updates.';
revoke all on function app.n8n_upsert_metrics(text, date, integer, integer, integer, numeric, jsonb, integer, numeric, integer, numeric, numeric, integer, integer, integer, integer, text) from public;
grant execute on function app.n8n_upsert_metrics(text, date, integer, integer, integer, numeric, jsonb, integer, numeric, integer, numeric, numeric, integer, integer, integer, integer, text) to n8n_writer;

-- ---------------------------------------------------------------------------
-- 3. Linter fix: rls_auto_enable must not be callable through the Data API
-- ---------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname = 'rls_auto_enable') then
    revoke all on function public.rls_auto_enable() from public, anon, authenticated;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Self-checks (paste after running)
-- ---------------------------------------------------------------------------
-- select tablename from pg_publication_tables where pubname = 'supabase_realtime';          -- checklist_ticks
-- select rolname, rolcanlogin, rolbypassrls from pg_roles where rolname = 'n8n_writer';     -- t, f
-- select has_table_privilege('n8n_writer', 'public.profiles', 'select');                     -- f
-- select has_function_privilege('anon', 'public.rls_auto_enable()', 'execute');              -- f
