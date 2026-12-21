# Workspace backend plan

Approved plan for moving the client Workspace from a static, browser-checked sign-in with an
encrypted file per client to a managed backend that can serve several clients safely.
Backend: Supabase (Postgres, Auth, Data API, Realtime). Site stays static on GitHub Pages,
no build step, no npm in the site.

Status: Sessions 1 and 2 built (schema and separation; server-checked identity on a test
page, workspace-next.html, not linked from the site). Sessions 3 to 6 to come.

## Target design, five parts

1. **Identity.** Sign-in checked on the server, password reset by email, lock, sign-in record.
   Two-factor (authenticator app, TOTP) for the admin account: included on the Free plan.
   Phone-based two-factor is a paid add-on and is not needed.
2. **Separation.** Every row carries `client_id`. Row level security returns only the signed-in
   user's client rows. Role `admin` sees all. Role `builder` is the builder's view of one client.
3. **Data.** One Postgres database: `clients`, `profiles`, `client_data`, `metrics_daily`,
   `checklist_ticks`.
4. **Keys.** No secret in the repo or the browser. The publishable key is public by design.
   n8n writes metrics through its own Postgres role.
5. **Changes.** An admin section of the Workspace edits status and settings live, with no deploy,
   and can import a hub file for a client.

## Data model

**clients**: `id`, `slug`, `name`, `short_name`, settings edited on the admin page
(`manual_minutes_per_doc`, `reviewer_minutes_per_doc`, `loaded_hourly_rate`, `build_cost`,
`monthly_run_cost`, `go_live_date`), timestamps.

**profiles**: `user_id` (auth user), `client_id` (null for a global admin), `role`
(`client` | `builder` | `admin`), `display_name`, `initials`, `locked_until`. Only admins write.
A trigger creates a row with no client for every new auth user, so a new user sees nothing
until assigned.

**client_data**: `client_id`, `seed_version`, `data` (JSONB in the same shape as today's decrypted
hub blob: `model`, `checklist`, `docs`), `imported_at`, `imported_by`.

**metrics_daily**: `client_id`, `day`, `docs_received`, `orders_filed`, `invoices_filed`,
`hours_upload_to_approval`, `exceptions` (JSONB by type), `variances_caught_count`,
`variances_caught_usd`, `duplicates_blocked_count`, `duplicates_blocked_usd`,
`tariff_freight_corrections_usd`, `fields_shown`, `fields_changed`, `rows_without_approval`,
`notices_sent`, `source`. Primary key `(client_id, day)`, so unique per client per day.

**checklist_ticks**: `client_id`, `item_id`, `done`, `ticked_by`, `ticked_at`.
Primary key `(client_id, item_id)`.

Policies: every table has RLS on and no policy for signed-out requests. Read: own client or
admin. Write: admin only, except ticks, which builders write for their own client with their
own user id. Helper functions live in schema `app` (not exposed by the Data API).

## Two projects, one rule

The dev project (`threaded-workspace-dev`) holds invented data only, and it is the only
project any agent connection (Supabase MCP) is ever scoped to. Real client data lives in a
separate live project, created at switch-over, preferably in its own Supabase organisation,
that no agent connection is authorised for. Migrations are the same SQL files, applied to
the live project by hand.

## Plan tier

Stay on Free until Legacy goes live on the new path, then move to Pro (about 25 USD a month)
for no inactivity pausing, daily backups and 7-day auth logs. While on Free: a project with
a quiet week is paused and must be restored from the dashboard (data is kept). Use the project
at least weekly during the build. TOTP two-factor, CAPTCHA, rate limits and the custom access
token hook are all available on Free. The count-based automatic lockout hook is Teams-plan
only; see Session 2.

## Build order

Each session is about an hour. "By hand" is what only you can do in a dashboard or inbox.

**Session 0. Accounts and preview hosting.** Done or in progress by hand: Supabase project
(public sign-ups off, minimum password length 12, Data API on, auto-grant and auto-RLS for
new tables), Resend account with DNS records for threadedautomation.com, repo connected to
Cloudflare Pages or Netlify for branch previews. Test: the preview host serves main.

**Session 1. Schema and separation. Built.** `supabase/migrations/0001_init.sql`,
`supabase/seed/0001_test_data.sql` (two invented clients), `supabase/seed/0002_assign_test_users.sql`,
`tools/backend-check.mjs`, `supabase/project.json` (URL and publishable key).
Test: the check script passes as a client, a builder and the admin, and the RLS query shows
`true` for every public table. By hand: run the SQL, create the four test users.

**Session 2. Identity on the server. Built** as `workspace-next.html` + `assets/ws-next.js`
(plain fetch, no library) and `supabase/migrations/0002_identity.sql`. Delivered: email and
password sign-in, session in sessionStorage, sign-out, reset request and set-new-password,
admin lock flag enforced by the access-token hook and by the helpers (a locked user gets no
token and sees no rows), TOTP enrol and challenge, admin writes require the second factor
once enrolled, admin lock/unlock panel, check script `--expect-locked`. Deferred: CAPTCHA,
custom SMTP, the sign-in audit function, lowering the rate limit. Original scope. Build: a new sign-in path in site.js behind a mode
switch (email and password via the Auth API with plain fetch, no library), "Forgot password"
and a recovery handler on workspace.html, sessionStorage so closing the tab signs out,
a migration adding the custom access token hook that refuses a token while `locked_until`
is in the future and, for admin write policies, requires the second factor (`aal2`).
Two-factor: an enrolment screen under Settings showing the QR code for an authenticator app,
and a code prompt after password for users who enrolled. Sign-in record: an admin-only
function over Supabase's auth audit table (successes with time and IP); failures are in the
Auth logs (1 day on Free, 7 on Pro). Lockout: per-IP rate limit lowered, Turnstile CAPTCHA
on the form, admin lock and unlock. Automatic count-based lock needs the Teams plan; not
planned. Test: reset email arrives and the new password works; a locked user is refused;
the admin cannot write without the second factor; the audit function lists the sign-in.
By hand: SMTP details into Auth settings; Site URL and redirect URLs for live, preview and
localhost; Turnstile keys; rate limit; enable the hook; enrol your authenticator.

**Session 3. Data path.** Build: after sign-in, site.js fetches `client_data`, ticks and
metrics, assembles the object the encrypted blob yields today, and hands it to hub.js.
The Metrics page reads `metrics_daily` and the client settings (minutes per document,
hourly rate, costs, go-live date) to compute hours returned, labour value, money protected
and net value. Data: a third invented client in the dev project, "Legacy-shaped", whose
`client_data` has every section, key and node kind the real Legacy hub has (map, lifecycle,
workflows, data model, glossary, people, checklist phases, inputs needed, gotchas, build
notes) with made-up names and numbers, built by a small generator script so the shape is
exact without copying any real content. Test: on preview, the Legacy-shaped client's
Dashboard, Metrics and every hub page render from the database with no missing section or
console error; the Demo user sees only Demo. By hand: nothing. No real Legacy data enters
the dev project at any session; the real load happens at switch-over, in the live project.

**Session 4. Shared ticks and n8n writes.** Build: a store mode in hub.js that upserts a
`checklist_ticks` row on change and subscribes to Realtime for the client's rows; a migration
creating an `n8n_writer` Postgres role with insert and update on `metrics_daily` only, and a
policy scoped to that role. Test: a tick in one browser appears in another for the same client
within seconds and not for Demo; a test n8n run inserts a row and the Metrics page shows it;
the n8n role selecting from `profiles` is refused. By hand: set the role's password in the
SQL editor (never in a file); n8n Postgres credential against the session pooler; enable
Realtime for the ticks table.

**Session 5. Admin page.** Build: an admin-only section with a client switcher, an editor
for status fields and the client settings, a user list with lock, unlock and send-reset, and
an **Import hub file** action: pick a JSON file (the composed plain hub file, or a saved
Build Hub page) and replace that client's `client_data`. The import applies the same trims
`tools/hub-compose.mjs` applies today (journey, deal documents and sources from the client
removed, document archive emptied, asks section retitled), stamps `seed_version`, and shows
a summary before writing. The trimming logic moves to a small shared module used by both
the tool and the page. Test: edit the next gate, reload the client Workspace, see it with
no deploy; import a file and see the new release; a client user gets nothing on the admin
route and every write is refused. By hand: none.

**Session 6. Switch-over.** Build: mode switch set to the new path only; the USERS table,
the encrypted file and `tools/hub-keys.mjs` removed. `tools/hub-compose.mjs` stays, so a
trimmed hub file can still be made on your machine for the import action. README updated.
Test: full live flow as client and as builder; the old encrypted file URL returns 404.
By hand: rotate every old password (the old hashes and blob stay in git history); invite
Legacy's real email; apply the migrations to the live project; import Legacy's real hub
file through the admin page, signed in to the live project. Pro plan when Legacy goes live.

## Coexistence until the new path is proven

One mode constant in site.js with three values: today's behaviour; dual (a value with an
at-sign signs in through Supabase, anything else uses the existing table and encrypted file,
untouched); Supabase only. Sessions 2 to 5 run in dual mode. Switch-over is one commit;
rollback is reverting it. Legacy signs in with an email after the switch. The old salted
hashes and encrypted blob remain in the public repository's history, so the old passwords
are rotated and the blob's contents are treated as readable by anyone who ever held them.

## Preview without touching live

GitHub Pages serves one site per repository, so previews use Cloudflare Pages or Netlify
connected to the repo with production pinned to a branch that is never pushed, so only branch
previews build. Same static files, no build step, no secret. Local checks: any static server.
The page picks its Supabase project by hostname when a second (live) project exists. Supabase
must list every preview and local URL in its redirect allowlist or reset links will not land.

## Where every key or password lives

| Item | Lives in | In the repo? |
|---|---|---|
| Project URL and publishable key | `supabase/project.json`, later site.js | Yes, by design: public, grants only what RLS allows |
| Secret key | Supabase dashboard only | No. Not used by the site, n8n or any script |
| Database owner password | Supabase dashboard, your password manager | No |
| n8n writer role password | Typed once in the SQL editor; n8n credential store; password manager | No |
| Resend SMTP key | Supabase Auth settings, Resend dashboard | No |
| Turnstile site key / secret | Site key in site.js (public); secret in Supabase Auth settings | Site key only |
| User passwords | Hashed in Supabase's auth schema | No |
| Admin's TOTP secret | Supabase's auth schema; your authenticator app | No |
| Session tokens on the test page | Browser sessionStorage under `ws-next-session`, cleared on sign-out or tab close | No |
| User sessions | Browser sessionStorage, cleared when the tab closes | No |
| Your Supabase, Cloudflare, Resend logins | Password manager with two-factor on | No |
| Old salted hashes and encrypted blob | Git history | Yes, until rotated they protect nothing new |

Guardrails: migrations never contain a password; `.env*` and Supabase CLI state are
gitignored; grep the diff for `sb_secret` and `password` before each merge. No GitHub
Actions secret is needed at any point.
