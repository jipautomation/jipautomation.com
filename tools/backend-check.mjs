#!/usr/bin/env node
/* Check the Workspace backend's separation rules against the live Supabase project.

   No dependencies: plain fetch against the Auth and Data APIs, Node 18 or later.
   Reads the project URL and publishable key from supabase/project.json.

   Usage:
     node tools/backend-check.mjs <email> [--other-client <slug>]
   The password is prompted (or read from CHECK_PASS). It is never written anywhere.

   What it proves, for the signed-in user:
     signed out   every table answers with zero rows, and a write is refused
     profiles     exactly their own row (admins: every row)
     clients      exactly their own client (admins: every client)
     data tables  every row carries their own client id (admins: all clients)
     escalation   changing their own role is refused; creating a client is refused
     ticks        client role refused; builder and admin allowed for their client only
     --other-client <slug>  that client is invisible to a non-admin and visible to an admin
   Exit code 0 when every check passes, 1 otherwise. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import readline from "node:readline";
import { randomUUID } from "node:crypto";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const cfg = JSON.parse(readFileSync(join(ROOT, "supabase/project.json"), "utf8"));
const URL_ = (process.env.SUPABASE_URL || cfg.url).replace(/\/$/, "");
const KEY = process.env.SUPABASE_PUBLISHABLE_KEY || cfg.publishable_key;
const TABLES = ["clients", "profiles", "client_data", "metrics_daily", "checklist_ticks"];

const args = process.argv.slice(2), opt = {};
for (let i = args.length - 1; i >= 0; i--) if (args[i].startsWith("--")) { opt[args[i].slice(2)] = args[i + 1]; args.splice(i, 2); }
const email = args[0];
if (!email || !email.includes("@")) { console.error("usage: node tools/backend-check.mjs <email> [--other-client <slug>]"); process.exit(2); }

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

async function signIn(em, pw) {
  const r = await api("/auth/v1/token?grant_type=password", { method: "POST", body: { email: em, password: pw } });
  if (!r.ok) throw new Error("sign-in failed (" + r.status + "): " + ((r.json && (r.json.msg || r.json.error_description || r.json.error)) || r.text));
  return { token: r.json.access_token, userId: r.json.user && r.json.user.id };
}

console.log("Project " + URL_);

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

/* 2. Signed in */
const pw = await ask("Password for " + email, "CHECK_PASS");
let me;
try { me = await signIn(email, pw); } catch (e) { console.error("\n" + e.message); process.exit(1); }
const T = me.token;
console.log("\nSigned in as " + email);

const prof = await rest("profiles", "select=*", { token: T });
const mine = rows(prof).find(p => p.user_id === me.userId);
check(!!mine, "own profile row visible");
if (!mine) { console.log("\nCannot continue without a profile row. Did the migration's trigger run, and did you run seed/0002?"); process.exit(1); }
const role = mine.role, clientId = mine.client_id, admin = role === "admin";
console.log("  role " + role + ", client " + (clientId || "(none)"));
if (admin) check(rows(prof).length >= 1, "admin sees " + rows(prof).length + " profile rows");
else check(rows(prof).length === 1, "non-admin sees exactly one profile row (" + rows(prof).length + ")");

const cl = await rest("clients", "select=id,slug,name", { token: T });
if (admin) check(rows(cl).length >= 1, "admin sees " + rows(cl).length + " clients: " + rows(cl).map(c => c.slug).join(", "));
else if (!clientId) check(rows(cl).length === 0, "user with no client sees no clients (" + rows(cl).length + ")");
else check(rows(cl).length === 1 && rows(cl)[0].id === clientId, "sees exactly own client (" + rows(cl).map(c => c.slug).join(", ") + ")");

for (const t of ["client_data", "metrics_daily", "checklist_ticks"]) {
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
if (opt["other-client"]) {
  console.log("\nOther client '" + opt["other-client"] + "'");
  const r = await rest("clients", "select=id,slug&slug=eq." + encodeURIComponent(opt["other-client"]), { token: T });
  if (admin) check(rows(r).length === 1, "visible to admin");
  else check(r.ok && rows(r).length === 0, "invisible to " + role + " (" + rows(r).length + " rows)");
}

await api("/auth/v1/logout", { method: "POST", token: T }).catch(() => { });
console.log("\n" + (fails ? fails + " check(s) FAILED" : "All checks passed"));
process.exit(fails ? 1 : 0);
