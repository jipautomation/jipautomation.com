# Switch-over runbook

The by-hand steps that take the Workspace from the old browser-side sign-in to the Supabase
backend, in order, with where to click and how to check each one. Everything that can be
rehearsed was rehearsed against a database built from empty (docs/backend-plan.md, Session 6).

Two projects, one rule. `threaded-workspace-dev` holds invented data and is the only project any
agent connection is ever scoped to. The live project holds real data; nothing automated ever
connects to it. Every step below that touches the live project is yours, by hand.

Where things live:

- The work branch `claude/determined-ride-n7lh8e`: everything built so far, with the live site
  untouched (the old `workspace.html`, `assets/site.js` and `assets/hub/legacy.enc.json` identical to `main`).
- The switch-over branch `claude/switchover-n7lh8e`: the work branch plus one commit that makes the
  database-backed page `workspace.html`, removes the old sign-in table, the encrypted hub file,
  `assets/hub.js` and `tools/hub-keys.mjs`, and keeps `tools/hub-compose.mjs`. It reaches `main`
  only when you merge it. Until then GitHub Pages serves the old site.
- `supabase/project.json`: the dev entry and the live entry, both real (URL and publishable key only;
  the live CAPTCHA site key and mail sender are still empty, steps 7 and 8).

Terminal lines assume the repo is at `~/Desktop/threaded-site` and the switch-over branch is checked out there.

---

## Part 1: before the day

Set these up ahead of time; none of them changes the live site. Each step says how to check it.

How long, from the rehearsal (the machine part of the same steps took under a minute; the
estimates below are dashboard time for a first pass, without the waiting):

| Step | Minutes |
| --- | --- |
| 1 project, organisation, plan | 15 |
| 2 auth settings and the hook | 10 |
| 3 eight SQL files and the check query | 15 |
| 4 and 5 first admin, first client | 7 |
| 6 local preview | 10 |
| 7 Resend and DNS (plus minutes to hours waiting for verification) | 20 |
| 8 Turnstile | 10 |
| 9 redirect addresses | 5 |
| 10 old passwords retired | 10 |
| 11 Legacy's sign-in emails | 5 |
| 12 live entry and the check script | 10 |
| 13 authenticator | 5 |
| 14 Legacy's hub file: compose, copy block, import, settings | 25 |
| 15 n8n credential and one test write | 15 |

About two and three-quarter hours of work: a working afternoon, with the DNS wait inside it if
step 7 is done first. Part 2, the day itself, is about twenty minutes plus the Pages cache.

### 1. The live project, in its own organisation

1. Sign in at supabase.com → top-left organisation menu → **New organization**. Name it for the
   live work (for example `Threaded Automation Live`), type Company, plan **Pro**.
   Check: the organisation menu lists the new one beside the dev organisation.
2. In that organisation → **New project**. Name `threaded-workspace-live`. Region: the one nearest
   Legacy. Database password: generate it, store it in your password manager, never in a file in
   the repo. Create and wait for "Project is ready".
3. Project Settings (gear, bottom of the left sidebar) → **General**: note the Project ID
   (the `xxxxxxxx.supabase.co` part). You need it in step 12.

The paid plan is on the live organisation only. Dev stays on Free.

### 2. Authentication settings, the same five as dev

Left sidebar **Authentication**:

1. **Sign In / Providers** → Email: *Allow new users to sign up* **off**; *Confirm email* on.
   Check: the toggle shows off after Save.
2. Same page, password section: *Minimum password length* **12**. Save.
3. **Attack Protection** is done in step 8 (CAPTCHA) once the keys exist.
4. **Hooks** (under Authentication): *Customize Access Token (JWT) Claims* → enable, Postgres
   function, schema `public`, function `custom_access_token_hook` → Save. Do this **after** step 3
   below (the function must exist first). Check: the hook shows as enabled.

Project Settings → **Data API**: Data API enabled, exposed schemas `public` only (not `app`), and the
two "new tables" switches as on dev (grant API access automatically, enable RLS automatically).

### 3. The schema, by SQL file, in order

Left sidebar **SQL Editor** → **New snippet**, paste, **Run**, for each file in this order. Expect
"Success. No rows returned" unless noted.

```bash
pbcopy < ~/Desktop/threaded-site/supabase/migrations/0001_init.sql
```
```bash
pbcopy < ~/Desktop/threaded-site/supabase/migrations/0002_identity.sql
```
```bash
pbcopy < ~/Desktop/threaded-site/supabase/migrations/0003_admin_reads_mfa.sql
```
```bash
pbcopy < ~/Desktop/threaded-site/supabase/migrations/0004_shared_ticks_n8n.sql
```
```bash
pbcopy < ~/Desktop/threaded-site/supabase/migrations/0005_no_self_lock.sql
```
```bash
pbcopy < ~/Desktop/threaded-site/supabase/migrations/0006_input_states.sql
```
```bash
pbcopy < ~/Desktop/threaded-site/supabase/migrations/0007_admin.sql
```
```bash
pbcopy < ~/Desktop/threaded-site/supabase/migrations/0008_log_guard.sql
```

No seed file. `supabase/seed/` is test data for dev only; never run any of it on the live project.

Check, in a new snippet:

```sql
select tablename, rowsecurity as rls from pg_tables where schemaname = 'public' order by 1;
select tablename from pg_publication_tables where pubname = 'supabase_realtime' order by 1;
select count(*) as profiles from public.profiles;
```

Expect 8 tables all `true`; `checklist_ticks` and `input_states` in the publication; 0 profiles.
If the publication list is empty: left sidebar **Database** → **Publications** →
`supabase_realtime` → switch on `checklist_ticks` and `input_states`.

Now enable the hook (step 2.4).

### 4. The first admin: you

1. **Authentication** → **Users** → **Add user** → *Create new user*: your current email, a
   password of 12 or more characters from your password manager, *Auto Confirm User* ticked → Create.
2. Edit the email on the marked line of `supabase/setup/first_admin.sql`, then:
   ```bash
   pbcopy < ~/Desktop/threaded-site/supabase/setup/first_admin.sql
   ```
   New snippet, paste, Run. Expect one row: your email, `admin`, `false`. An error "no user with
   email" means a typo in step 1 or 2.

### 5. The first client row

Edit the three marked lines of `supabase/setup/new_client.sql` (slug `legacy`, the full name, the
short name shown in headings), then:

```bash
pbcopy < ~/Desktop/threaded-site/supabase/setup/new_client.sql
```

New snippet, paste, Run. Expect one row with the new client. Everything else about the client
(settings, status, hub, users) is done on the Workspace's admin page, no SQL.

### 6. A local preview that talks to the live project

The page picks the live project only when served from `threadedautomation.com`. To use the live
project from your machine before the merge, make one uncommitted edit:

1. In `supabase/project.json`, add `"localhost"` to `projects.live.hosts` (do not commit this).
2. Serve the switch-over branch: `cd ~/Desktop/threaded-site && git checkout claude/switchover-n7lh8e && python3 -m http.server 8000`.
3. Open http://localhost:8000/workspace.html (Python's server needs the extension; GitHub Pages
   serves both `/workspace` and `/workspace.html`). The tag reads "Client workspace", no banner. Sign in as
   the admin from step 4. The Viewing picker shows the client from step 5 and the Dashboard says
   "Nothing here yet".
4. When done with Part 1, `git checkout -- supabase/project.json` to drop the edit.

Until step 12 is done the page refuses to run against the placeholder values, with the message
"The live entry in supabase/project.json is still a placeholder". That is step 12's check too.

### 7. The mail service (Resend) and the DNS records

Assumed provider: Resend (free tier, 3,000 emails a month, plenty for password resets).

1. resend.com → sign up → **Domains** → **Add domain**: `threadedautomation.com`, region nearest you.
2. Resend shows three or four DNS records. Add every one of them at your DNS host **as new
   records, beside the existing ones**. The names are subdomains, so they cannot collide with
   Google's records at the root:
   - `MX` for host `send` (Resend may show `send.threadedautomation.com`): value
     `feedback-smtp.<region>.amazonses.com`, priority 10.
   - `TXT` for host `send`: `v=spf1 include:amazonses.com ~all`.
   - `TXT` for host `resend._domainkey`: the long `p=...` DKIM value from the Resend page.
   - `TXT` for host `_dmarc` (optional, recommended): `v=DMARC1; p=none;` if no DMARC record exists yet.
   Never change or remove the root records: the root `MX` set (`ASPMX.L.GOOGLE.COM` and the
   other Google hosts) and the root `TXT` `v=spf1 include:_spf.google.com ~all`. If a `_dmarc`
   record already exists, leave it.
   Check: Resend → Domains shows **Verified** (minutes to a few hours). Google mail keeps working:
   send yourself a test email.
3. Resend → **API Keys** → **Create**: name `supabase-smtp`, permission *Sending access*, domain
   `threadedautomation.com`. Copy it once into your password manager.
4. Supabase live project → Project Settings → **Authentication** → **SMTP Settings** → *Enable Custom
   SMTP*: sender email `workspace@threadedautomation.com` (any address on the domain; it need not
   exist as a mailbox), sender name `Threaded Automation Workspace`, host `smtp.resend.com`, port
   `465`, username `resend`, password = the API key. Save.
5. **Authentication** → **Rate Limits**: emails per hour, raise from the default to `30`.
6. **Authentication** → **Email Templates** → *Reset Password*: subject `Set a new Workspace password`;
   body may stay as shipped (it carries `{{ .ConfirmationURL }}`), or shorter:
   `<p>Someone asked to set a new password for your Threaded Automation Workspace. If that was you, <a href="{{ .ConfirmationURL }}">set it here</a>. The link works once.</p>`
7. Put the sender into `supabase/project.json` → `projects.live.mail.from` (step 12 commits it).
   Check, from the local preview (step 6) once step 12 is done: *Forgot your password?* with your
   own address; the email arrives from the sender above within a minute; the link lands on the
   preview's set-password form.

### 8. CAPTCHA (Cloudflare Turnstile)

Assumed provider: Cloudflare Turnstile (free; the only CAPTCHA Supabase Auth supports besides hCaptcha).

1. dash.cloudflare.com → **Turnstile** → **Add widget**: name `Workspace sign-in`; hostnames
   `threadedautomation.com`, `www.threadedautomation.com`, `localhost`; widget mode *Managed*. Create.
   It shows a **Site Key** (public) and a **Secret Key** (private).
2. Site key → `supabase/project.json` → `projects.live.captcha.site_key` (step 12 commits it; it is
   public by design and belongs in the repo). Secret key → your password manager.
3. Supabase live project → **Authentication** → **Attack Protection** → *Enable Captcha protection*:
   provider Turnstile, secret key → Save.
   Order matters: do step 12 (the site key in the file) **before** this one, or every sign-in on the
   preview fails with "captcha verification process failed" until the key is there.
   Check: the local preview's sign-in form shows the Turnstile box under the password and signs in.

The page loads `challenges.cloudflare.com/turnstile/v0/api.js` only when a site key is set. That
is the one outside script the Workspace loads; with no site key, none.

### 9. Redirect addresses

**Authentication** → **URL Configuration**:

- Site URL: `https://threadedautomation.com/workspace`
- Redirect URLs, one per line: `https://threadedautomation.com/workspace*`,
  `https://www.threadedautomation.com/workspace*`, `http://localhost:8000/workspace*`.

The page asks for the reset link to come back to the address it was opened from, so the `*`
covers both `/workspace` and `/workspace.html` (Supabase matches these entries as patterns).

Check: a reset email requested from the preview lands on `localhost:8000/workspace.html#…type=recovery`.

### 10. Every old password is retired

The old sign-in kept salted PBKDF2 hashes in `assets/site.js`, and the encrypted hub file sat
beside them. Both are in the public repository's history for good, even after the merge removes
them from `main`. Treat every password that was ever in that table as known, and the old hub
content as readable by anyone who had or guesses one of those passwords.

- Nobody gets an old password back. Every user (you included) gets a new account in step 11 and
  chooses a new password through the reset email. Never type an old one into the new sign-in.
- If any of those passwords was reused anywhere else (email, Supabase, GitHub, Cloudflare, Resend),
  change it there too.
- The dev project's four test users and the n8n writer password are unaffected; they were never in
  the repo.

### 11. Legacy's real sign-in emails

1. Ask Legacy for the list: each person's name, email, and whether they are a client reader or a
   builder (builders tick the checklist and set input states; clients read). Expect Ken and
   Melanie at least.
2. For each: **Authentication** → **Users** → **Add user** → *Create new user*: the email, a long
   random password from your password manager (they never learn it), *Auto Confirm User* ticked.
3. On the local preview's admin page (Settings, Users table): set each one's role and client
   (Legacy) → Save. Check: the table shows the role; the actions log shows `user.update`.
4. Do **not** send the reset emails yet: the link lands on `/workspace`, which is still the old page
   until the merge. That is Part 2, step 6.

### 12. The live entry in `supabase/project.json`

Done: the live URL and publishable key are in the file on both branches, and the page picks them
on `threadedautomation.com` and `www.`. Two values are still empty and come later: `captcha.site_key`
(step 8) and `mail.from` (step 7). When you have them, edit `projects.live` on the work branch and
commit; the switch-over branch is rebuilt from it:

```bash
cd ~/Desktop/threaded-site && git checkout claude/determined-ride-n7lh8e && git add supabase/project.json && git commit -m "Live project: CAPTCHA site key, mail sender" && git push
```

Check: the local preview (step 6) signs in against the live project. And the check script against
the live project, with your admin password and your authenticator code when prompted:

```bash
node tools/backend-check.mjs YOUR.EMAIL@EXAMPLE.COM --project live
```

Expect "Project live at https://pbcmxqvtlzuqfknabpdd.supabase.co" and "All checks passed". It creates
and deletes one probe client and writes nothing else.

### 13. Your authenticator

On the local preview, signed in as admin: Settings → *Enrol an authenticator* → scan the QR with
your authenticator app → enter the code → "Enrolled on …". From then on every admin read and write
needs the code at each sign-in. Keep the recovery route in mind: if you lose the app, the SQL
editor can delete the factor (`delete from auth.mfa_factors where user_id = '<your user id>'`).

### 14. Legacy's real hub file

1. Keep Legacy's source files outside the repo, say in `~/Desktop/legacy-hub/`: `hub_model.json`,
   `checklist_data.json`, and `legacy-copy.json` from step 2. Compose from there, writing the
   result there too, so nothing of Legacy's ever sits in the repo:

```bash
cd ~/Desktop/threaded-site && node tools/hub-compose.mjs legacy ~/Desktop/legacy-hub/hub_model.json ~/Desktop/legacy-hub/checklist_data.json --copy ~/Desktop/legacy-hub/legacy-copy.json --out ~/Desktop/legacy-hub/legacy-hub.json
```

   Add `--done ~/Desktop/legacy-hub/ticks.json` if you have the hub's live ticks (`{"done":[...]}`),
   and `--seed <version>` to name the seed yourself (default: today's date and the release). The
   private sections are trimmed on the way; the admin page trims again on import. Check: the
   command prints "Wrote …/legacy-hub.json — <release> …", and `git status` shows nothing new.
2. `legacy-copy.json` is the wording the live page shows today, so it keeps showing for Legacy.
   These are the exact strings from today's `assets/hub.js`, with the contact address set to the
   current mailbox. Save this as the whole file:

```json
{
  "lifecycle_nav": "Deal Lifecycle",
  "lifecycle_eyebrow": "Deal lifecycle",
  "lifecycle_title": "From sales order to funded — Ken's stages, Legacy's documents",
  "lifecycle_lede": "The STATUS column in Ken's SharePoint list was never about delivery. It is the deal moving through lender approval, client signature and funding. Each stage has a document Legacy sends and a workflow that will produce it.",
  "lifecycle_note_title": "Two lifecycles, not one",
  "lifecycle_note": "The deal moves RFLA → NOLA → PRE-FUNDING → InFunding → FINAL and lives on lease_master. Each order under it has its own document flags — CTAN sent, FCBR sent, PRE-COMMENCE — and its own delivery status, on sales_order_header. Ken's TYPE (NEW, CR-1…CR-4, A2A, Cancel & Rollover, NEW + LEASEBACK) describes the deal and is kept as his single list.",
  "workflows_lede": "Hub-and-spoke: focused workflows call shared services instead of duplicating logic. Nothing writes to a business table without WF-08 saying yes; nothing fails without WF-09 or WF-00 leaving a row.",
  "people_roles": "the roles from Ken's SOP matrix that the gates and alerts are routed to",
  "people_confirm": "The name-to-role mapping is Ken's to confirm.",
  "roles_title": "Roles in Ken's SOP matrix",
  "glossary_title": "Ken's words, and the system's",
  "glossary_lede": "Definitions from the Sep 20 call and Melanie's documents first; the build's own terms after.",
  "principal": "Ken",
  "contact_email": "threadedautomation@gmail.com"
}
```

   The note is plain text now (the old page had two links in it, which the copy block does not carry).
   The same block pasted into `hub_model.json` as a top-level `"copy"` key works too; `--copy` wins
   where both name a key.
3. On the local preview's admin page, Viewing = Legacy: Settings → **Import hub file** → choose
   `~/Desktop/legacy-hub/legacy-hub.json` → read the summary (release, counts, what was trimmed) →
   **Confirm import**.
   Check: the Dashboard and the Build Hub pages show Legacy's content; Deal Lifecycle, People and
   Glossary read as they do on the live site today; Inputs Needed's "Reply by email" goes to your
   current mailbox.
4. Settings → Client settings: minutes per document, rates, build cost, run cost, go-live date.
   Settings → Dashboard status: what is happening now, next gate, waiting on whom.
5. Nothing from this step ever goes near the dev project. The composed file stays in the private
   folder. (If you prefer SQL to the admin page, `tools/hub-to-sql.mjs legacy ~/Desktop/legacy-hub/legacy-hub.json`
   writes into `supabase/import/`, which git ignores.)

### 15. n8n

n8n keeps writing to the dev project until the day. For live: in the live SQL editor set the
writer's password (`alter role n8n_writer with password '…'` from your password manager), then in
n8n add a second Postgres credential for the live pooler (Project Settings → Database → Connection
pooler, *Session* mode: host, port 5432, database `postgres`, user `n8n_writer.<project id>`, SSL
on) and leave it unused until Part 2, step 7.

---

## Part 2: switch-over day

In order. Steps 1 to 5 take about twenty minutes; the Pages cache adds up to ten.

1. **Last preview against live.** Local preview (Part 1, step 6, with `localhost` in the live hosts,
   uncommitted): sign in as admin with the code, see Legacy's hub and settings; sign in as one of the
   Legacy users with their temporary password in a private window, see Legacy's dashboard and no
   admin page. Then `git checkout -- supabase/project.json`.
2. **Check the switch-over branch is what will go live.** `git status` clean; `git log --oneline -3`
   shows the switch-over commit on top; `grep -c USERS= assets/site.js` prints 0;
   `ls assets/hub` says no such directory.
3. **Merge.** On GitHub: *Compare & pull request* from `claude/switchover-n7lh8e` into `main` → *Merge
   pull request* → *Confirm merge*. Or in the terminal:
   ```bash
   cd ~/Desktop/threaded-site && git checkout main && git pull && git merge --no-ff claude/switchover-n7lh8e && git push
   ```
   Note the merge commit's id (`git log --oneline -1`): it is what the rollback reverts.
4. **Wait for Pages.** Repo → *Actions* (or *Settings → Pages*): the deploy finishes in one to three
   minutes. Pages caches for up to ten minutes, so a browser may get the old page for that long.
5. **Verify live**, in a private window: https://threadedautomation.com/workspace → the tag reads
   "Client workspace", no yellow banner; sign in as admin → code → Legacy's hub.
   https://threadedautomation.com/assets/hub/legacy.enc.json → 404.
   View source of https://threadedautomation.com/assets/site.js → no `USERS=`.
   The home page still works (theme toggle, Workspace button).
6. **Send the reset emails.** Admin page → Users → *Send reset email* for each Legacy user. Tell them
   the email is coming, that the link works once, and that the old password is gone.
7. **Point n8n at live.** Switch the metrics workflow's credential to the live pooler credential
   (Part 1, step 15). Run it once; the Metrics page shows the day's row.
8. **Done.** Dev stays as it is for the next build sessions; nothing automated touches live.

### Rollback, one step

If anything is wrong after the merge, put the old site back:

```bash
cd ~/Desktop/threaded-site && git checkout main && git pull && git revert --no-edit -m 1 <merge commit id> && git push
```

Pages redeploys the old `workspace.html`, `assets/site.js` with its sign-in table, and the encrypted
hub file, all exactly as before the merge, within a few minutes (plus the ten-minute cache). The
old passwords work again because they are back in the file; the live Supabase project is untouched
and keeps everything you set up, so the next attempt is just the merge again (a new pull request,
or `git revert` of the revert). Rehearsed on a local copy of `main`: merge, revert, tree identical
to `main` before the switch-over.

Rolling back after users have set new passwords (step 6) means they go back to the old ones, so
decide within the day.

---

## What is proven, and what is not

Rehearsed end to end on a database built from empty, a real PostgREST and an Auth stand-in that
runs the project's own access-token hook, in Chromium and WebKit: migrations in order, first admin,
first client, sign-in on `/workspace`, import through the admin page, authenticator enrolment and
challenge, status and settings edits, user assignment, client and builder sign-in, a tick, a
password reset by email, a lock, a second client seeing nothing of the first, and the check script.

Not rehearsed, because they need the real services: Supabase's own Auth server, Realtime, the
Resend DNS verification and real email delivery, Turnstile's real widget, the Pages deploy and its
cache, and the dashboard's click paths, which move with Supabase's releases. Each step above says
what to check so that any of these is caught on the day.
