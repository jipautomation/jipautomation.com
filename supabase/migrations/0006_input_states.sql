-- 0006_input_states.sql — shared "Inputs Needed" states and notes, per client.
--
-- Paste into the Supabase SQL editor and run once. Re-runnable.
-- Same pattern as checklist_ticks: one row per client and input item, read by everyone on that
-- client (and admins), written by the client's builders and admins only, always stamped with the
-- writer's own user id. Row-level security is on from the moment the table exists.
--
-- What the row holds: the status the builder set (open, asked, answered) and the note typed under
-- the item, which is where the answer goes. The hub import's own starting states (model
-- ken_tracker.state.items) stay the base; rows here override them item by item.

create table if not exists public.input_states (
  client_id  uuid not null references public.clients(id) on delete cascade,
  item_id    text not null,
  status     text not null default 'open' check (status in ('open', 'asked', 'answered')),
  note       text not null default '',
  set_by     uuid references auth.users(id) on delete set null,
  set_at     timestamptz not null default now(),
  primary key (client_id, item_id)
);
alter table public.input_states enable row level security;
alter table public.input_states force row level security;
comment on table public.input_states is 'Inputs Needed: status and note per client and item, shared by every viewer of that client. Builders of the client and admins write.';

-- Policies: identical in shape to checklist_ticks.
drop policy if exists inputs_select on public.input_states;
create policy inputs_select on public.input_states
  for select to authenticated
  using (client_id = app.current_client_id() or app.is_admin());
drop policy if exists inputs_insert on public.input_states;
create policy inputs_insert on public.input_states
  for insert to authenticated
  with check (app.can_tick(client_id) and set_by = auth.uid());
drop policy if exists inputs_update on public.input_states;
create policy inputs_update on public.input_states
  for update to authenticated
  using (app.can_tick(client_id))
  with check (app.can_tick(client_id) and set_by = auth.uid());
drop policy if exists inputs_delete on public.input_states;
create policy inputs_delete on public.input_states
  for delete to authenticated
  using (app.can_tick(client_id));

-- Grants as for the other tables: anon has the grant but no policy, so it sees and writes nothing.
grant select, insert, update, delete on public.input_states to authenticated, service_role, anon;

-- set_at follows every write.
create or replace function app.touch_set_at()
returns trigger language plpgsql set search_path = '' as $$
begin new.set_at := now(); return new; end $$;
revoke all on function app.touch_set_at() from public;
drop trigger if exists input_states_touch on public.input_states;
create trigger input_states_touch before insert or update on public.input_states
  for each row execute function app.touch_set_at();

-- Realtime: live updates for every viewer of the client, under the select policy above.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime'
                     and schemaname = 'public' and tablename = 'input_states') then
    alter publication supabase_realtime add table public.input_states;
  end if;
end $$;

-- Self-checks (paste after running)
-- select rowsecurity from pg_tables where schemaname = 'public' and tablename = 'input_states';   -- true
-- select tablename from pg_publication_tables where pubname = 'supabase_realtime' order by 1;    -- checklist_ticks, input_states
