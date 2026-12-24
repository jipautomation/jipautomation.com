-- new_client.sql — create a client row. Everything else about a client (its settings, its hub
-- copy, its users' roles) is then done on the Workspace's admin page, with no SQL.
--
-- 1. Replace the slug and the name on the marked lines. The slug is the short machine name
--    the n8n metrics writer uses (lower case, letters, digits and dashes).
-- 2. pbcopy < ~/Desktop/threaded-site/supabase/setup/new_client.sql, paste into a new
--    snippet in the SQL Editor, click Run. Expect one row with the new client.
-- Re-runnable: running it again for the same slug changes nothing.

insert into public.clients (slug, name, short_name)
values (
  'client-slug',            -- <<< replace, e.g. 'legacy'
  'Client Name',            -- <<< replace, e.g. 'Legacy Barrel Services'
  'Short name'              -- <<< replace, e.g. 'Legacy' (shown in headings)
)
on conflict (slug) do nothing;

select id, slug, name, short_name, created_at from public.clients order by created_at desc limit 5;
