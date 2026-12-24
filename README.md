# threadedautomation.com

Static site on GitHub Pages (deployed from `main`), with the client Workspace backed by Supabase:
sign-in, row-level separation between clients, shared checklist ticks and input states, daily
metrics written by n8n, and an admin page for settings, status, users and hub imports.

- `docs/backend-plan.md`: the design and the build record, session by session.
- `docs/switchover-runbook.md`: the by-hand steps for a new project and for switch-over day.
- `supabase/migrations/`: the schema, in order. `supabase/setup/`: first admin and new client.
- `supabase/project.json`: project URLs and publishable keys only, chosen by host. No secrets live in this repo.
- `tools/backend-check.mjs`: proves the separation rules against a project. `tools/hub-compose.mjs`
  composes a hub file; `tools/hub-to-sql.mjs` turns one into SQL.
