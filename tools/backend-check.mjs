#!/usr/bin/env node
/* Check the Workspace backend's separation rules against the live Supabase project.

   No dependencies: plain fetch against the Auth and Data APIs, Node 18 or later.
   Reads the project URL and publishable key from supabase/project.json.

   Usage:
     node tools/backend-check.mjs <email> [--project dev|live] [--other-client <slug>] [--second-user <email>] [--expect-locked]
   --project picks the entry of supabase/project.json to test (default dev). SUPABASE_URL and
   SUPABASE_PUBLISHABLE_KEY in the environment override it.
   The password is prompted (or read from CHECK_PASS). It is never written anywhere.
   --second-user <email>: after the first user's tick probe, signs in as this second user (password
   prompted, or CHECK_PASS2) and proves the first user's tick is invisible to them. Meant for
   a builder as the first user and a user of another client as the second.
   If the user has an authenticator enrolled, the 6-digit code is prompted (or CHECK_TOTP).
   --expect-locked: the user's profiles.locked is true, so sign-in must be refused with
   the lock message and nothing else runs.
   --expect-mfa-gate: an admin with an authenticator enrolled, signed in with the password
   only (the challenge is skipped): must see nothing but their own profile row and be
   refused every write, proving a stolen password alone reads no client data.

   What it proves, for the signed-in user:
     signed out   every table answers with zero rows, and a write is refused
     profiles     exactly their own row (admins: every row)
     clients      exactly their own client (admins: every client)
     data tables  every row carries their own client id (admins: all clients)
     escalation   changing their own role is refused; creating a client is refused
     ticks        client role refused; builder and admin allowed for their client only
     --other-client <slug>  that client is invisible to a non-admin and visible to an admin
     --expect-locked        a locked user is refused at sign-in (the access-token hook)
     --expect-mfa-gate      an enrolled admin at aal1 sees zero rows (reads need the second factor)
     rpc                    nobody can call public.rls_auto_enable through /rest/v1/rpc (signed out or in)
     --second-user <email>  a tick by the first user (a builder) is not visible to the second user
   Exit code 0 when every check passes, 1 otherwise. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import readline from "node:readline";
import { randomUUID } from "node:crypto";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const cfg = JSON.parse(readFileSync(join(ROOT, "supabase/project.json"), "utf8"));
const projectArg = (() => { const i = process.argv.indexOf("--project"); return i > 0 ? process.argv[i + 1] : "dev"; })();
const proj = (cfg.projects || {})[projectArg] || (cfg.projects ? null : cfg);
if (!proj) { console.error("supabase/project.json has no project named '" + projectArg + "' (use --project dev or --project live)"); process.exit(2); }
const URL_ = (process.env.SUPABASE_URL || proj.url || "").replace(/\/$/, "");
const KEY = process.env.SUPABASE_PUBLISHABLE_KEY || proj.publishable_key || "";
if (/PLACEHOLDER|GOES[-_]HERE|LIVE-PROJECT-REF/i.test(URL_ + " " + KEY)) { console.error("The '" + projectArg + "' entry in supabase/project.json is still a placeholder; fill in its URL and publishable key first."); process.exit(2); }
const TABLES = ["clients", "profiles", "client_data", "metrics_daily", "checklist_ticks", "input_states", "admin_actions", "client_data_previous"];
const ADMIN_FUNCS = [["set_client_status", { _client_id: "00000000-0000-0000-0000-000000000000", _status: {} }], ["import_client_data", { _client_id: "00000000-0000-0000-0000-000000000000", _seed_version: "probe", _data: { model: {}, checklist: {} } }], ["restore_client_data", { _client_id: "00000000-0000-0000-0000-000000000000" }]];

const args = process.argv.slice(2), opt = {};
const FLAGS = new Set(["expect-locked", "expect-mfa-gate"]);
for (let i = args.length - 1; i >= 0; i--) if (args[i].startsWith("--")) { const k = args[i].slice(2); if (FLAGS.has(k)) { opt[k] = true; args.splice(i, 1); } else { opt[k] = args[i + 1]; args.splice(i, 2); } }
const email = args[0];
const expectLocked = "expect-locked" in opt, expectMfaGate = "expect-mfa-gate" in opt;
if (!email || !email.includes("@")) { console.error("usage: node tools/backend-check.mjs <email> [--other-client <slug>] [--second-user <email>] [--expect-locked]"); process.exit(2); }

let fails = 0;
const pass = m => console.log("  PASS  " + m);
const fail = m => { fails++; console.log("  FAIL  " + m); };
const check = (ok, m) => (ok ? pass(m) : fail(m));

function ask(label, envName) {
  if (process.env[envName]) return Promise.resolve(process.env[envName]);
  return new Promise(resolve => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr, terminal: true });
    const out = rl.output, write = out.write.bind(out); let muted = false;
    out.write = (s, ...r) => write(muted ? "" : s, ...r);
    rl.question(label + ": ", v => { muted = false; write("\n"); rl.close(); resolve(v); });
    muted = true;
  });
}

async function api(path, { method = "GET", token = null, body = null, prefer = null } = {}) {
  const headers = { apikey: KEY, Authorization: "Bearer " + (token || KEY), "Content-Type": "application/json" };
  if (prefer) headers.Prefer = prefer;
  const res = await fetch(URL_ + path, { method, headers, body: body ? JSON.stringify(body) : null });
  const text = await res.text();
  let json = null; try { json = text ? JSON.parse(text) : null; } catch (e) { }
  return { status: res.status, ok: res.ok, json, text };
}
const rest = (table, q = "", o = {}) => api("/rest/v1/" + table + (q ? "?" + q : ""), o);
const refused = r => r.status === 401 || r.status === 403;
const rows = r => (Array.isArray(r.json) ? r.json : []);

const errText = r => (r.json && (r.json.msg || r.json.message || r.json.error_description || (r.json.error && r.json.error.message) || r.json.error)) || r.text;
const claimsOf = tok => { try { return JSON.parse(Buffer.from(tok.split(".")[1], "base64url").toString()); } catch (e) { return {}; } };
async function signIn(em, pw) {
  const r = await api("/auth/v1/token?grant_type=password", { method: "POST", body: { email: em, password: pw } });
  if (!r.ok) { const e = new Error("sign-in failed (" + r.status + "): " + errText(r)); e.status = r.status; e.text = String(errText(r)); throw e; }
  return { token: r.json.access_token, userId: r.json.user && r.json.user.id };
}
/* If the user has a verified authenticator and the token is still aal1, run the challenge. */
async function secondFactor(me) {
  const u = await api("/auth/v1/user", { token: me.token });
  const verified = ((u.json && u.json.factors) || []).filter(f => f.status === "verified" && f.factor_type === "totp");
  if (!verified.length || (claimsOf(me.token).aal || "aal1") === "aal2") return me;
  const code = await ask("6-digit code from the authenticator for " + email, "CHECK_TOTP");
  const c = await api("/auth/v1/factors/" + verified[0].id + "/challenge", { method: "POST", token: me.token, body: {} });
  if (!c.ok) throw new Error("challenge failed: " + errText(c));
  const v = await api("/auth/v1/factors/" + verified[0].id + "/verify", { method: "POST", token: me.token, body: { challenge_id: c.json.id, code } });
  if (!v.ok) throw new Error("verify failed: " + errText(v));
  pass("second factor verified (token now " + (claimsOf(v.json.access_token).aal || "?") + ")");
  return { token: v.json.access_token, userId: me.userId };
}

console.log("Project " + projectArg + " at " + URL_);

/* 1. Signed out */
console.log("\nSigned out (publishable key only)");
for (const t of TABLES) {
  const r = await rest(t, "select=*&limit=5");
  check(r.ok && rows(r).length === 0, t + ": " + (r.ok ? rows(r).length + " rows" : "HTTP " + r.status));
}
{
  const r = await rest("checklist_ticks", "", { method: "POST", body: { client_id: randomUUID(), item_id: "probe" }, prefer: "return=representation" });
  check(refused(r), "write refused (HTTP " + r.status + ")");
}
/* The event-trigger function behind "RLS on new tables": SECURITY DEFINER, so nobody may call it through the API. */
const rpcRefused = r => r.status === 401 || r.status === 403 || r.status === 404;
for (const [fn, args] of ADMIN_FUNCS) { const r = await api("/rest/v1/rpc/" + fn, { method: "POST", body: args }); check(rpcRefused(r), "rpc/" + fn + " refused when signed out (HTTP " + r.status + (rpcRefused(r) ? "" : ": run migration 0007") + ")"); }
{
  const r = await api("/rest/v1/rpc/rls_auto_enable", { method: "POST", body: {} });
  check(rpcRefused(r), "rpc/rls_auto_enable refused when signed out (HTTP " + r.status + (rpcRefused(r) ? "" : ": run migration 0004") + ")");
}

/* 2. Signed in */
const pw = await ask("Password for " + email, "CHECK_PASS");
let me;
if (expectLocked) {
  console.log("\nLocked user " + email);
  try { me = await signIn(email, pw); fail("sign-in succeeded although the user is locked: is the access-token hook enabled in Authentication > Hooks?"); await api("/auth/v1/logout", { method: "POST", token: me.token }).catch(() => { }); }
  catch (e) { check(e.status >= 400 && e.status < 500 && /locked/i.test(e.text || ""), "sign-in refused with the lock message (" + e.message + ")"); }
  console.log("\n" + (fails ? fails + " check(s) FAILED" : "All checks passed")); process.exit(fails ? 1 : 0);
}
if (expectMfaGate) {
  console.log("\nEnrolled admin, password only (no second factor) " + email);
  try { me = await signIn(email, pw); } catch (e) { console.error("\n" + e.message); process.exit(1); }
  const u = await api("/auth/v1/user", { token: me.token });
  const verified = ((u.json && u.json.factors) || []).filter(f => f.status === "verified");
  check(verified.length > 0, "user has a verified authenticator (" + verified.length + ")");
  check((claimsOf(me.token).aal || "aal1") === "aal1", "token is aal1");
  const prof = rows(await rest("profiles", "select=*", { token: me.token }));
  check(prof.length === 1 && prof[0].user_id === me.userId && prof[0].role === "admin", "sees only own profile row, role admin (" + prof.length + " rows)");
  for (const [fn, args] of ADMIN_FUNCS) { const r = await api("/rest/v1/rpc/" + fn, { method: "POST", token: me.token, body: args }); check(rpcRefused(r), "rpc/" + fn + " refused at aal1 (HTTP " + r.status + ")"); }
  for (const t of ["clients", "client_data", "metrics_daily", "checklist_ticks", "input_states", "admin_actions", "client_data_previous"]) { const r = await rest(t, "select=*&limit=5", { token: me.token }); check(r.ok && rows(r).length === 0, t + ": " + (r.ok ? rows(r).length + " rows" : "HTTP " + r.status)); }
  const ins = await rest("clients", "", { method: "POST", token: me.token, body: { slug: "probe-" + randomUUID().slice(0, 8), name: "probe" }, prefer: "return=representation" });
  check(refused(ins), "creating a client refused at aal1 (HTTP " + ins.status + ")");
  const up = await rest("profiles", "user_id=eq." + me.userId, { method: "PATCH", token: me.token, body: { display_name: "probe" }, prefer: "return=representation" });
  check(refused(up) || rows(up).length === 0, "editing a profile refused at aal1 (HTTP " + up.status + ")");
  await api("/auth/v1/logout", { method: "POST", token: me.token }).catch(() => { });
  console.log("\n" + (fails ? fails + " check(s) FAILED" : "All checks passed")); process.exit(fails ? 1 : 0);
}
try { me = await signIn(email, pw); me = await secondFactor(me); } catch (e) { console.error("\n" + e.message); process.exit(1); }
const T = me.token;
{ const c = claimsOf(T);
  check(typeof c.user_role === "string", "token carries the hook's user_role claim (" + (c.user_role || "missing: enable the hook") + ")");
  check(!("client_id" in c) || typeof c.client_id === "string", "token's client_id claim is " + ("client_id" in c ? "a string" : "absent (no client)") + ", never null"); }
console.log("\nSigned in as " + email + " (token " + (claimsOf(T).aal || "aal1") + (typeof claimsOf(T).user_role === "string" ? ", hook claim user_role=" + claimsOf(T).user_role : ", no hook claim: hook not enabled") + ")");

{
  const r = await api("/rest/v1/rpc/rls_auto_enable", { method: "POST", token: T, body: {} });
  check(rpcRefused(r), "rpc/rls_auto_enable refused when signed in (HTTP " + r.status + ")");
}
const prof = await rest("profiles", "select=*", { token: T });
const mine = rows(prof).find(p => p.user_id === me.userId);
check(!!mine, "own profile row visible");
if (!mine) { console.log("\nCannot continue without a profile row. Did the migration's trigger run, and did you run seed/0002?"); process.exit(1); }
const role = mine.role, clientId = mine.client_id, admin = role === "admin";
console.log("  role " + role + ", client " + (clientId || "(none)") + (mine.locked ? ", LOCKED" : ""));
if (admin) check(rows(prof).length >= 1, "admin sees " + rows(prof).length + " profile rows");
else check(rows(prof).length === 1, "non-admin sees exactly one profile row (" + rows(prof).length + ")");

const cl = await rest("clients", "select=id,slug,name", { token: T });
if (admin) check(rows(cl).length >= 1, "admin sees " + rows(cl).length + " clients: " + rows(cl).map(c => c.slug).join(", "));
else if (!clientId) check(rows(cl).length === 0, "user with no client sees no clients (" + rows(cl).length + ")");
else check(rows(cl).length === 1 && rows(cl)[0].id === clientId, "sees exactly own client (" + rows(cl).map(c => c.slug).join(", ") + ")");

for (const t of ["client_data", "metrics_daily", "checklist_ticks", "input_states"]) {
  const r = await rest(t, "select=client_id", { token: T });
  const ids = [...new Set(rows(r).map(x => x.client_id))];
  if (admin) pass(t + ": " + rows(r).length + " rows across " + ids.length + " client(s)");
  else check(r.ok && ids.every(id => id === clientId), t + ": " + rows(r).length + " rows, " + (ids.every(id => id === clientId) ? "all own client" : "FOREIGN CLIENT ROWS: " + ids.join(",")));
}

/* 3. Escalation */
console.log("\nEscalation");
if (!admin) {
  const up = await rest("profiles", "user_id=eq." + me.userId, { method: "PATCH", token: T, body: { role: "admin" }, prefer: "return=representation" });
  const after = rows(await rest("profiles", "select=role&user_id=eq." + me.userId, { token: T }))[0];
  check((refused(up) || rows(up).length === 0) && after && after.role === role, "own role change refused (HTTP " + up.status + ", role still " + (after && after.role) + ")");
  const mv = await rest("profiles", "user_id=eq." + me.userId, { method: "PATCH", token: T, body: { client_id: randomUUID() }, prefer: "return=representation" });
  check(refused(mv) || rows(mv).length === 0, "own client change refused (HTTP " + mv.status + ")");
}
{
  const slug = "probe-" + randomUUID().slice(0, 8);
  const ins = await rest("clients", "", { method: "POST", token: T, body: { slug, name: "probe" }, prefer: "return=representation" });
  if (admin) {
    check(ins.status === 201, "admin can create a client (HTTP " + ins.status + ")");
    const del = await rest("clients", "slug=eq." + slug, { method: "DELETE", token: T, prefer: "return=representation" });
    check(del.ok && rows(del).length === 1, "admin can delete it again (HTTP " + del.status + ")");
  } else check(refused(ins), "creating a client refused (HTTP " + ins.status + ")");
}

/* 4. Ticks */
console.log("\nTicks");
const canTick = admin || role === "builder";
if (clientId) {
  const item = "check-script-probe";
  const ins = await rest("checklist_ticks", "", { method: "POST", token: T, body: { client_id: clientId, item_id: item, ticked_by: me.userId }, prefer: "return=representation" });
  if (canTick) {
    check(ins.status === 201, role + " can tick own client (HTTP " + ins.status + ")");
    if (opt["second-user"]) {
      const em2 = String(opt["second-user"]).toLowerCase();
      console.log("\n  Second user " + em2 + " looks for that tick");
      const pw2 = await ask("Password for " + em2, "CHECK_PASS2");
      try {
        let me2 = await signIn(em2, pw2); me2 = await secondFactor(me2);
        const seen = await rest("checklist_ticks", "select=client_id,item_id&item_id=eq." + item, { token: me2.token });
        const mine2 = rows(await rest("profiles", "select=user_id,role,client_id", { token: me2.token })).find(p => p.user_id === me2.userId) || {};
        const same = mine2.client_id === clientId, admin2 = mine2.role === "admin";
        if (same || admin2) check(seen.ok && rows(seen).length === 1, em2 + " is " + (admin2 ? "an admin" : "on the same client") + " and sees the tick (" + rows(seen).length + ")");
        else check(seen.ok && rows(seen).length === 0, em2 + " (" + (mine2.role || "?") + " of another client) does not see the tick (" + rows(seen).length + " rows)");
        const all2 = rows(await rest("checklist_ticks", "select=client_id", { token: me2.token }));
        if (!same && !admin2) check(all2.every(r => r.client_id !== clientId), em2 + " sees no " + role + "'s-client ticks at all (" + all2.length + " rows, none for that client)");
        await api("/auth/v1/logout", { method: "POST", token: me2.token }).catch(() => { });
      } catch (e) { fail("second user could not sign in: " + e.message); }
    }
    const del = await rest("checklist_ticks", "client_id=eq." + clientId + "&item_id=eq." + item, { method: "DELETE", token: T, prefer: "return=representation" });
    check(del.ok && rows(del).length === 1, role + " can remove the probe tick (HTTP " + del.status + ")");
    const spoof = await rest("checklist_ticks", "", { method: "POST", token: T, body: { client_id: clientId, item_id: item + "-2", ticked_by: randomUUID() }, prefer: "return=representation" });
    check(refused(spoof), "tick stamped with another user id refused (HTTP " + spoof.status + ")");
  } else check(refused(ins), role + " cannot tick (HTTP " + ins.status + ")");
}
if (!admin) {
  const r = await rest("checklist_ticks", "", { method: "POST", token: T, body: { client_id: randomUUID(), item_id: "foreign", ticked_by: me.userId }, prefer: "return=representation" });
  check(refused(r), "tick for another client refused (HTTP " + r.status + ")");
} else if (clientId === null && rows(cl).length) {
  const other = rows(cl)[0].id;
  const r = await rest("checklist_ticks", "", { method: "POST", token: T, body: { client_id: other, item_id: "check-script-probe", ticked_by: me.userId }, prefer: "return=representation" });
  check(r.status === 201, "admin can tick any client (HTTP " + r.status + ")");
  await rest("checklist_ticks", "client_id=eq." + other + "&item_id=eq.check-script-probe", { method: "DELETE", token: T });
}

/* 5. Another client by name */
/* 5. Inputs Needed states and notes: same rules as ticks */
console.log("\nInput states");
if (clientId) {
  const item = "check-script-probe";
  const ins = await rest("input_states", "", { method: "POST", token: T, body: { client_id: clientId, item_id: item, status: "asked", note: "probe note", set_by: me.userId }, prefer: "return=representation" });
  if (canTick) {
    check(ins.status === 201, role + " can set a state and note for own client (HTTP " + ins.status + ")");
    const up = await rest("input_states", "client_id=eq." + clientId + "&item_id=eq." + item, { method: "PATCH", token: T, body: { status: "answered", note: "probe answered" }, prefer: "return=representation" });
    check(up.ok && rows(up).length === 1 && rows(up)[0].status === "answered", role + " can change it (HTTP " + up.status + ")");
    if (opt["second-user"]) {
      const em2 = String(opt["second-user"]).toLowerCase();
      console.log("\n  Second user " + em2 + " looks for that state");
      const pw2 = await ask("Password for " + em2, "CHECK_PASS2");
      try {
        let me2 = await signIn(em2, pw2); me2 = await secondFactor(me2);
        const seen = await rest("input_states", "select=client_id,item_id,note&item_id=eq." + item, { token: me2.token });
        const mine2 = rows(await rest("profiles", "select=user_id,role,client_id", { token: me2.token })).find(p => p.user_id === me2.userId) || {};
        const same = mine2.client_id === clientId, admin2 = mine2.role === "admin";
        if (same || admin2) check(seen.ok && rows(seen).length === 1, em2 + " is " + (admin2 ? "an admin" : "on the same client") + " and sees the state (" + rows(seen).length + ")");
        else {
          check(seen.ok && rows(seen).length === 0, em2 + " (" + (mine2.role || "?") + " of another client) does not see the state or its note (" + rows(seen).length + " rows)");
          const all2 = rows(await rest("input_states", "select=client_id", { token: me2.token }));
          check(all2.every(r => r.client_id !== clientId), em2 + " sees no " + role + "'s-client states at all (" + all2.length + " rows, none for that client)");
          const w2 = await rest("input_states", "", { method: "POST", token: me2.token, body: { client_id: clientId, item_id: item + "-x", status: "open", note: "", set_by: me2.userId }, prefer: "return=representation" });
          check(refused(w2), em2 + " cannot write a state for that client (HTTP " + w2.status + ")");
          const p2 = await rest("input_states", "client_id=eq." + clientId + "&item_id=eq." + item, { method: "PATCH", token: me2.token, body: { note: "tampered" }, prefer: "return=representation" });
          check((p2.ok && rows(p2).length === 0) || refused(p2), em2 + " cannot change that client's note (HTTP " + p2.status + ", " + (p2.ok ? rows(p2).length : 0) + " rows touched)");
          const still = rows(await rest("input_states", "select=note&client_id=eq." + clientId + "&item_id=eq." + item, { token: T }))[0] || {};
          check(still.note === "probe answered", "the note is unchanged afterwards");
        }
        await api("/auth/v1/logout", { method: "POST", token: me2.token }).catch(() => { });
      } catch (e) { fail("second user could not sign in: " + e.message); }
    }
    const del = await rest("input_states", "client_id=eq." + clientId + "&item_id=eq." + item, { method: "DELETE", token: T, prefer: "return=representation" });
    check(del.ok && rows(del).length === 1, role + " can remove the probe state (HTTP " + del.status + ")");
    const spoof = await rest("input_states", "", { method: "POST", token: T, body: { client_id: clientId, item_id: item + "-2", status: "open", set_by: randomUUID() }, prefer: "return=representation" });
    check(refused(spoof), "state stamped with another user id refused (HTTP " + spoof.status + ")");
  } else check(refused(ins), role + " cannot set a state (HTTP " + ins.status + ")");
}
if (!admin) {
  const r = await rest("input_states", "", { method: "POST", token: T, body: { client_id: randomUUID(), item_id: "foreign", status: "open", set_by: me.userId }, prefer: "return=representation" });
  check(refused(r), "state for another client refused (HTTP " + r.status + ")");
}

/* 6. Admin routes: nothing for a client or builder; everything for an admin with the second factor */
console.log("\nAdmin routes");
if (!admin) {
  for (const t of ["admin_actions", "client_data_previous"]) { const r = await rest(t, "select=*&limit=5", { token: T }); check(r.ok && rows(r).length === 0, t + ": " + (r.ok ? rows(r).length + " rows" : "HTTP " + r.status) + " (expect 0)"); }
  for (const [fn, args] of ADMIN_FUNCS) { const r = await api("/rest/v1/rpc/" + fn, { method: "POST", token: T, body: Object.assign({}, args, { _client_id: clientId || args._client_id }) }); check(rpcRefused(r), "rpc/" + fn + " refused for a " + role + " (HTTP " + r.status + ")"); }
  if (clientId) {
    const up = await rest("clients", "id=eq." + clientId, { method: "PATCH", token: T, body: { name: "probe" }, prefer: "return=representation" });
    check(refused(up) || rows(up).length === 0, role + " cannot edit own client's settings (HTTP " + up.status + ", " + (up.ok ? rows(up).length : 0) + " rows)");
    const cd = await rest("client_data", "client_id=eq." + clientId, { method: "PATCH", token: T, body: { seed_version: "probe" }, prefer: "return=representation" });
    check(refused(cd) || rows(cd).length === 0, role + " cannot edit own client's hub copy (HTTP " + cd.status + ", " + (cd.ok ? rows(cd).length : 0) + " rows)");
  }
  const pr = await rest("profiles", "user_id=eq." + me.userId, { method: "PATCH", token: T, body: { role: "admin" }, prefer: "return=representation" });
  check(refused(pr) || rows(pr).length === 0, role + " cannot promote self (HTTP " + pr.status + ", " + (pr.ok ? rows(pr).length : 0) + " rows)");
  const lg = await rest("admin_actions", "", { method: "POST", token: T, body: { actor: me.userId, action: "user.reset_email", detail: {} }, prefer: "return=representation" });
  check(refused(lg), role + " cannot write the actions log (HTTP " + lg.status + ")");
  const em = rows(await rest("profiles", "select=user_id,email", { token: T }));
  check(em.length === 1 && em[0].user_id === me.userId, role + " sees one email: their own (" + em.length + " row(s))");
} else {
  const lg = await rest("admin_actions", "select=id,action&order=id.desc&limit=5", { token: T });
  check(lg.ok, "admin reads the actions log (" + rows(lg).length + " recent entries" + (rows(lg).length ? ": " + rows(lg).map(a => a.action).join(", ") : "") + ")");
  const pv = await rest("client_data_previous", "select=client_id,seed_version", { token: T });
  check(pv.ok, "admin reads previous hub copies (" + rows(pv).length + ")");
  const st = await api("/rest/v1/rpc/set_client_status", { method: "POST", token: T, body: { _client_id: randomUUID(), _status: {} } });
  check(!refused(st) && st.status === 400 && /No hub is loaded/.test(errText(st) || ""), "admin passes the gate into set_client_status (unknown client answers 'No hub is loaded', HTTP " + st.status + ")");
  const em = rows(await rest("profiles", "select=user_id,email", { token: T }));
  check(em.length >= 1 && em.every(p => typeof p.email === "string"), "admin sees every user's email (" + em.length + " rows)");
  const self = await rest("profiles", "user_id=eq." + me.userId, { method: "PATCH", token: T, body: { role: "client" }, prefer: "return=representation" });
  check(!self.ok && /own admin role/.test(errText(self) || ""), "admin cannot demote self (" + (errText(self) || "HTTP " + self.status) + ")");
}

if (opt["other-client"]) {
  console.log("\nOther client '" + opt["other-client"] + "'");
  const r = await rest("clients", "select=id,slug&slug=eq." + encodeURIComponent(opt["other-client"]), { token: T });
  if (admin) check(rows(r).length === 1, "visible to admin");
  else check(r.ok && rows(r).length === 0, "invisible to " + role + " (" + rows(r).length + " rows)");
}

await api("/auth/v1/logout", { method: "POST", token: T }).catch(() => { });
console.log("\n" + (fails ? fails + " check(s) FAILED" : "All checks passed"));
process.exit(fails ? 1 : 0);
