# Workspace backend plan

Approved plan for moving the client Workspace from a static, browser-checked sign-in with an
encrypted file per client to a managed backend that can serve several clients safely.
Backend: Supabase (Postgres, Auth, Data API, Realtime). Site stays static on GitHub Pages,
no build step, no npm in the site.

Status: Sessions 1 to 4 built (schema and separation; server-checked identity; the data
path; shared ticks and the n8n writer, all on a test page, workspace-next.html, not linked
from the site). Sessions 5 and 6 to come.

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
once enrolled, admin lock/unlock panel, check script `--expect-locked`. Session 3 added 0003 so admin reads
are gated by the second factor as well. Deferred: CAPTCHA,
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

**Session 3. Data path. Built.** Files: `supabase/migrations/0003_admin_reads_mfa.sql`,
`supabase/seed/hubs/northwind.json` and `demo.json` (invented hub content), `supabase/seed/0004_test_hubs.sql`
(generated from them), `tools/hub-trim.mjs`, `tools/hub-to-sql.mjs`, `assets/ws-next-views.js`,
and the reworked `workspace-next.html` + `assets/ws-next.js`. `assets/hub.js` is loaded as it is.

Storage decision: one `client_data` row per client holds the whole hub document (`model`,
`checklist`, `docs`) as JSONB, plus `seed_version`, because that is exactly the object the
live `hub.js` consumes and the existing row-level security already scopes it by client. Ticks
are not inside it: `checklist_ticks` rows override the import's `done` list at load time
(`done = true` adds an item, `done = false` removes one), so an un-tick made after an import
survives the next import.

Fix carried in 0003: `app.is_admin()` now also requires `app.mfa_ok()`, so once the admin has
an authenticator every admin *read* needs an aal2 token, not only writes. A password-only
admin token sees its own profile row and nothing else. `tools/backend-check.mjs --expect-mfa-gate`
proves it.

What the test page does after sign-in: reads the profile, the client rows the policies allow
(one for a client or builder, all for the admin), then for the chosen client `client_data`,
`checklist_ticks` and `metrics_daily`, builds the hub object, hands it to `hub.js`, and renders
the same sidebar and pages as the live Workspace. Dashboard and Metrics are in
`assets/ws-next-views.js`: the live layout, with the numbers computed from `metrics_daily` and
the client's settings row (hours returned, labour value, money protected, net value, payback,
return, field accuracy, exceptions by type, four bar charts, a working period filter). The
admin has a "Viewing" picker in the top bar; the pick is kept for the tab. Builder pages
(Checklist, Gotchas, Build notes) show for the builder and admin roles only. The identity
panels from Session 2 (row counts, two-factor, user lock) moved to the Settings page.

Import tool: `node tools/hub-to-sql.mjs <slug> <hub.json> [--out file] [--seed v]` takes the
output of `tools/hub-compose.mjs` (or a saved Build Hub page), applies the same private-section
trims through `tools/hub-trim.mjs` (journey, deal documents and sources removed, document
archive emptied, asks section retitled), and writes a re-runnable SQL file that upserts the
client's `client_data` row. The default output folder, `supabase/import/`, is ignored by git so
a real file is never committed by accident. Session 5's "Import hub file" action reuses
`tools/hub-trim.mjs` in the browser.

Settled in the Session 6 preparation: `assets/hub-next.js` (the renderer the new path loads;
the live `hub.js` is untouched) reads every client-specific phrase from `model.copy` with a
neutral default: the Lifecycle nav title, eyebrow, title, lede and note, the Workflows intro,
the People role source and confirm line, the roles heading, the Glossary title and lede, the
principal's name (whose inputs get no "for X" chip) and the contact email behind "Reply by
email" (no address, no link: "Reply to your builder" instead). Northwind's invented copy block
proves the per-client path; Demo has none and shows the defaults; neither shows a word of
Legacy's. Legacy's own block, with today's live wording, is in the runbook for the real import.

Data: no real Legacy content in the dev project or in any seed file. The invented client
"Northwind Cooperage" has every section, key and node kind the real hub has; "Demo Co" is a
smaller second client. Test: the browser test signs in as the client, builder, demo and admin
users against a mock of the Auth and Data APIs and checks every page, the numbers, the tick
merge, the client picker and the aal1 gate (55 checks). By hand: run 0003 and 0004 in the
SQL editor. The real load happens at switch-over, in the live project.

**Session 4. Shared ticks and n8n writes. Built.** Files: `supabase/migrations/0004_shared_ticks_n8n.sql`,
`assets/ws-next.js` (Realtime client and the shared store), `tools/backend-check.mjs`
(`--second-user`, rpc checks).

Shared ticks: `hub.js` was written for a "db" capability (`doc(path).set` and
`doc(path).onSnapshot`) and falls back to localStorage without one. The test page now provides
that capability, per client, backed by `checklist_ticks`: a tick or un-tick becomes an upsert
of one row (`on_conflict=client_id,item_id`, `done` true or false, `ticked_by` the signed-in
user), and a Realtime subscription on `postgres_changes` for `checklist_ticks` filtered to the
client's id refetches the rows and pushes the merged list back into `hub.js`. The merge is the
Session 3 rule (import list, then rows on top). The Realtime client is about sixty lines of
plain WebSocket: join with the user's access token, heartbeat every 25 seconds, token update
on refresh, reconnect with backoff, leave on client switch or sign-out. Row-level security
applies to the subscription on the server, so a viewer only receives rows its select policy
allows; Demo never hears about Northwind. The localStorage cache `hub.js` keeps is dropped on
every mount, because every tab on the origin shares it and the database is now the source of
truth. `hub.js` is unchanged; its own saving note on the checklist page is replaced with an
honest one ("shared live", "connecting", or "live updates unavailable"). Inputs-needed states
and notes still live in the browser only.

n8n writer: a login role `n8n_writer` with no table grants at all and execute on exactly one
function, `app.n8n_upsert_metrics(slug, day, ...fifteen columns..., source)`, SECURITY
DEFINER, which resolves the slug, validates the day and the exceptions object, and upserts the
row on `(client_id, day)`. Chosen over grants plus a policy because the role then needs no
select on `clients`, the column list is fixed by the signature, a second run for the same day
is an update by construction, and schema `app` is not exposed by the Data API, so the function
cannot be reached through `/rest/v1/rpc` by anyone. The role is refused on `profiles`,
`client_data`, `checklist_ticks`, `clients` and on direct reads or writes of `metrics_daily`.
The password is set by hand in the SQL editor and lives in n8n's credential store only.

Linter fix: `public.rls_auto_enable()`, the event-trigger function behind the project setting
"enable RLS on new tables", was executable by PUBLIC, so anon and authenticated could call it
through `/rest/v1/rpc`. Execute is revoked from public, anon and authenticated. The event
trigger keeps working: Postgres checks EXECUTE on a trigger function when the trigger is
created, not when it fires, and the owner keeps execute anyway.

Proven here: the migration applied twice to a local Postgres; the n8n function as
`n8n_writer` inserted then updated the same client-day (one row, `action` inserted then
updated), refused an unknown slug and a non-object exceptions value; `has_table_privilege`
and real queries as `n8n_writer` refused every other table; anon and authenticated cannot
execute either function. In the browser, against a mock of the Auth, Data and Realtime APIs:
a builder's tick and un-tick reach an admin tab on the same client within a second, with one
debounced upsert per change, the un-tick stored as a `done=false` row; the Demo channel
received nothing; a reload with an empty localStorage shows the server's ticks; after the
server dropped every socket both tabs reconnected and ticks flowed again; an admin switching
to Demo left the Northwind channel. The check script proves a builder's tick is invisible to
the Demo user and visible to the admin, and that `rpc/rls_auto_enable` is refused signed out
and signed in (17 browser checks, 55 regression checks, all green).

Follow-up fixes after a bug sweep (same session): the workspace runs as an app shell so ticks
and live updates keep the scroll position; a locked account is signed out with the lock message
within a minute, on the next refused read, or on reload (the page asks for a fresh token and the
hook refuses it); `0005_no_self_lock.sql` adds a trigger so an admin cannot lock their own row,
and the Users panel hides that button; a password-reset link can only set a password; the
shared store writes only the items the user clicked, so two viewers changing ticks within a
second no longer undo each other; a refused write says so in the checklist note; the session
refresh retries on network errors and signs out with a plain message when refused or expired;
enrolling an authenticator re-reads the factor list first; the top bar wraps on phones. Later
in the same session: the Project Map's card no longer widens the pane on phones; keyboard focus
stays on a ticked box through re-renders; after sign-in focus lands on the page heading or the
first navigation link; and a sidebar toggle in the top bar collapses the navigation to a 56px
icon rail (icons keep their names as tooltips and accessible labels, Sign out stays in the
rail), remembered per browser, keyboard-operable, animated unless reduced motion is on, and
absent on phones where the drawer stays.

Shared Inputs Needed states and notes (same session): `supabase/migrations/0006_input_states.sql`
adds `input_states` (client_id, item_id, status open/asked/answered, note, set_by, set_at; primary
key client_id + item_id), the checklist_ticks policies verbatim (read: own client or admin; write:
`app.can_tick` and set_by = the writer), a set_at trigger, and the table in the Realtime
publication. The page's shared store backs hub.js's "hub/ken" document with it, the same way
"hub/checklist" is backed by ticks: the import's `ken_tracker.state.items` is the base, rows
override it, only the items whose select or note box the user touched are written, one Realtime
channel per client now carries both tables, and the page note reads "Statuses and notes are
shared live…" or "Your last change was not saved: …". Who may write is unchanged: hub.js draws
the status select and note box only for admins and builders; a client still sees the items and
a Reply by email link, and the database refuses a client's write anyway. While a note box is
focused hub.js skips its redraw, so a change from another viewer is drawn two seconds after
the box is left. The unused `notes.entries` store key (no page reads or writes it) stays local.
`tools/backend-check.mjs` has an "Input states" section: a second user of another client sees
no state or note, cannot write one, cannot change one, and the note is intact afterwards.

Not proven here, because this container cannot reach the project: that Supabase Realtime
accepts the publishable key on the WebSocket URL and delivers `postgres_changes` under these
policies (the page shows "live updates unavailable" with the server's reason if not); that
the shared pooler accepts the custom role `n8n_writer.<project-ref>`; and the actual n8n
Postgres node run. Each has a by-hand test below.

**Session 5. Admin page. Built.** Files: `supabase/migrations/0007_admin.sql`,
`assets/ws-next.js` (five admin panels on the Settings page), `assets/hub-trim.js` (the trim
rules as a browser module; `tools/hub-trim.mjs` now re-exports it), `workspace-next.html`,
`tools/backend-check.mjs` ("Admin routes" section).

What the admin sees, on the Settings page of the test Workspace, for the client picked in
"Viewing": a **client settings** form (name, short name, manual and reviewer minutes per
document, loaded hourly rate, build cost, monthly run cost, go-live date), validated in the page
before any request (numbers with at most two decimals, reviewer no more than manual, a real
date, name required) and saved with one PATCH on `clients`; a **status** form (now, next, waiting
on the client, waiting on the builder, "updated" text) saved through `set_client_status`, which
merges the fields into the hub copy's `model.status` and `model.meta` so the Dashboard and
Support page show them on the next load; the **users** table with each user's email, role and
client as controls (own row read-only), Lock/Unlock, and "Send reset email", which calls the
Auth recover endpoint with the publishable key (no secret) and writes a `user.reset_email`
entry to the log; **Import hub file**, which parses the chosen JSON in the browser, applies
`HubTrim.trimHub` (the same trims as `tools/hub-compose.mjs`), stamps `seed_version` when
the file has none, and shows a summary (release, updated, seed, node and checklist counts with
added and removed items, inputs-needed count, what the trims removed, how many shared ticks
and input states belong to items that no longer exist) before Confirm; and the last thirty
**admin actions**.

Database side (`0007_admin.sql`): `profiles.email`, synced from `auth.users` by trigger so the
page can show it without the Admin API; the self-lock trigger also refuses an admin's change of
their own role; `admin_actions` (at, actor, action, client_id, detail) readable by admins only,
written by SECURITY DEFINER triggers on `clients` and `profiles` (the changed columns, from and
to) and by the three functions, so a page cannot skip the record, with one narrow insert policy
for the page's reset-email entry; `client_data_previous`, one kept copy per client;
`import_client_data(client, seed_version, data)` validates the shape, moves the current copy to
`client_data_previous` and writes the new one; `restore_client_data(client)` swaps them, so a
restore is itself undoable; every function is SECURITY INVOKER, refuses with 42501 unless
`app.is_admin()`, and is not executable by anon. Nothing is written by the page until Confirm.
Status edits live inside `client_data.data`, so an import brings the file's status and a
restore brings the old one back.

Not built: **invite a new user**. Supabase's invite and create-user endpoints need the service
role key, which must never reach the browser. It would take an Edge Function (`invite-user`)
holding that key as a function secret, checking that the caller's token is an admin at aal2,
calling `auth.admin.inviteUserByEmail`, then setting the new profile's role and client. The
Free tier includes Edge Functions, so this is a one-session addition if wanted. Until then a
user is created in the dashboard (Authentication, Users, Add user) and given a role and client
in the admin page's Users table.

Proven here: the migration applied twice to a local Postgres; a role-switching SQL test shows
clients and builders see no log entry and no previous copy, touch no row with a settings or
profile update, are refused by all three functions and cannot write the log; an enrolled admin
at aal1 is refused everywhere; an admin at aal2 has every change logged with the old and new
values, cannot demote or lock their own row, and import then restore swap the two copies.
In the browser (47 checks against a mock of the Auth and Data APIs): the validation messages,
the save, the Viewing picker and Metrics assumptions following the new values after a reload;
the status edit on the admin's Dashboard at once and on a client's Dashboard and Support page
after a reload; a user changed to builder of Northwind who then opens Northwind with the
builder pages, and back; a crafted self-demotion refused with the trigger's message; lock,
unlock and the reset request; the import summary's numbers, nothing written before Confirm,
Cancel, the import, the checklist and Inputs Needed rendering with orphaned shared rows, a tick
still saving, Restore and its undo; the log; the pane keeping its scroll position through saves
with the sidebar open and collapsed; no admin panel, zero admin rows and 403 on every function
for a client and a builder; and the Demo client seeing only Demo. The check script proves the
same separation rules through the Data API. The Session 3 and 4 suites, the scroll, fix,
sidebar and input-states suites (55, 17, 19, 30, 24, 25 checks) still pass in Chromium, and
every suite, this session's included, was also run in Playwright's WebKit: all pass.
Differences seen, none a page bug: WebKit scrolls a keyboard-ticked box into view when it was
already off screen, Chromium leaves the pane alone, and nothing on screen moves in either;
WebKit reports a fetch aborted by a reload as a page error, Chromium does not; and `innerText`
of a select lists every option in Chromium but only the chosen one in WebKit (one test had
relied on that). Layout, scroll positions and timings matched.

Not proven here: the real reset email and its redirect, the real `recover` rate limit (Supabase
sends at most a few emails an hour without custom SMTP), and Safari itself as opposed to the
WebKit engine. Known limit: a client window keeps the old hub copy until its next load after
an import (no Realtime on `client_data`, by design: "on reload"). The two-admin overwrite
noted here at the time was fixed in the Session 6 preparation (Part A below).

**Session 6. Switch-over.** Status: prepared and rehearsed, not switched. Main is
unchanged and the live site keeps its old sign-in.

Part A, done first: `app.log_admin_action` now checks `app.is_admin()` itself (migration
`0008_log_guard.sql`, which also moves the three admin functions' "not found" errors from
code P0002 to P0001, so PostgREST answers 400 rather than 500); a client and a builder are
refused by the function and by the insert policy, proven by role-switching SQL and by the
check script. The client settings form sends only the fields that changed, filtered on the
row's `updated_at`, and refuses a save over a newer row with the time and a Reload form
button. The chosen import file survives a client switch and is re-summarised for the client
now picked.

The switch-over change lives on its own branch, `claude/switchover-n7lh8e`: the work branch
plus one commit that renames `workspace-next.html` to `workspace.html`, removes the USERS
table and hub decryption from `site.js` (keeping the site-wide half and the hero chart), and
removes `assets/hub/legacy.enc.json`, `assets/hub.js` and `tools/hub-keys.mjs`.
`tools/hub-compose.mjs` stays. It reaches `main` only by a merge; the cut is scripted, so the
branch is rebuilt from any later work commit. Rollback is `git revert -m 1` of the merge
commit, proven on a throwaway copy of `main`: after merge and revert the tree is identical
to `main` and the old page, its sign-in table and the encrypted file are served again.

Project choice by host: `supabase/project.json` holds a `dev` entry (real) and a `live` entry
(filled in once the live project existed; until then the page refused to run on the
placeholder with a plain message). The page reads the file at load and picks `live` only for
`threadedautomation.com` and `www.`; everywhere else (localhost, previews) it is `dev`. The
check script takes `--project dev|live`. CAPTCHA (Cloudflare Turnstile) and the mail sender
are wired behind that file and off until a site key or sender is set: with a key, the widget
is drawn under the password and the token travels with sign-in, reset and the admin's
reset-email action; without one, no outside script loads. Mail is assumed to be Resend over
custom SMTP; the runbook has the DNS records.

Clean install from empty: migrations 0001 to 0008 in order, no seed, then
`supabase/setup/first_admin.sql` (one email to replace) and `supabase/setup/new_client.sql`.
Proven on a local Postgres built from nothing but the auth stub, behind a real PostgREST 13
and an Auth stand-in that runs the project's own access-token hook: the check script passes
as the first admin and as a builder with a second user.

Rehearsed end to end on that stack, in Chromium and WebKit, from an empty database: home
page, first admin, first client, sign-in on `/workspace` with no "next" label, import through
the admin page (summary first, nothing written before Confirm), authenticator enrolment and
the code on the next sign-in, status and settings edits, user assignment from the Users table,
client and builder sign-in, a tick, a password reset by email end to end (old password
refused), a lock (signed out with the message, fresh sign-in refused by the hook), a second
client seeing nothing of the first, and a password-only admin token seeing no client rows.
The machine part takes under a minute; the by-hand part is in `docs/switchover-runbook.md`
with its own estimates (an afternoon before the day, mostly waiting on DNS; twenty minutes
plus the Pages cache on the day).

Not rehearsed: Supabase's own Auth server, Realtime (the stand-in has none, so the page's
"Connecting for live updates" note stays up), real email delivery and the DNS verification,
Turnstile's real widget, the Pages deploy and its cache, and the dashboard's click paths.
Still by hand, and only yours: everything on the live project. Pro plan when Legacy goes live.

## Coexistence until the new path is proven

As built: the old sign-in in `site.js` and the new one on the unlinked test page never
shared a line, so no mode constant was needed; the live files stayed identical to `main`
through Sessions 1 to 6. Switch-over is one merge of the switch-over branch; rollback is
reverting that merge. Legacy signs in with an email after the switch. The old salted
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
