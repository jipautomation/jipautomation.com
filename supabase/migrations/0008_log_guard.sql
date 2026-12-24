-- 0008_log_guard.sql — (1) the admin-actions logger refuses anyone but an admin.
--
-- app.log_admin_action is SECURITY DEFINER (it must write a table only admins may read) and is
-- executable by every signed-in user, because the three admin functions in 0007 run as the
-- caller and call it. Until now it relied on those callers having checked app.is_admin().
-- Schema app is not exposed by the Data API, but if it ever were, /rest/v1/rpc/log_admin_action
-- would let any user write entries. The check now lives inside the function itself.
--
-- Unchanged: the triggers on clients and profiles (app.log_row_change) insert directly, so an
-- edit made in the SQL editor is still recorded with no actor; and the page's reset-email entry
-- still goes through the insert policy on admin_actions (admin, own actor, that one action).
-- Re-runnable.

create or replace function app.log_admin_action(_action text, _client_id uuid, _detail jsonb)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  if not app.is_admin() then
    raise exception 'Admin only.' using errcode = '42501';
  end if;
  insert into public.admin_actions (actor, action, client_id, detail)
  values (auth.uid(), _action, _client_id, coalesce(_detail, '{}'::jsonb));
end $$;
revoke all on function app.log_admin_action(text, uuid, jsonb) from public, anon;
grant execute on function app.log_admin_action(text, uuid, jsonb) to authenticated, service_role;

-- Self-checks (paste after running)
-- select prosecdef from pg_proc where proname = 'log_admin_action';        -- true (definer, as before)
-- select app.log_admin_action('probe', null, '{}');                        -- in the SQL editor: ERROR "Admin only." (no admin token here)

-- ---------------------------------------------------------------------------
-- 2. Error codes. 0007 raised its "not found" errors with errcode P0002 (no_data_found).
--    PostgREST turns that into HTTP 500 ("server error"); only P0001 (raise_exception)
--    becomes HTTP 400. The messages are unchanged; the page shows them either way, but a
--    500 is wrong in the logs and the check script asserts 400. Same bodies as 0007
--    otherwise, so paste 0007 again at any time without undoing this.
-- ---------------------------------------------------------------------------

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
  if not found or cur -> 'model' is null then raise exception 'No hub is loaded for this client.' using errcode = 'P0001'; end if;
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
  if not exists (select 1 from public.clients where id = _client_id) then raise exception 'No such client.' using errcode = 'P0001'; end if;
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
  if not found then raise exception 'There is no previous copy to restore for this client.' using errcode = 'P0001'; end if;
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
