-- 0001_test_data.sql — made-up clients and data for testing separation.
-- Paste into the SQL editor AFTER migrations/0001_init.sql. Re-runnable.
-- Nothing here is real: two invented clients, invented numbers.

insert into public.clients (slug, name, short_name, manual_minutes_per_doc, reviewer_minutes_per_doc,
                            loaded_hourly_rate, build_cost, monthly_run_cost, go_live_date)
values
  ('northwind', 'Northwind Cooperage (test)', 'Northwind', 14, 2.5, 48, 12000, 180, '2026-11-01'),
  ('demo',      'Demo Co (test)',             'Demo',      9,  1.5, 40, 8000,  120, null)
on conflict (slug) do update set name = excluded.name;

-- A small hub-shaped document per client: the same top-level keys the Workspace renders today.
insert into public.client_data (client_id, seed_version, data)
select id, '2026-12-20-test', jsonb_build_object(
  'model', jsonb_build_object(
    'meta', jsonb_build_object('client_short', short_name, 'org', name, 'release', 'T1', 'updated', '2026-12-20', 'phase', 'Phase 2 — Build'),
    'status', jsonb_build_object('next', jsonb_build_object('title', 'Test gate for ' || short_name)),
    'nodes', jsonb_build_array(
      jsonb_build_object('id', 'wf-intake', 'kind', 'workflow', 'title', 'Intake (test)', 'status', 'done'),
      jsonb_build_object('id', 'wf-review', 'kind', 'workflow', 'title', 'Review (test)', 'status', 'next')),
    'ken_tracker', jsonb_build_object('state', jsonb_build_object('items', '{}'::jsonb)),
    'docs', '[]'::jsonb),
  'checklist', jsonb_build_object(
    'sections', jsonb_build_array(
      jsonb_build_object('title', 'Foundation (test)', 'phase', 2, 'items', jsonb_build_array(
        jsonb_build_object('id', 'p2-01', 'text', 'Create the base'),
        jsonb_build_object('id', 'p2-02', 'text', 'Wire the intake')))),
    'done', '[]'::jsonb),
  'docs', '{}'::jsonb)
from public.clients where slug in ('northwind', 'demo')
on conflict (client_id) do update set data = excluded.data, seed_version = excluded.seed_version;

-- Seven days of invented metrics for Northwind, three for Demo.
insert into public.metrics_daily (client_id, day, docs_received, orders_filed, invoices_filed, hours_upload_to_approval,
  exceptions, variances_caught_count, variances_caught_usd, duplicates_blocked_count, duplicates_blocked_usd,
  tariff_freight_corrections_usd, fields_shown, fields_changed, rows_without_approval, notices_sent)
select c.id, d::date, 10 + n, 6 + (n % 3), 4 + (n % 2), 1.5 + n * 0.1,
  jsonb_build_object('price_variance', n % 2, 'missing_po', (n + 1) % 2),
  n % 2, (n % 2) * 125.50, (n % 3 = 0)::int, (n % 3 = 0)::int * 310.00,
  (n % 4 = 0)::int * 42.00, 120 + n * 3, 2 + (n % 3), 8 + n, 1
from public.clients c
cross join lateral generate_series(0, case c.slug when 'northwind' then 6 else 2 end) as g(n)
cross join lateral (select date '2026-12-13' + g.n) as t(d)
where c.slug in ('northwind', 'demo')
on conflict (client_id, day) do nothing;

-- Two ticks for Northwind, none for Demo (ticked_by left null: no user yet at seed time).
insert into public.checklist_ticks (client_id, item_id, done)
select id, x.item_id, true from public.clients, (values ('p2-01'), ('p2-02')) as x(item_id)
where slug = 'northwind'
on conflict (client_id, item_id) do nothing;
