/* Workspace (next): the database-backed Workspace on a test page, plain fetch, no library.
   Loaded only by workspace-next.html. The live site does not load this file.

   Session 2: sign in with email + password against Supabase Auth (second factor if enrolled),
   forgot password, set a new password from the email link, two-factor enrolment for admins,
   admin lock/unlock. Session (tokens) lives in sessionStorage, so closing the tab signs out.
   Session 3: after sign-in the signed-in client's hub content, ticks, daily metrics and
   settings are read from the database and rendered with the live site's hub.js (unmodified)
   and assets/ws-next-views.js (Dashboard, Metrics). An admin picks which client to view.
   Session 4: checklist ticks are shared. hub.js was built for a "db" capability (doc().set and
   doc().onSnapshot); this file provides one backed by checklist_ticks rows and a Realtime
   subscription on the client's rows, so a tick in one browser shows in every other within
   seconds. Ken (inputs) states and notes stay in the browser until a later session. */
(function () {
  "use strict";
/* Which Supabase project this page talks to is decided by the host it is served from, read from
     supabase/project.json at load: the "live" entry for the hosts it lists (threadedautomation.com),
     the "dev" entry everywhere else (localhost, previews). The file holds URLs and publishable keys
     only. window.WS_NEXT_CONFIG (used by the tests) short-circuits the lookup. */
  const CFG = Object.assign({ url: "", key: "", project: "", checkEvery: 60000, captcha: null, mail: null }, window.WS_NEXT_CONFIG || {});
  async function loadConfig() {
    if (CFG.url && CFG.key) { CFG.project = CFG.project || "override"; return; }
    let cfg = null; try { const r = await fetch("/supabase/project.json", { cache: "no-store" }); cfg = r.ok ? await r.json() : null; } catch (e) { }
    const projects = (cfg && cfg.projects) || {}, host = location.hostname.toLowerCase();
    const isLive = ((projects.live || {}).hosts || []).some(h => String(h).toLowerCase() === host);
    const name = isLive ? "live" : "dev", pr = projects[name] || {};
    Object.assign(CFG, { project: name, url: String(pr.url || "").replace(/\/$/, ""), key: String(pr.publishable_key || ""), captcha: pr.captcha || null, mail: pr.mail || null });
  }
  function configProblem() {
    if (!CFG.url || !CFG.key) return "No project is configured for " + location.hostname + " in supabase/project.json.";
    if (/PLACEHOLDER|GOES[-_]HERE|LIVE-PROJECT-REF/i.test(CFG.url + " " + CFG.key)) return "The " + CFG.project + " entry in supabase/project.json is still a placeholder. Fill in that project's URL and publishable key.";
    return null;
  }
  /* ---------- CAPTCHA (Cloudflare Turnstile): off until the project's config carries a site key ---------- */
  const captcha = {
    on: () => !!(CFG.captcha && CFG.captcha.site_key),
    src: () => (CFG.captcha && CFG.captcha.script) || "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit",
    load() { if (window.turnstile) return Promise.resolve(); if (!this._p) this._p = new Promise((ok, no) => { const sc = document.createElement("script"); sc.src = this.src(); sc.async = true; sc.onload = ok; sc.onerror = () => { this._p = null; no(new Error("The CAPTCHA script did not load. Reload and try again.")); }; document.head.appendChild(sc); }); return this._p; },
    /* Draw the widget into el and resolve with its token. With no site key: nothing is drawn and null comes back at once. */
    async token(el) {
      if (!this.on()) return null; await this.load();
      return new Promise((ok, no) => { el.innerHTML = ""; const box = document.createElement("div"); el.appendChild(box);
        try { window.turnstile.render(box, { sitekey: CFG.captcha.site_key, callback: t => ok(t), "error-callback": () => no(new Error("The CAPTCHA check failed. Reload and try again.")), "expired-callback": () => no(new Error("The CAPTCHA check expired. Try again.")) }); } catch (e) { no(e); } });
    },
    body: (b, t) => (t ? Object.assign(b, { gotrue_meta_security: { captcha_token: t } }) : b)
  };
  const LOCKED_MSG = "This account is locked. Contact Threaded Automation to have it unlocked.";
  const RECOVERY = "ws-next-recovery";   /* set while a password-reset link is being used */
  const SESSION = "ws-next-session", CLIENT_PICK = "ws-next-client", SIDE = "ws-next-side";
  const TABLES = ["clients", "profiles", "client_data", "metrics_daily", "checklist_ticks", "input_states"];
  const ADMIN_TABLES = ["admin_actions", "client_data_previous"];
  const WS_PAGES = { dashboard: "Dashboard", metrics: "Metrics", support: "Support", settings: "Settings" };
  const BUILDER_PAGES = { home: 1, checklist: 1, gotchas: 1 };
  const root = document.documentElement, app = document.getElementById("app"), dash = document.getElementById("dash");
  const $ = (s, c) => (c || document).querySelector(s), $$ = (s, c) => [...(c || document).querySelectorAll(s)];
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  let session = null, refreshTimer = null;
  /* Signed-in state (Session 3). */
  let me = null;            /* { user, profile, role, clients[] } */
  let cur = null;           /* { client, hub, ticks, metrics, state } for the client being viewed */
  let hubState = "none", metricsPeriod = "all", lastHubClient = null;
  let shared = null;        /* the db shim for the client being viewed (Session 4) */

  /* ---------- appearance (same behaviour as the live site) ---------- */
  function applyTheme(t) { if (t === "system") root.removeAttribute("data-theme"); else root.dataset.theme = t; $$("[data-theme-pick]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.themePick === t))); try { localStorage.setItem("jip-theme", t); } catch (e) { } }
  const currentTheme = () => root.dataset.theme || "system";
  const effectiveDark = () => { const t = currentTheme(); return t === "dark" ? true : t === "light" ? false : matchMedia("(prefers-color-scheme: dark)").matches; };
  $("#themeBtn").addEventListener("click", () => applyTheme(effectiveDark() ? "light" : "dark"));

  /* ---------- session ---------- */
  function load() { try { session = JSON.parse(sessionStorage.getItem(SESSION) || "null"); } catch (e) { session = null; } return session; }
  function save(s) { session = s; try { if (s) sessionStorage.setItem(SESSION, JSON.stringify(s)); else sessionStorage.removeItem(SESSION); } catch (e) { } scheduleRefresh(); }
  function claims(tok) { try { const p = (tok || (session && session.access_token)).split(".")[1]; return JSON.parse(atob(p.replace(/-/g, "+").replace(/_/g, "/"))); } catch (e) { return {}; } }
  function fromTokenResponse(j) { return { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: j.expires_at || (Math.floor(Date.now() / 1000) + (j.expires_in || 3600)), user: j.user || (session && session.user) || null }; }
  function scheduleRefresh() {
    if (refreshTimer) clearTimeout(refreshTimer); refreshTimer = null;
    if (!session || !session.expires_at) return;
    const ms = Math.max(5000, (session.expires_at - 60) * 1000 - Date.now());
    refreshTimer = setTimeout(() => refresh().catch(() => { }), ms);
  }

  /* ---------- api ---------- */
  function errMsg(r) { const j = r.json || {}; return j.msg || j.message || j.error_description || (j.error && j.error.message) || j.error || ("HTTP " + r.status); }
  async function call(path, { method = "GET", body = null, token = null, headers = {} } = {}) {
    const h = Object.assign({ apikey: CFG.key, Authorization: "Bearer " + (token || (session && session.access_token) || CFG.key) }, headers);
    if (body !== null) h["Content-Type"] = "application/json";
    const res = await fetch(CFG.url + path, { method, headers: h, body: body === null ? null : JSON.stringify(body) });
    const text = await res.text(); let json = null; try { json = text ? JSON.parse(text) : null; } catch (e) { }
    return { ok: res.ok, status: res.status, json, text, headers: res.headers };
  }
  const auth = (p, o) => call("/auth/v1" + p, o);
  const rpc = (fn, args) => rest("rpc/" + fn, "", { method: "POST", body: args || {} });
  const rest = async (t, q, o) => { const r = await call("/rest/v1/" + t + (q ? "?" + q : ""), o); if ((r.status === 401 || r.status === 403) && session && me) accountCheck(); return r; };
  const rows = r => (Array.isArray(r.json) ? r.json : []);

  async function signIn(email, password, captchaToken) {
    const r = await auth("/token?grant_type=password", { method: "POST", body: captcha.body({ email, password }, captchaToken), token: CFG.key });
    if (!r.ok) throw new Error(errMsg(r));
    save(fromTokenResponse(r.json));
  }
  /* Refresh the session. A refusal (4xx) ends the session with a plain message: the lock message
     when the hook refused it, otherwise "session ended". A network error or 5xx is retried with
     backoff until the token has actually expired; only then is the user signed out. */
  let refreshing = null, refreshTries = 0;
  function refresh() { if (!refreshing) refreshing = doRefresh().finally(() => { refreshing = null; }); return refreshing; }
  async function doRefresh() {
    if (!session || !session.refresh_token) return;
    const mine = session.refresh_token;
    let r = null;
    try { r = await auth("/token?grant_type=refresh_token", { method: "POST", body: { refresh_token: mine }, token: CFG.key }); } catch (e) { r = null; }
    if (!session || session.refresh_token !== mine) return;             /* signed out or refreshed meanwhile */
    if (r && r.ok) { refreshTries = 0; save(fromTokenResponse(r.json)); rtToken(); return; }
    if (r && r.status >= 400 && r.status < 500) {                        /* refused for good */
      const m = errMsg(r); const locked = /locked/i.test(m);
      await signOut(locked ? (m.length > 20 ? m : LOCKED_MSG) : "Your session has ended. Sign in again.");
      throw new Error(m);
    }
    const expired = session.expires_at && session.expires_at * 1000 < Date.now();
    if (expired) { await signOut("Your session expired while the connection was down. Sign in again."); throw new Error("expired"); }
    const wait = Math.min(60000, 5000 * Math.pow(2, refreshTries++));  /* 5 s, 10 s, 20 s, 40 s, 60 s... */
    if (refreshTimer) clearTimeout(refreshTimer); refreshTimer = setTimeout(() => refresh().catch(() => { }), wait);
    throw new Error("refresh failed, retrying in " + Math.round(wait / 1000) + " s");
  }
  /* The account may have been locked or removed since sign-in. The database refuses every read
     for a locked user, so a refused read, zero profile rows, or the periodic timer asks for a fresh
     token: the hook refuses a locked account with its own message, and the user is signed out with it. */
  let checking = null, checkTimer = null;
  function accountCheck() {
    if (!session || checking) return checking || Promise.resolve(false);
    checking = (async () => {
      try { await refresh(); return false; }        /* a refusal has already signed the user out */
      catch (e) { return !session; }
      finally { checking = null; }
    })();
    return checking;
  }
  async function accountStillActive() {
    if (!session || !me) return;
    const r = await rest("profiles", "select=user_id&user_id=eq." + me.user.id).catch(() => null);
    if (r && r.ok && rows(r).length === 0) accountCheck();
  }
  function startAccountChecks() { stopAccountChecks(); checkTimer = setInterval(accountStillActive, CFG.checkEvery); }
  function stopAccountChecks() { if (checkTimer) clearInterval(checkTimer); checkTimer = null; }
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && me) accountStillActive(); });
  async function signOut(msg) {
    const had = session; session = null;                               /* nothing after this point may reuse the token */
    if (had) { try { await call("/auth/v1/logout", { method: "POST", body: {}, token: had.access_token }); } catch (e) { } }
    try { sessionStorage.removeItem(RECOVERY); } catch (e) { }
    save(null); unmount(); render(msg ? { notice: msg } : null);
  }
  async function getUser() { const r = await auth("/user"); if (!r.ok) throw new Error(errMsg(r)); return r.json; }

  /* ---------- sign-in views (in #app) ---------- */
  /* The small tag over the sign-in forms comes from the page (data-ws-tag on body), so the test page can say "next". */
  const TAG = (document.body && document.body.dataset.wsTag) || "Client workspace";
  function shell(title, inner, note) {
    return '<div class="ws-signin"><form class="signin" id="f" novalidate><span class="tag">' + esc(TAG) + '</span><h2>' + esc(title) + "</h2>" + inner
      + '<p class="err" id="err" role="alert" hidden></p>' + (note || "") + "</form></div>";
  }
  function showErr(m) { const e = $("#err"); if (e) { e.textContent = m; e.hidden = false; } }
  function showApp(html) { dash.hidden = true; app.hidden = false; app.innerHTML = html; }

  function viewSignIn(opts) {
    showApp(shell("Sign in", (opts && opts.notice ? '<p class="note ok">' + esc(opts.notice) + "</p>" : "")
      + '<label>Email<input name="email" type="email" autocomplete="username" required></label>'
      + '<label>Password<input name="password" type="password" autocomplete="current-password" required></label>'
      + '<div class="captcha" id="captcha"></div>'
      + '<button class="btn primary" type="submit">Sign in</button>'
      + '<p class="note"><a href="#forgot" id="forgot">Forgot your password?</a></p>'));
    if (opts && opts.error) showErr(opts.error);
    const f = $("#f");
    let cap = captcha.token($("#captcha"));   /* resolves null at once while the CAPTCHA is off */
    f.addEventListener("submit", async e => {
      e.preventDefault(); const b = f.querySelector("button"); b.disabled = true; b.textContent = "Checking…";
      try { await signIn(f.email.value.trim().toLowerCase(), f.password.value, await cap); await render(); }
      catch (x) { showErr(x.message); b.disabled = false; b.textContent = "Sign in"; f.password.value = ""; cap = captcha.token($("#captcha")); }
    });
    $("#forgot").addEventListener("click", e => { e.preventDefault(); viewForgot(); });
  }

  function viewForgot() {
    showApp(shell("Reset your password", "<p>Enter your email. If it has an account, a link to set a new password is sent to it.</p>"
      + '<label>Email<input name="email" type="email" autocomplete="username" required></label>'
      + '<div class="captcha" id="captcha"></div>'
      + '<button class="btn primary" type="submit">Send the link</button>'
      + (CFG.mail && CFG.mail.from ? '<p class="note muted">The email comes from ' + esc(CFG.mail.from) + ". Check the spam folder if it has not arrived in a few minutes.</p>" : "")
      + '<p class="note"><a href="#signin" id="back">Back to sign in</a></p>'));
    const f = $("#f");
    let cap = captcha.token($("#captcha"));
    f.addEventListener("submit", async e => {
      e.preventDefault(); const b = f.querySelector("button"); b.disabled = true;
      const redirect = location.origin + location.pathname;
      let t; try { t = await cap; } catch (x) { showErr(x.message); b.disabled = false; cap = captcha.token($("#captcha")); return; }
      const r = await auth("/recover?redirect_to=" + encodeURIComponent(redirect), { method: "POST", body: captcha.body({ email: f.email.value.trim().toLowerCase() }, t), token: CFG.key });
      if (r.ok) viewSignIn({ notice: "If that address has an account, the link is on its way. It lands back on this page." });
      else { showErr(errMsg(r)); b.disabled = false; cap = captcha.token($("#captcha")); }
    });
    $("#back").addEventListener("click", e => { e.preventDefault(); viewSignIn(); });
  }

  function viewSetPassword() {
    showApp(shell("Set a new password", "<p>Choose a new password of at least 12 characters.</p>"
      + '<label>New password<input name="p1" type="password" autocomplete="new-password" minlength="12" required></label>'
      + '<label>Again<input name="p2" type="password" autocomplete="new-password" minlength="12" required></label>'
      + '<button class="btn primary" type="submit">Save password</button>'
      + '<p class="note"><a href="#cancel" id="cancel">Cancel and sign out</a></p>'));
    const f = $("#f");
    f.addEventListener("submit", async e => {
      e.preventDefault();
      if (f.p1.value.length < 12) return showErr("At least 12 characters.");
      if (f.p1.value !== f.p2.value) return showErr("The two entries differ.");
      const r = await auth("/user", { method: "PUT", body: { password: f.p1.value } });
      if (!r.ok) return showErr(errMsg(r));
      await signOut("Password saved. Sign in with it.");
    });
    $("#cancel").addEventListener("click", e => { e.preventDefault(); signOut("Password not changed. Sign in with your current one, or request a new link."); });
  }

  function viewChallenge(factor) {
    showApp(shell("Second factor", "<p>Enter the 6-digit code from your authenticator app.</p>"
      + '<label>Code<input name="code" inputmode="numeric" pattern="[0-9]{6}" autocomplete="one-time-code" required></label>'
      + '<button class="btn primary" type="submit">Verify</button>'
      + '<p class="note"><a href="#signout" id="out">Sign out</a></p>'));
    const f = $("#f");
    f.addEventListener("submit", async e => {
      e.preventDefault();
      try { await verifyFactor(factor.id, f.code.value.trim()); await render(); }
      catch (x) { showErr(x.message); f.code.value = ""; }
    });
    $("#out").addEventListener("click", e => { e.preventDefault(); signOut(); });
  }

  async function verifyFactor(factorId, code) {
    const c = await auth("/factors/" + factorId + "/challenge", { method: "POST", body: {} });
    if (!c.ok) throw new Error(errMsg(c));
    const v = await auth("/factors/" + factorId + "/verify", { method: "POST", body: { challenge_id: c.json.id, code } });
    if (!v.ok) throw new Error(errMsg(v));
    save(fromTokenResponse(v.json));
  }


  /* ---------- Realtime (plain WebSocket, Supabase's phoenix protocol v1.0.0) ----------
     One socket for the page, one channel for the client being viewed. The server applies the
     select policy to the subscription, so a viewer only ever receives rows it may read. */
  const RT = { ws: null, ref: 0, sub: null, hb: null, backoff: 1000, timer: null, status: "off" };
  const rtUrl = () => CFG.url.replace(/^http/, "ws") + "/realtime/v1/websocket?apikey=" + encodeURIComponent(CFG.key) + "&vsn=1.0.0";
  const rtSend = m => { try { if (RT.ws && RT.ws.readyState === 1) RT.ws.send(JSON.stringify(m)); } catch (e) { } };
  function rtSetStatus(st, why) { RT.status = st; RT.why = why || ""; if (RT.sub && RT.sub.onStatus) RT.sub.onStatus(st, RT.why); }
  function rtOpen() {
    if (RT.ws && (RT.ws.readyState === 0 || RT.ws.readyState === 1)) return;
    if (!("WebSocket" in window)) return rtSetStatus("error", "no WebSocket");
    let ws; try { ws = new WebSocket(rtUrl()); } catch (e) { return rtSetStatus("error", String(e.message || e)); }
    RT.ws = ws; rtSetStatus("connecting");
    ws.onopen = () => { RT.backoff = 1000; clearInterval(RT.hb); RT.hb = setInterval(() => rtSend({ topic: "phoenix", event: "heartbeat", payload: {}, ref: String(++RT.ref) }), 25000); if (RT.sub) rtJoin(); };
    ws.onmessage = ev => {
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (!RT.sub || m.topic !== RT.sub.topic) return;
      if (m.event === "phx_reply" && m.ref === RT.sub.joinRef) { const ok = m.payload && m.payload.status === "ok"; rtSetStatus(ok ? "live" : "error", ok ? "" : JSON.stringify((m.payload || {}).response || m.payload)); if (ok) RT.sub.onChange(); }
      else if (m.event === "postgres_changes") RT.sub.onChange(m.payload);
      else if (m.event === "system" && m.payload && m.payload.status === "error") rtSetStatus("error", m.payload.message || "subscription error");
      else if (m.event === "phx_error" || m.event === "phx_close") rtSetStatus("error", "channel closed");
    };
    ws.onclose = () => { clearInterval(RT.hb); RT.hb = null; if (RT.ws !== ws) return; RT.ws = null; if (!RT.sub) return; rtSetStatus("reconnecting"); clearTimeout(RT.timer); RT.timer = setTimeout(rtOpen, RT.backoff); RT.backoff = Math.min(30000, RT.backoff * 2); };
    ws.onerror = () => { };
  }
  function rtJoin() {
    const s = RT.sub; s.joinRef = String(++RT.ref);
    rtSend({ topic: s.topic, event: "phx_join", ref: s.joinRef, join_ref: s.joinRef, payload: {
      config: { broadcast: { ack: false, self: false }, presence: { key: "" }, private: false,
        postgres_changes: ["checklist_ticks", "input_states"].map(t => ({ event: "*", schema: "public", table: t, filter: "client_id=eq." + s.clientId })) },
      access_token: session && session.access_token } });
  }
  function rtToken() { if (RT.sub && session) rtSend({ topic: RT.sub.topic, event: "access_token", payload: { access_token: session.access_token }, ref: String(++RT.ref) }); }
  function rtSubscribe(clientId, onChange, onStatus) {
    rtUnsubscribe();
    RT.sub = { topic: "realtime:shared:" + clientId, clientId, onChange, onStatus, joinRef: null };
    if (RT.ws && RT.ws.readyState === 1) rtJoin(); else rtOpen();
  }
  function rtUnsubscribe() {
    if (RT.sub) rtSend({ topic: RT.sub.topic, event: "phx_leave", payload: {}, ref: String(++RT.ref) });
    RT.sub = null; clearTimeout(RT.timer); rtSetStatus("off");
  }

  /* ---------- the shared store hub.js talks to ----------
     hub.js asks window.claude.use("db") for an object with doc(path).onSnapshot(cb, err) and
     doc(path).set(value). "hub/checklist" is backed by checklist_ticks for the client being
     viewed; "hub/ken" and "hub/notes" accept writes and keep nothing (hub.js already keeps
     them in localStorage). The merge rule is the loader's: the import's done list, then
     tick rows on top (done=true adds, done=false removes). */
  function makeShared(client, importDone, ticks, importKen, states) {
    /* Two shared documents, one pattern. "hub/checklist" is backed by checklist_ticks and
       "hub/ken" (the Inputs Needed statuses and notes) by input_states. For both, the import's
       own starting state is the base and the table's rows override it item by item. */
    const sh = { client, importDone: importDone.slice(), importKen: importKen || {}, serverDone: null, serverKen: null, listeners: { checklist: [], ken: [] }, dead: false, note: "", pending: {}, refetching: {}, touched: new Set(), touchedKen: new Set(), refused: "", refusedWhat: "" };
    const merge = rows => { const d = new Set(sh.importDone); rows.forEach(t => { if (t.done) d.add(t.item_id); else d.delete(t.item_id); }); return d; };
    const mergeKen = rows => { const m = {}; Object.keys(sh.importKen).forEach(id => { m[id] = Object.assign({ status: "open", note: "" }, sh.importKen[id]); }); rows.forEach(r => { m[r.item_id] = { status: r.status || "open", note: r.note || "" }; }); return m; };
    const copyKen = () => { const m = {}; Object.keys(sh.serverKen).forEach(id => { m[id] = Object.assign({}, sh.serverKen[id]); }); return m; };
    sh.serverDone = merge(ticks); sh.serverKen = mergeKen(states || []);
    const snapOf = key => ({ exists: true, data: () => key === "checklist" ? { done: [...sh.serverDone] } : { items: copyKen() } });
    const emit = key => {
      if (sh.dead) return;
      const snap = snapOf(key);
      /* hub.js takes the new state but skips its redraw while a note box is focused (so typing is
         never interrupted). The page is then stale; the focusout handler in mountClient redraws it
         once the user has left the box and their own pending save has gone through. */
      if (key === "ken") { const ae = document.activeElement; sh.kenStale = !!(ae && ae.matches && ae.matches("#hubView textarea[data-note]")); }
      sh.listeners[key].forEach(fn => { try { fn(snap); } catch (e) { } });
      /* hub.js re-renders its own Checklist and Inputs Needed pages on a change; the Dashboard and
         Support pages (ours) show counts from both, so they are re-rendered here. */
      refreshCounts(); const pg = parseRoute(); if (pg === "dashboard" || pg === "support") wsRoute();
    };
    const SRC = { checklist: ["checklist_ticks", "select=item_id,done&client_id=eq." + client.id], ken: ["input_states", "select=item_id,status,note&client_id=eq." + client.id] };
    const refetchOne = async key => {
      if (sh.dead) return;
      if (sh.refetching[key]) { sh.pending[key] = true; return; }
      sh.refetching[key] = true;
      try { const r = await rest(SRC[key][0], SRC[key][1]); if (r.ok && !sh.dead) { if (key === "checklist") sh.serverDone = merge(rows(r)); else sh.serverKen = mergeKen(rows(r)); emit(key); } }
      catch (e) { }
      sh.refetching[key] = false; if (sh.pending[key]) { sh.pending[key] = false; refetchOne(key); }
    };
    /* A Realtime change names its table; without one (or for a reconnect) both are re-read. */
    sh.emit = emit;
    sh.refetch = table => { if (table === "checklist_ticks") return refetchOne("checklist"); if (table === "input_states") return refetchOne("ken"); refetchOne("checklist"); refetchOne("ken"); };
    const what = () => parseRoute() === "ken" ? "Statuses and notes" : "Ticks";
    sh.noteFor = () => sh.refused ? "Your last " + sh.refusedWhat + " was not saved: " + sh.refused + " Reload the page, or sign in again."
      : RT.status === "live" ? what() + " are shared live with everyone on this workspace."
      : RT.status === "error" ? what() + " are saved to the database. Live updates are unavailable here" + (RT.why ? " (" + RT.why + ")" : "") + "; reload to see others' changes."
      : what() + " are saved to the database. Connecting for live updates…";
    const write = async (table, body, label, key) => {
      const r = await rest(table, "on_conflict=client_id,item_id", { method: "POST", body, headers: { Prefer: "resolution=merge-duplicates,return=minimal" } });
      if (!r.ok) {
        sh.refused = (r.status === 401 || r.status === 403) ? "the database refused it (your access may have changed)." : errMsg(r) + "."; sh.refusedWhat = label;
        syncNote(); refetchOne(key);
        const e = new Error(sh.refused); e.code = (r.status === 401 || r.status === 403) ? "not_granted" : "error"; throw e;
      }
      sh.refused = ""; sh.refusedWhat = "";
    };
    const docs = {
      "hub/checklist": {
        onSnapshot(cb) { sh.listeners.checklist.push(cb); setTimeout(() => { if (!sh.dead) cb(snapOf("checklist")); }, 0); return () => { sh.listeners.checklist = sh.listeners.checklist.filter(f => f !== cb); }; },
        async set(val) {
          if (sh.dead) return;
          /* hub.js hands over its whole done list 700 ms after a click. Only the items the user
             actually clicked (recorded by the change listener in mountClient) are written, with the
             state this list gives them. Diffing the whole list against the server would turn another
             viewer's change that arrived in between into something this user "undid". */
          const want = new Set((val && val.done) || []);
          const ids = [...sh.touched]; sh.touched.clear();
          const changes = ids.map(id => ({ client_id: client.id, item_id: id, done: want.has(id), ticked_by: me.user.id }));
          if (!changes.length) return;
          await write("checklist_ticks", changes, "tick", "checklist");
          changes.forEach(c => { if (c.done) sh.serverDone.add(c.item_id); else sh.serverDone.delete(c.item_id); });
        }
      },
      "hub/ken": {
        onSnapshot(cb) { sh.listeners.ken.push(cb); setTimeout(() => { if (!sh.dead) cb(snapOf("ken")); }, 0); return () => { sh.listeners.ken = sh.listeners.ken.filter(f => f !== cb); }; },
        async set(val) {
          if (sh.dead) return;
          /* Same rule: only the items whose status select or note box this user changed are
             written, with the status and note this map gives them. */
          const items = (val && val.items) || {};
          const ids = [...sh.touchedKen]; sh.touchedKen.clear();
          const changes = ids.filter(id => items[id]).map(id => ({ client_id: client.id, item_id: id, status: items[id].status || "open", note: items[id].note || "", set_by: me.user.id }));
          if (!changes.length) return;
          await write("input_states", changes, "change", "ken");
          changes.forEach(c => { sh.serverKen[c.item_id] = { status: c.status, note: c.note }; });
        }
      }
    };
    const local = { onSnapshot() { return () => { }; }, set() { return Promise.resolve(); } };
    sh.db = { doc: path => docs[path] || local };
    return sh;
  }
  function teardownShared() { if (shared) { shared.dead = true; shared.listeners = { checklist: [], ken: [] }; } shared = null; rtUnsubscribe(); try { delete window.claude; } catch (e) { window.claude = undefined; } }

  /* ---------- the workspace (in #dash) ---------- */
  function loadScript(src) { return new Promise((res, rej) => { const s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = () => rej(new Error("failed " + src)); document.head.appendChild(s); }); }
  function closeMenu() { const sd = $("#side"), b = $("#menuBtn"); if (sd) sd.classList.remove("open"); if (b) b.setAttribute("aria-expanded", "false"); const sc = $(".scrim"); if (sc) sc.remove(); }
  function openMenu() { const sd = $("#side"), b = $("#menuBtn"); if (!sd) return; sd.classList.add("open"); if (b) b.setAttribute("aria-expanded", "true"); const sc = document.createElement("div"); sc.className = "scrim"; sc.addEventListener("click", closeMenu); document.body.appendChild(sc); }
  function parseRoute() { const h = (location.hash || "").replace(/^#\/?/, ""); return h.split(/[/?]/)[0] || ""; }
  function setActive(page) { $$("#dashUi .side a[data-page]").forEach(a => a.classList.toggle("is-active", a.dataset.page === page)); }
  const isBuilder = () => !!me && (me.role === "admin" || me.role === "builder");
  const hubReady = () => !!(cur && window.JipHub && JipHub.ready() && hubState === "ready");
  function refreshCounts() { if (!hubReady()) return; const c = JipHub.counts(); $$("#dashUi [data-count]").forEach(el => { const v = c[el.dataset.count]; el.textContent = v == null ? "" : String(v); }); }
  const roleName = r => ({ admin: "Admin", builder: "Builder", client: "Client" })[r] || r;
  const initialsOf = p => (p.initials || (p.display_name || "?").split(/\s+/).map(w => w[0]).join("").slice(0, 2)).toUpperCase();

  function fillUser(el) {
    const p = me.profile, cl = claims();
    $$("[data-ws-name]", el).forEach(x => x.textContent = p.display_name || me.user.email);
    $$("[data-ws-initials]", el).forEach(x => x.textContent = initialsOf(p));
    $$("[data-ws-role]", el).forEach(x => { x.textContent = roleName(me.role); x.hidden = me.role === "client"; });
    $$("[data-ws-rolename]", el).forEach(x => x.textContent = roleName(me.role));
    $$("[data-ws-email]", el).forEach(x => x.textContent = me.user.email);
    $$("[data-ws-client]", el).forEach(x => x.textContent = cur && cur.client ? cur.client.name : "—");
    $$("[data-ws-claim]", el).forEach(x => x.innerHTML = typeof cl.user_role === "string" ? esc(cl.user_role) : '<span class="warn">missing: the access-token hook is not enabled</span>');
    $$("[data-ws-locked]", el).forEach(x => x.innerHTML = p.locked ? '<span class="warn">yes</span>' : "no");
    const verified = (me.user.factors || []).filter(f => f.status === "verified");
    $$("[data-ws-aal]", el).forEach(x => x.textContent = (cl.aal || "aal1") + (verified.length ? " · authenticator enrolled" : " · no authenticator"));
    $$("[data-theme-pick]", el).forEach(b => { b.setAttribute("aria-pressed", String(b.dataset.themePick === currentTheme())); b.addEventListener("click", () => applyTheme(b.dataset.themePick)); });
    $$("[data-signout]", el).forEach(b => b.addEventListener("click", e => { e.preventDefault(); signOut(); }));
    const mb = $("#menuBtn", el); if (mb) mb.addEventListener("click", () => { $("#side").classList.contains("open") ? closeMenu() : openMenu(); });
    /* Sidebar toggle. The link text is wrapped so the rail can hide it; the name stays as the
       accessible label and tooltip. The choice is kept per browser. */
    $$("#side a", el).forEach(a => { const t = [...a.childNodes].filter(n => n.nodeType === 3 && n.textContent.trim()); if (!t.length) return; const sp = document.createElement("span"); sp.className = "lbl"; sp.textContent = t.map(n => n.textContent).join("").trim(); t.forEach(n => n.remove()); const cnt = $(".cnt", a); a.insertBefore(sp, cnt || null); a.setAttribute("aria-label", sp.textContent); a.title = sp.textContent; });
    const tg = $("#sideToggle", el);
    if (tg) { const apply = rail => { $("#side").classList.toggle("nav-collapsed", rail); $("#dashUi").classList.toggle("nav-collapsed", rail); tg.setAttribute("aria-expanded", String(!rail)); tg.setAttribute("aria-label", rail ? "Show navigation" : "Hide navigation"); tg.title = rail ? "Show navigation" : "Hide navigation"; };
      let rail = false; try { rail = localStorage.getItem(SIDE) === "rail"; } catch (e) { } apply(rail);
      tg.addEventListener("click", () => { rail = !$("#side").classList.contains("nav-collapsed"); apply(rail); try { localStorage.setItem(SIDE, rail ? "rail" : "open"); } catch (e) { } }); }
  }

  /* Reads everything the Workspace shows for one client. Every query is scoped by the
     policies: a client user gets rows for its own client only, whatever id is asked for. */
  async function fetchClientBundle(client) {
    const q = "client_id=eq." + client.id;
    const [cd, ticks, metrics, states] = await Promise.all([
      rest("client_data", "select=seed_version,data,imported_at&" + q),
      rest("checklist_ticks", "select=item_id,done&" + q),
      rest("metrics_daily", "select=*&" + q + "&order=day.asc"),
      rest("input_states", "select=item_id,status,note&" + q)
    ]);
    const data = rows(cd)[0];
    let hub = null;
    if (data && data.data && data.data.model && data.data.checklist) {
      const d = data.data;
      /* Ticks: the import's done list is the starting point; rows in checklist_ticks override it
         (done=true adds, done=false removes), so an un-tick made after the import is kept. */
      const done = new Set(d.checklist.done || []);
      rows(ticks).forEach(t => { if (t.done) done.add(t.item_id); else done.delete(t.item_id); });
      hub = { seed_version: data.seed_version || "", model: d.model, checklist: Object.assign({}, d.checklist, { done: [...done] }), docs: d.docs || {} };
      hub.importDone = (d.checklist.done || []).slice();
      hub.importKen = ((d.model.ken_tracker || {}).state || {}).items || {};
    }
    /* cur.states is read by the admin page's import summary (orphaned states). */
    return { client, hub, ticks: rows(ticks), metrics: rows(metrics), states: rows(states), imported_at: data && data.imported_at };
  }

  async function mountClient(client) {
    cur = { client, hub: null, ticks: [], metrics: [] }; hubState = "loading";
    $$("[data-ws-client]", dash).forEach(x => x.textContent = client.name);
    teardownShared();
    if (window.JipHub && JipHub.reset) JipHub.reset();
    wsRoute();
    try {
      const b = await fetchClientBundle(client);
      cur = b;
      if (b.hub) {
        if (!window.JipHub) await loadScript("/assets/hub-next.js");
        /* hub.js keeps ticks and notes in localStorage per origin, not per client: clear them when
           the client being viewed changes, so one client's local ticks never show on another. */
        /* Since Session 4 the database is the source of truth for ticks, and localStorage is shared by
           every tab on this origin (an admin tab on another client writes the same keys), so the cache
           is dropped before every mount, not only when the client changes. */
        try { ["hub.seed", "hub.checklist", "hub.ken", "hub.notes"].forEach(k => localStorage.removeItem(k)); } catch (e) { }
        lastHubClient = client.id;
        /* Shared ticks: hub.js sees a "db" capability backed by checklist_ticks + Realtime. The
           shim is installed per client and torn down before the next one. */
        shared = makeShared(client, b.hub.importDone, b.ticks, b.hub.importKen, b.states);
        const sh = shared;
        const hv = $("#hubView");
        if (hv && !hv.dataset.tickListener) {
          hv.dataset.tickListener = "1";
          const touch = e => { const t = e.target; if (!t || !t.matches || !shared) return; if (t.matches("input[type=checkbox][data-id]")) shared.touched.add(t.dataset.id); else if (t.matches("select[data-status]")) shared.touchedKen.add(t.dataset.status); else if (t.matches("textarea[data-note]")) shared.touchedKen.add(t.dataset.note); };
          hv.addEventListener("change", touch, true); hv.addEventListener("input", touch, true);
          /* After leaving a note box: hub.js saves the note 900 ms after the last keystroke and hands
             it over 700 ms later, so the catch-up redraw waits past both. */
          hv.addEventListener("focusout", e => { const t = e.target; if (!t || !t.matches || !t.matches("textarea[data-note]") || !shared) return; const sh = shared; setTimeout(() => { const ae = document.activeElement; if (sh === shared && !sh.dead && sh.kenStale && !(ae && ae.matches && ae.matches("#hubView textarea[data-note]"))) sh.emit("ken"); }, 1800); }, true);
        }
        window.claude = { use: cap => Promise.resolve(cap === "db" && shared === sh ? sh.db : null) };
        JipHub.init(b.hub, { main: $("#hubView"), admin: isBuilder(), onRender: () => { refreshCounts(); syncNote(); restoreFocus(); } });
        rtSubscribe(client.id, p => sh.refetch(p && p.data && p.data.table), () => syncNote());
        hubState = "ready"; refreshCounts();
      } else { hubState = "none"; $$(".side .cnt", dash).forEach(el => el.textContent = ""); }
    } catch (e) { hubState = "error"; console.warn("Hub load failed: " + e.message); }
    wsRoute();
  }

  async function mountWorkspace(user) {
    const profR = await rest("profiles", "select=*&user_id=eq." + user.id);
    const prof = rows(profR)[0];
    if (!prof) {
      /* Either the account is locked (every read is refused) or it has no profile yet. A fresh token
         tells them apart: the hook refuses a locked account with its own message, and accountCheck
         then signs the user out with it. */
      if (await accountCheck()) return;
      if (!session) return;
      showApp('<div class="panel"><p>This account is not set up yet. Contact Threaded Automation to have it added to a workspace.</p><p><button class="btn sm" id="out">Sign out</button></p></div>'); $("#out").onclick = () => signOut(); return;
    }
    const clR = await rest("clients", "select=*&order=name.asc");
    me = { user, profile: prof, role: prof.role, clients: rows(clR) };
    dash.innerHTML = $("#wsTemplate").innerHTML;
    if (!isBuilder()) $$("[data-builder-only]", dash).forEach(el => el.remove());
    if (me.role === "admin") dash.dataset.admin = "1"; else { delete dash.dataset.admin; $$("[data-admin-only]", dash).forEach(el => el.remove()); }
    fillUser(dash);
    app.hidden = true; dash.hidden = false; document.body.classList.add("ws-open"); lastPage = null; startAccountChecks();
    /* Which client to show: a client or builder has exactly one; an admin picks, and the pick is remembered for the tab. */
    let client = null;
    if (me.role === "admin") {
      const pick = $("#clientPick"), wrap = pick && pick.closest("[data-admin-only]");
      let want = null; try { want = sessionStorage.getItem(CLIENT_PICK); } catch (e) { }
      client = me.clients.find(c => c.id === want) || me.clients[0] || null;
      if (pick) {
        pick.innerHTML = me.clients.map(c => '<option value="' + esc(c.id) + '"' + (client && c.id === client.id ? " selected" : "") + ">" + esc(c.name) + "</option>").join("");
        wrap.hidden = !me.clients.length;
        pick.addEventListener("change", () => { const c = me.clients.find(x => x.id === pick.value); if (!c) return; try { sessionStorage.setItem(CLIENT_PICK, c.id); } catch (e) { } mountClient(c); });
      }
    } else client = me.clients.find(c => c.id === prof.client_id) || me.clients[0] || null;
    if (client) await mountClient(client);
    else { cur = null; hubState = "none"; wsRoute(); }
    focusStart();
  }
  /* hub.js rebuilds the checklist on every change, which drops keyboard focus to the page body.
     The last focused checkbox is remembered and re-focused after each render, without scrolling. */
  let lastFocus = null;
  /* lastFocus is a selector for the control hub.js will rebuild under the user: a tick box or an
     Inputs Needed status select, re-found by its item id after a render. A note box is not in the
     list: hub.js never re-renders while one is focused, so its text and caret are never at risk.
     Leaving a control on purpose (Tab, a click elsewhere) clears the memory, so a later live update
     cannot pull focus back; a control that vanished in a render fires no focusout, or one for an
     element that is no longer connected, and the memory is kept for restoreFocus. */
  const FOCUSABLE = [["#hubView input[type=checkbox][data-id]", t => "#" + CSS.escape(t.id)], ["#hubView select[data-status]", t => '#hubView select[data-status="' + CSS.escape(t.dataset.status) + '"]']];
  document.addEventListener("focusin", e => { const t = e.target; if (!t || !t.matches) return; for (const [sel, key] of FOCUSABLE) if (t.matches(sel)) { lastFocus = key(t); return; } });
  document.addEventListener("focusout", e => { const t = e.target; if (!t || !t.matches || !FOCUSABLE.some(([sel]) => t.matches(sel))) return; setTimeout(() => { if (t.isConnected) lastFocus = null; }, 0); });
  function restoreFocus() { if (!lastFocus || (document.activeElement && document.activeElement !== document.body)) return; const el = $(lastFocus); if (el) { try { el.focus({ preventScroll: true }); } catch (e) { el.focus(); } } }
  /* After sign-in, focus goes to the page's main heading. On a Build Hub page, which hub.js
     re-renders as soon as the shared store answers, it goes to the first navigation link instead. */
  function focusStart() { const hubShown = $("#hubView") && !$("#hubView").hidden; const h = (!hubShown && $("#dashUi .main h1, #dashUi .main h2")) || $("#side a"); if (!h) return; if (!h.hasAttribute("tabindex") && h.tagName !== "A") h.setAttribute("tabindex", "-1"); try { h.focus({ preventScroll: true }); } catch (e) { h.focus(); } }
  /* The checklist page prints hub.js's own saving note, written for another host; replace it with ours. */
  function syncNote() { const el = $("#hubView .savenote"); if (el && shared) el.textContent = shared.noteFor(); }
  function unmount() { closeMenu(); stopAccountChecks(); teardownShared(); me = null; cur = null; hubState = "none"; lastPage = null; if (window.JipHub && JipHub.reset) JipHub.reset(); dash.hidden = true; dash.innerHTML = ""; document.body.classList.remove("ws-open"); history.replaceState(null, "", location.pathname); }

  function hubMessage(title, text) { return '<div class="page"><h1>' + esc(title) + '</h1><p class="muted">' + esc(text) + "</p></div>"; }
  const viewCtx = () => ({ metrics: cur ? cur.metrics : [], settings: cur ? cur.client : null, clientName: cur && cur.client ? cur.client.short_name || cur.client.name : "" });
  /* Scrolling rule: the main pane goes to the top only when the page changes. A re-render of the
     same page (a tick, a live update, a metrics period button) keeps the reader's place. */
  let lastPage = null;
  const mainPane = () => $("#dashUi .main");
  function wsRoute() {
    if (!me || dash.hidden) return;
    let page = parseRoute(); const view = $("#view"), hubEl = $("#hubView"), crumb = $("#crumb");
    if (!page) { history.replaceState(null, "", "#/dashboard"); page = "dashboard"; }
    if (BUILDER_PAGES[page] && !isBuilder()) { location.replace("#/dashboard"); return; }
    closeMenu();
    if (WS_PAGES[page]) {
      hubEl.hidden = true; view.hidden = false;
      view.innerHTML = page === "dashboard" ? WsNextViews.dashboardHtml(viewCtx()) : page === "metrics" ? WsNextViews.metricsHtml(viewCtx(), metricsPeriod) : $("#tpl-" + page).innerHTML;
      fillUser(view);
      if (page === "support") fillEngagement(view);
      if (page === "settings") fillSettings(view);
      if (page === "metrics") $$("[data-period]", view).forEach(b => b.addEventListener("click", () => { metricsPeriod = b.dataset.period; wsRoute(); }));
      crumb.textContent = WS_PAGES[page];
    } else if (hubReady() && JipHub.has(page)) { view.hidden = true; hubEl.hidden = false; JipHub.render(); crumb.textContent = JipHub.titles[page] || "Build Hub"; }
    else if (hubState === "ready") { location.replace("#/dashboard"); return; }
    else {
      view.hidden = true; hubEl.hidden = false; crumb.textContent = "Build Hub";
      hubEl.innerHTML = hubState === "loading" ? hubMessage("Opening the Build Hub…", "Reading this workspace's hub content from the database.")
        : hubState === "none" ? hubMessage("Nothing here yet", "This workspace has no Build Hub loaded yet. " + (me && me.role === "admin" ? "Import one on the Settings page (Import hub file)." : "Your builder will load it."))
        : hubMessage("Build Hub unavailable", "The hub content could not be read. Sign out and back in, or try again in a moment.");
    }
    setActive(page);
    const navigated = page !== lastPage; lastPage = page; if (navigated) lastFocus = null;
    if (navigated && !/[?&]focus=/.test(location.hash)) { const m = mainPane(); if (m) m.scrollTop = 0; }
  }
  function fillEngagement(el) {
    const card = $("#engagement", el); if (!card) return; if (!hubReady()) { card.hidden = true; return; }
    const M = JipHub.model(), C = JipHub.checklist(), done = (JipHub.state().checklist || {}).done || []; let t = 0, d = 0;
    C.sections.forEach(s => { if (String(s.phase || 2) !== "2") return; s.items.forEach(it => { t++; if (done.indexOf(it.id) >= 0) d++; }); });
    $("[data-eng-phase]", card).textContent = (M.meta.phase || "").split(" — ")[0] || "In progress"; $("[data-eng-progress]", card).textContent = (t ? Math.round(d / t * 100) : 0) + "% · " + d + " of " + t + " items";
    $("[data-eng-gate]", card).textContent = (M.status.next && M.status.next.title) || "—"; $("[data-eng-updated]", card).textContent = M.meta.updated || "—"; card.hidden = false;
  }

  /* Settings: row counts for every account; two-factor and user lock panels for the admin. */
  async function fillSettings(el) {
    const tbl = $("#counts", el), reload = $("#reload", el);
    if (reload) reload.onclick = () => wsRoute();
    const counts = {};
    for (const t of TABLES) { const r = await rest(t, "select=" + (t === "profiles" ? "user_id" : t === "clients" ? "id" : "client_id"), { headers: { Prefer: "count=exact" } }); counts[t] = r.ok ? ((r.headers.get("content-range") || "").split("/")[1] || rows(r).length) : "error " + r.status; }
    if (tbl && tbl.isConnected) tbl.insertAdjacentHTML("beforeend", TABLES.map(t => "<tr><td>" + t + '</td><td class="num">' + esc(counts[t]) + "</td></tr>").join(""));
    if (me.role !== "admin") return;
    const box = $("#admin-panels", el); if (!box) return;
    const user = me.user, verified = (user.factors || []).filter(f => f.status === "verified");
    let h = '<div class="panel" id="mfa"><div class="ph"><h4>Two-factor (authenticator app)</h4><span class="pill ' + (verified.length ? "run" : "planned") + '">' + (verified.length ? "On" : "Off") + "</span></div>"
      + (verified.length
        ? "<p>Enrolled on " + esc(new Date(verified[0].created_at || Date.now()).toLocaleDateString()) + '. Every sign-in now asks for a code, and admin reads and writes need it.</p><div class="actions"><button class="btn sm" id="unenrol">Remove authenticator</button></div>'
        : '<p>Admin reads and writes will require a code once you enrol.</p><div class="actions"><button class="btn sm primary" id="enrol">Enrol an authenticator</button></div>')
      + '<div id="mfa-body"></div><p class="err" id="mfa-err" hidden></p></div>';
    box.innerHTML = h
      + '<div class="panel wide" id="cs"></div><div class="panel wide" id="st"></div><div class="panel wide" id="users"></div>'
      + '<div class="panel wide" id="imp"></div><div class="panel wide" id="log"></div>';
    box.hidden = false;
    const mfaErr = m => { const e = $("#mfa-err"); if (e) { e.textContent = m; e.hidden = !m; } };
    const enrol = $("#enrol");
    if (enrol) enrol.onclick = async () => {
      enrol.disabled = true; mfaErr("");
      /* The factor list from sign-in time is stale once an enrolment was abandoned in this session:
         re-read it, remove every unverified factor, then enrol. A name clash is retried once. */
      const clearUnverified = async () => { const u = await auth("/user"); for (const f of ((u.ok && u.json.factors) || user.factors || []).filter(f => f.status !== "verified")) await auth("/factors/" + f.id, { method: "DELETE" }); };
      const enrolOnce = () => auth("/factors", { method: "POST", body: { factor_type: "totp", friendly_name: "Authenticator", issuer: "Threaded Automation" } });
      await clearUnverified();
      let r = await enrolOnce();
      if (!r.ok && r.status === 422) { await clearUnverified(); r = await enrolOnce(); }
      if (!r.ok) { mfaErr(errMsg(r)); enrol.disabled = false; return; }
      const fac = r.json, totp = fac.totp || {};
      /* What Supabase actually sends as the ready-made QR, for the record (the page no longer uses it). */
      try { console.debug("totp.qr_code starts with: " + String(totp.qr_code || "").slice(0, 60)); } catch (e) { }
      /* The QR is drawn here from the otpauth URI, by assets/qr.js. */
      let qrHtml;
      if (totp.uri && window.TinyQR) {
        try { qrHtml = '<div class="qr" id="qr" data-uri="' + esc(totp.uri) + '">' + TinyQR.toSvg(totp.uri, 4) + "</div>"; }
        catch (e) { qrHtml = '<p class="note warn">The QR code could not be drawn. In your authenticator app choose "enter a key manually" and type the key below.</p>'; }
      } else qrHtml = '<p class="note warn">No QR code is available. In your authenticator app choose "enter a key manually" and type the key below.</p>';
      $("#mfa-body").innerHTML = "<p>Scan this with your authenticator app, then enter the code it shows.</p>" + qrHtml
        + '<p class="muted">Or enter the key by hand: <code>' + esc(totp.secret || "") + "</code></p>"
        + '<form class="inline" id="vf"><input name="code" inputmode="numeric" pattern="[0-9]{6}" placeholder="6-digit code" required><button class="btn sm primary" type="submit">Confirm</button></form>';
      $("#vf").addEventListener("submit", async e => {
        e.preventDefault();
        try { await verifyFactor(fac.id, e.target.code.value.trim()); await render(); } catch (x) { mfaErr(x.message); }
      });
    };
    const un = $("#unenrol");
    if (un) un.onclick = async () => {
      if (!confirm("Remove the authenticator? Sign-in goes back to password only.")) return;
      const r = await auth("/factors/" + verified[0].id, { method: "DELETE" });
      if (!r.ok) return mfaErr(errMsg(r)); await render();
    };
    fillClientSettings(); fillStatusEditor(); fillUsers(); fillImport(); fillLog();
  }

  /* ---------- admin page: helpers ---------- */
  const say = (sel, text, kind) => { const el = $(sel); if (!el) return; el.textContent = text || ""; el.className = "note " + (kind || "muted"); el.hidden = !text; };
  const when = () => new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  /* A refused write under row-level security is "0 rows", not an error. Name the likely cause. */
  const REFUSED = "the database refused the write (admin writes need the second factor once an authenticator is enrolled, and a locked admin cannot write).";
  const clientName = id => { const c = (me && me.clients || []).find(x => x.id === id); return c ? c.short_name || c.name : "—"; };
  const num2 = v => { const t = String(v == null ? "" : v).trim(); if (t === "") return null; if (!/^\d{1,9}(\.\d{1,2})?$/.test(t)) return NaN; return Number(t); };

  /* 1. Client settings: the clients row of the client picked in "Viewing". */
  function fillClientSettings() {
    const el = $("#cs"); if (!el) return; const c = cur && cur.client;
    if (!c) { el.innerHTML = '<div class="ph"><h4>Client settings</h4></div><p class="muted">No client to edit. Create one in the SQL editor first.</p>'; return; }
    const F = [["name", "Name", "text", c.name], ["short_name", "Short name", "text", c.short_name], ["manual_minutes_per_doc", "Manual minutes per document", "num", c.manual_minutes_per_doc], ["reviewer_minutes_per_doc", "Reviewer minutes per document", "num", c.reviewer_minutes_per_doc],
      ["loaded_hourly_rate", "Loaded hourly rate ($)", "num", c.loaded_hourly_rate], ["build_cost", "Build cost ($)", "num", c.build_cost], ["monthly_run_cost", "Monthly run cost ($)", "num", c.monthly_run_cost], ["go_live_date", "Go-live date", "date", c.go_live_date]];
    el.innerHTML = '<div class="ph"><h4>Client settings · ' + esc(c.name) + '</h4><span class="muted small">' + esc(c.slug) + '</span></div>'
      + '<form id="csf" class="fields">' + F.map(f => '<label><span>' + esc(f[1]) + '</span><input name="' + f[0] + '" type="' + (f[2] === "date" ? "date" : "text") + '"' + (f[2] === "num" ? ' inputmode="decimal"' : "") + ' value="' + esc(f[3] == null ? "" : f[3]) + '"' + "></label>").join("")
      + '<div class="actions"><button class="btn sm primary" type="submit">Save settings</button><button class="btn sm" type="button" id="cs-reload">Reload form</button></div></form><p class="note muted" id="cs-msg" hidden></p>'
      + '<p class="note muted">Only the fields you change are sent, and a save is refused if someone else saved first. Numbers are used by the Metrics page the next time it is opened. Saving is recorded in the actions log.</p>';
    /* What the form was filled from: only fields that differ from this are sent, and the row's updated_at
       must still match on the server (a PostgREST filter), so a stale form cannot undo another admin's save. */
    const base = {}; F.forEach(f => { base[f[0]] = f[3] == null ? null : String(f[3]); }); let baseAt = c.updated_at || null;
    const same = (k, v) => { const b = base[k]; if (v == null || b == null) return v == null && b == null; return /_per_doc$|_rate$|_cost$/.test(k) ? Number(v) === Number(b) : String(v) === String(b); };
    const refill = async () => { const r = await rest("clients", "select=*&id=eq." + c.id); const row = rows(r)[0]; if (!row) return say("#cs-msg", "Could not reload: " + (r.ok ? "the row is gone" : errMsg(r)) + ".", "warn"); Object.assign(c, row); const mc = me.clients.find(x => x.id === c.id); if (mc) Object.assign(mc, row); fillClientSettings(); say("#cs-msg", "Reloaded the current values at " + when() + ".", "ok"); };
    $("#cs-reload").onclick = refill;
    $("#csf").addEventListener("submit", async e => {
      e.preventDefault(); const f = e.target, patch = {}, bad = [];
      const name = f.name.value.trim(); if (!name) bad.push("name is required"); else if (name.length > 120) bad.push("name is longer than 120 characters"); else patch.name = name;
      const short = f.short_name.value.trim(); if (short.length > 40) bad.push("short name is longer than 40 characters"); else patch.short_name = short || null;
      for (const k of ["manual_minutes_per_doc", "reviewer_minutes_per_doc", "loaded_hourly_rate", "build_cost", "monthly_run_cost"]) { const v = num2(f[k].value); if (Number.isNaN(v)) bad.push(k.replace(/_/g, " ") + " must be a number with at most two decimals"); else patch[k] = v; }
      if (patch.manual_minutes_per_doc != null && patch.reviewer_minutes_per_doc != null && patch.reviewer_minutes_per_doc > patch.manual_minutes_per_doc) bad.push("reviewer minutes cannot exceed manual minutes");
      const d = f.go_live_date.value.trim(); if (d === "") patch.go_live_date = null; else if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(d + "T00:00:00Z")) || new Date(d + "T00:00:00Z").toISOString().slice(0, 10) !== d) bad.push("go-live date must be a real date (YYYY-MM-DD)"); else patch.go_live_date = d;
      if (bad.length) return say("#cs-msg", "Not saved: " + bad.join("; ") + ".", "warn");
      const changed = {}; for (const k of Object.keys(patch)) if (!same(k, patch[k])) changed[k] = patch[k];
      if (!Object.keys(changed).length) return say("#cs-msg", "Nothing to save: no field changed.", "muted");
      const btn = f.querySelector("button"); btn.disabled = true; say("#cs-msg", "Saving " + Object.keys(changed).map(k => k.replace(/_/g, " ")).join(", ") + "…");
      const r = await rest("clients", "id=eq." + c.id + (baseAt ? "&updated_at=eq." + encodeURIComponent(baseAt) : ""), { method: "PATCH", body: changed, headers: { Prefer: "return=representation" } });
      btn.disabled = false;
      if (!r.ok) return say("#cs-msg", "Not saved: " + errMsg(r) + ".", "warn");
      if (!rows(r).length) {
        /* Zero rows: either the row changed since the form was filled (the updated_at filter matched nothing) or the write was refused. Tell them apart. */
        const now = rows(await rest("clients", "select=updated_at&id=eq." + c.id))[0];
        if (now && baseAt && now.updated_at !== baseAt) return say("#cs-msg", "Not saved: these settings were changed at " + new Date(now.updated_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) + ", after this form was opened (by someone else, or in another window). Click Reload form to see the current values, then make your change again.", "warn");
        return say("#cs-msg", "Not saved: " + REFUSED, "warn");
      }
      const upd = rows(r)[0]; Object.assign(c, upd); const mc = me.clients.find(x => x.id === c.id); if (mc) Object.assign(mc, upd);
      Object.keys(changed).forEach(k => { base[k] = upd[k] == null ? null : String(upd[k]); }); baseAt = upd.updated_at || baseAt;
      $$("[data-ws-client]", dash).forEach(x => x.textContent = c.name); const opt = $("#clientPick option[value=\"" + c.id + "\"]"); if (opt) opt.textContent = c.name;
      say("#cs-msg", "Saved " + Object.keys(changed).map(k => k.replace(/_/g, " ")).join(", ") + " at " + when() + ". The Metrics page uses these values from its next load.", "ok"); fillLog();
    });
  }

  /* 2. Status editor: the status block of the hub copy, written in place by set_client_status. */
  function fillStatusEditor() {
    const el = $("#st"); if (!el) return; const c = cur && cur.client;
    if (!c || !hubReady()) { el.innerHTML = '<div class="ph"><h4>Dashboard status</h4></div><p class="muted">' + (c ? "No hub is loaded for this client yet. Import one below." : "No client to edit.") + "</p>"; return; }
    const M = JipHub.model(), st = M.status || {}, meta = M.meta || {};
    const t = (o, k) => esc(((o || {})[k]) || "");
    el.innerHTML = '<div class="ph"><h4>Dashboard status · ' + esc(c.name) + '</h4><span class="muted small">release ' + esc(meta.release || "—") + "</span></div>"
      + '<form id="stf" class="fields">'
      + '<label><span>Just finished (title)</span><input name="now_title" value="' + t(st.now, "title") + '"></label><label><span>Just finished (detail)</span><input name="now_detail" value="' + t(st.now, "detail") + '"></label>'
      + '<label><span>Next gate (title)</span><input name="next_title" value="' + t(st.next, "title") + '"></label><label><span>Next gate (detail)</span><input name="next_detail" value="' + t(st.next, "detail") + '"></label>'
      + '<label><span>Waiting on ' + esc(c.short_name || c.name) + ' (one per line)</span><textarea name="waiting_ken" rows="3">' + esc((st.waiting_ken || []).join("\n")) + "</textarea></label>"
      + '<label><span>Waiting on the builder (one per line)</span><textarea name="waiting_you" rows="3">' + esc((st.waiting_you || []).join("\n")) + "</textarea></label>"
      + '<label><span>Shown as "last update"</span><input name="updated" value="' + esc(meta.updated || "") + '" placeholder="Dec 24, 2026"></label>'
      + '<div class="actions"><button class="btn sm primary" type="submit">Save status</button></div></form><p class="note muted" id="st-msg" hidden></p>'
      + '<p class="note muted">Shown on the Dashboard and Support pages for this client on their next load. The rest of the hub copy is untouched.</p>';
    $("#stf").addEventListener("submit", async e => {
      e.preventDefault(); const f = e.target, bad = [];
      const lines = v => v.split("\n").map(x => x.trim()).filter(Boolean);
      const v = k => f[k].value.trim();
      ["now_title", "next_title"].forEach(k => { if (v(k).length > 200) bad.push(k.replace("_", " ") + " is longer than 200 characters"); });
      if (!v("next_title")) bad.push("the next gate needs a title");
      if (v("updated").length > 40) bad.push("last update is longer than 40 characters");
      if (bad.length) return say("#st-msg", "Not saved: " + bad.join("; ") + ".", "warn");
      const status = { now: { title: v("now_title"), detail: v("now_detail") }, next: { title: v("next_title"), detail: v("next_detail") }, waiting_ken: lines(f.waiting_ken.value), waiting_you: lines(f.waiting_you.value) };
      const btn = f.querySelector("button"); btn.disabled = true; say("#st-msg", "Saving…");
      const r = await rpc("set_client_status", { _client_id: c.id, _status: status, _meta: { updated: v("updated") } });
      btn.disabled = false;
      if (!r.ok) return say("#st-msg", "Not saved: " + errMsg(r) + ".", "warn");
      const out = r.json || {}; if (out.status) M.status = out.status; if (out.meta) M.meta = out.meta;
      say("#st-msg", "Saved at " + when() + ". Viewers see it on their next load.", "ok"); fillLog();
    });
  }

  /* 3. Users: role and client, lock and unlock, send a reset email. Own row stays read-only. */
  async function fillUsers() {
    const el = $("#users"); if (!el) return;
    const r = await rest("profiles", "select=user_id,display_name,email,role,locked,client_id&order=display_name");
    const list = rows(r); el.dataset.users = JSON.stringify(list.map(u => ({ id: u.user_id, name: u.display_name, email: u.email })));
    const copts = sel => '<option value=""' + (!sel ? " selected" : "") + '>— none —</option>' + (me.clients || []).map(c => '<option value="' + esc(c.id) + '"' + (c.id === sel ? " selected" : "") + ">" + esc(c.short_name || c.name) + "</option>").join("");
    const ropts = sel => ["client", "builder", "admin"].map(x => '<option value="' + x + '"' + (x === sel ? " selected" : "") + ">" + x + "</option>").join("");
    el.innerHTML = '<div class="ph"><h4>Users</h4><span class="muted small">' + list.length + "</span></div>" + (r.ok ? "" : '<p class="note warn">Could not read users: ' + esc(errMsg(r)) + "</p>")
      + '<div class="scrollx"><table class="plain"><tr><th>User</th><th>Role</th><th>Client</th><th>Locked</th><th></th></tr>'
      + list.map(u => { const own = u.user_id === me.user.id; return '<tr data-user="' + esc(u.user_id) + '"><td>' + esc(u.display_name || u.user_id.slice(0, 8)) + '<br><span class="muted small">' + esc(u.email || "no email") + "</span></td>"
        + "<td>" + (own ? esc(u.role) + ' <span class="muted">(you)</span>' : '<select data-role>' + ropts(u.role) + "</select>") + "</td>"
        + "<td>" + (own ? esc(clientName(u.client_id)) : '<select data-client>' + copts(u.client_id) + "</select>") + "</td>"
        + "<td>" + (u.locked ? '<span class="warn">yes</span>' : "no") + "</td>"
        + '<td class="actions" style="margin:0">' + (own ? "" : '<button class="btn sm" data-save hidden>Save</button><button class="btn sm" data-lock="' + esc(u.user_id) + '" data-to="' + (u.locked ? "false" : "true") + '">' + (u.locked ? "Unlock" : "Lock") + "</button>")
        + (u.email ? '<button class="btn sm" data-reset="' + esc(u.email) + '">Send reset email</button>' : "") + "</td></tr>"; }).join("")
      + '</table></div><p class="note muted" id="users-msg" hidden></p><p class="note muted">Lock, role and client are enforced in the database: a locked user gets no new token and sees no rows; you cannot lock or demote yourself. The reset email goes through Supabase Auth with the publishable key; no secret is involved. Inviting a new user is not here: it needs the service key behind an Edge Function.</p>';
    const seen = m => { if (!m) return; const e = $("#users-msg"); e.textContent = m.text; e.className = "note " + m.kind; e.hidden = false; };
    seen(fillUsers.last); fillUsers.last = null;
    $$("tr[data-user]", el).forEach(tr => {
      const id = tr.dataset.user, u = list.find(x => x.user_id === id), save = $("[data-save]", tr);
      const changed = () => { const rs = $("[data-role]", tr), cs = $("[data-client]", tr); return rs && (rs.value !== u.role || (cs.value || null) !== (u.client_id || null)); };
      $$("select", tr).forEach(sl => sl.addEventListener("change", () => { save.hidden = !changed(); }));
      if (save) save.onclick = async () => {
        save.disabled = true; const body = { role: $("[data-role]", tr).value, client_id: $("[data-client]", tr).value || null };
        if (body.role !== "admin" && !body.client_id) { save.disabled = false; return say("#users-msg", "Not saved: a client or builder needs a client.", "warn"); }
        const r2 = await rest("profiles", "user_id=eq." + id, { method: "PATCH", body, headers: { Prefer: "return=representation" } });
        save.disabled = false;
        if (!r2.ok) return say("#users-msg", "Not saved: " + errMsg(r2) + ".", "warn");
        if (!rows(r2).length) return say("#users-msg", "Not saved: " + REFUSED, "warn");
        fillUsers.last = { text: "Saved at " + when() + ": " + (u.display_name || u.email) + " is now " + body.role + (body.client_id ? " of " + clientName(body.client_id) : "") + ". They see it on their next sign-in or token refresh (within an hour).", kind: "ok" };
        fillUsers(); fillLog();
      };
      const lock = $("[data-lock]", tr);
      if (lock) lock.onclick = async () => {
        lock.disabled = true;
        const r2 = await rest("profiles", "user_id=eq." + id, { method: "PATCH", body: { locked: lock.dataset.to === "true" }, headers: { Prefer: "return=representation" } });
        if (!r2.ok) { lock.disabled = false; return say("#users-msg", "Not saved: " + errMsg(r2) + ".", "warn"); }
        if (!rows(r2).length) { lock.disabled = false; return say("#users-msg", "Not saved: " + REFUSED, "warn"); }
        fillUsers.last = { text: (lock.dataset.to === "true" ? "Locked " : "Unlocked ") + (u.display_name || u.email) + " at " + when() + ".", kind: "ok" };
        fillUsers(); fillLog();
      };
      const reset = $("[data-reset]", tr);
      if (reset) reset.onclick = async () => {
        if (!confirm("Send a password-reset email to " + reset.dataset.reset + "?")) return;
        reset.disabled = true;
        const redirect = location.origin + location.pathname;
        let t = null; if (captcha.on()) { say("#users-msg", "Complete the CAPTCHA below to send the email."); let box = $("#users-captcha"); if (!box) { box = document.createElement("div"); box.id = "users-captcha"; box.className = "captcha"; $("#users-msg").after(box); } try { t = await captcha.token(box); box.innerHTML = ""; } catch (x) { reset.disabled = false; return say("#users-msg", "Not sent: " + x.message, "warn"); } }
        const r2 = await auth("/recover?redirect_to=" + encodeURIComponent(redirect), { method: "POST", body: captcha.body({ email: reset.dataset.reset }, t), token: CFG.key });
        reset.disabled = false;
        if (!r2.ok) return say("#users-msg", "Not sent: " + errMsg(r2) + ".", "warn");
        await rest("admin_actions", "", { method: "POST", body: { actor: me.user.id, action: "user.reset_email", client_id: u.client_id || null, detail: { user_id: id, email: reset.dataset.reset } }, headers: { Prefer: "return=minimal" } });
        say("#users-msg", "Reset email sent to " + reset.dataset.reset + " at " + when() + ". The link opens this page and only lets them set a new password.", "ok"); fillLog();
      };
    });
  }

  /* 4. Import hub file: parse, trim, summarise, and write only on Confirm. Restore swaps back. */
  let pendingImport = null;   /* the chosen hub file ({ name, size, raw }); kept across a client switch and re-summarised for the client now picked */
  async function fillImport() {
    const el = $("#imp"); if (!el) return; const c = cur && cur.client;
    if (!c) { el.innerHTML = '<div class="ph"><h4>Import hub file</h4></div><p class="muted">No client to import into.</p>'; return; }
    const prevR = await rest("client_data_previous", "select=seed_version,replaced_at,release:data->model->meta->>release&client_id=eq." + c.id);
    if (!el.isConnected) return;   /* the panels were redrawn while the previous copy was being read: the newer call owns the page */
    const prev = rows(prevR)[0] || null; const curHub = hubReady() ? JipHub.model() : null, curMeta = (curHub && curHub.meta) || {};
    el.innerHTML = '<div class="ph"><h4>Import hub file · ' + esc(c.name) + '</h4><span class="muted small">current: ' + esc(curHub ? (curMeta.release || "?") + " · seed " + (cur.hub.seed_version || "?") : "none loaded") + "</span></div>"
      + '<p>Choose the composed <code>hub.json</code> for this client. The same trims as <code>tools/hub-compose.mjs</code> are applied here, a summary is shown, and nothing is written until you confirm.</p>'
      + '<p><input type="file" id="hubfile" accept=".json,application/json">' + (pendingImport ? ' <span class="muted small" id="imp-kept">Using the file chosen before the client switch: ' + esc(pendingImport.name) + "</span>" : "") + '</p><div id="imp-sum"></div><p class="note muted" id="imp-msg" hidden></p>'
      + (prev ? '<div class="actions"><button class="btn sm" id="restore">Restore previous copy (' + esc(prev.release || "?") + ")</button><span class=\"muted small\">seed " + esc(prev.seed_version || "?") + ", replaced " + esc(new Date(prev.replaced_at).toLocaleString()) + "</span></div>" : '<p class="note muted">No previous copy is kept yet; the first import keeps the current one.</p>');
    const restore = $("#restore", el);
    if (restore) restore.onclick = async () => {
      if (!confirm("Restore the previous copy? The current one is kept in its place, so this can be undone the same way.")) return;
      restore.disabled = true; say("#imp-msg", "Restoring…");
      const r = await rpc("restore_client_data", { _client_id: c.id });
      if (!r.ok) { restore.disabled = false; return say("#imp-msg", "Not restored: " + errMsg(r) + ".", "warn"); }
      say("#imp-msg", "Restored seed " + ((r.json || {}).seed_version || "") + ". Reloading…", "ok"); fillLog(); await mountClient(c);
    };
    /* Summarise the kept file against the client now picked. The raw object is cloned first because the trim works in place. */
    const summarise = async () => {
      const file = { name: pendingImport.name, size: pendingImport.size }, raw = JSON.parse(JSON.stringify(pendingImport.raw)); const sum = $("#imp-sum"); sum.innerHTML = ""; say("#imp-msg", "");
      if (!window.HubTrim) return say("#imp-msg", "The trim script did not load; reload the page.", "warn");
      const report = HubTrim.trimReport(raw), hub = HubTrim.trimHub(raw);
      if (!hub.seed_version) { const rel = (hub.model.meta && hub.model.meta.release) || "r"; hub.seed_version = new Date().toISOString().slice(0, 10) + "-" + String(rel).toLowerCase().replace(/[^a-z0-9]+/g, "-") + "-page"; }
      const missing = HubTrim.checkHub(hub);
      if (missing.length) return say("#imp-msg", "Not imported: the file is missing " + missing.join(", ") + ".", "warn");
      const m = hub.model, ck = hub.checklist; const items = ck.sections.reduce((n, s) => n + (s.items || []).length, 0);
      const kenIds = new Set(); (m.ken_tracker.groups || []).forEach(g => (g.items || []).forEach(it => kenIds.add(it.id)));
      const ckIds = new Set(); ck.sections.forEach(s => (s.items || []).forEach(it => ckIds.add(it.id)));
      const curCk = hubReady() ? JipHub.checklist() : null, curIds = new Set(); if (curCk) curCk.sections.forEach(s => (s.items || []).forEach(it => curIds.add(it.id)));
      const curKen = new Set(); if (curHub) (curHub.ken_tracker.groups || []).forEach(g => (g.items || []).forEach(it => curKen.add(it.id)));
      const added = [...ckIds].filter(id => !curIds.has(id)).length, removed = [...curIds].filter(id => !ckIds.has(id)).length;
      /* Read the shared rows now rather than from the mount-time bundle: ticks and states change live. */
      const [tk, stt] = await Promise.all([rest("checklist_ticks", "select=item_id&client_id=eq." + c.id), rest("input_states", "select=item_id&client_id=eq." + c.id)]);
      const orphanTicks = rows(tk).filter(t => !ckIds.has(t.item_id)).length, orphanStates = rows(stt).filter(t => !kenIds.has(t.item_id)).length;
      const wf = m.nodes.filter(n => n.kind === "workflow").length, tb = m.nodes.filter(n => n.kind === "table").length;
      const row = (k, v) => "<tr><td>" + esc(k) + "</td><td>" + v + "</td></tr>";
      const arrow = (a, b) => esc(a == null ? "—" : a) + (String(a) === String(b) ? "" : " → <b>" + esc(b) + "</b>");
      sum.innerHTML = '<table class="plain">' + row("File", esc(file.name) + " · " + Math.round(file.size / 1024) + " KB")
        + row("Release", arrow(curMeta.release, m.meta.release)) + row("Updated", arrow(curMeta.updated, m.meta.updated)) + row("Seed version", arrow(cur.hub ? cur.hub.seed_version : null, hub.seed_version))
        + row("Nodes", arrow(curHub ? curHub.nodes.length : null, m.nodes.length) + " · " + wf + " workflows, " + tb + " tables")
        + row("Checklist items", arrow(curCk ? [...curIds].length : null, items) + (curCk ? " · " + added + " added, " + removed + " removed" : ""))
        + row("Inputs needed items", arrow(curHub ? curKen.size : null, kenIds.size))
        + row("Trimmed", (report.removed.length ? "removed " + report.removed.join(", ") : "no private sections present") + "; " + report.docEntries + " document archive entries dropped" + (report.archive ? "; " + report.archive + " archive files dropped" : "") + (report.asks.length ? '; asks section titled "' + esc(report.asks[0]) + '"' : ""))
        + row("Shared data for items that no longer exist", orphanTicks + " tick(s), " + orphanStates + " input state(s) — kept in the database, ignored by the page")
        + "</table>" + '<div class="actions"><button class="btn sm primary" id="imp-go">Confirm import</button><button class="btn sm" id="imp-cancel">Cancel</button></div>'
        + '<p class="note muted">Confirming keeps the current copy as the previous one (' + esc(curMeta.release || "none") + ") so one click restores it.</p>";
      if (!sum.isConnected) return;   /* the panel was redrawn (a client switch) while the shared rows were being read: the newer summarise owns the page */
      $("#imp-cancel", sum).onclick = () => { pendingImport = null; sum.innerHTML = ""; const inp = $("#hubfile"); if (inp) inp.value = ""; const k = $("#imp-kept"); if (k) k.remove(); };
      $("#imp-go", sum).onclick = async () => {
        $("#imp-go").disabled = true; say("#imp-msg", "Importing…");
        const r = await rpc("import_client_data", { _client_id: c.id, _seed_version: hub.seed_version, _data: { model: hub.model, checklist: hub.checklist, docs: hub.docs || {} } });
        if (!r.ok) { $("#imp-go").disabled = false; return say("#imp-msg", "Not imported: " + errMsg(r) + ".", "warn"); }
        say("#imp-msg", "Imported " + esc(m.meta.release || "") + " (seed " + hub.seed_version + "). Previous copy kept" + ((r.json || {}).previous_seed_version ? " (seed " + (r.json || {}).previous_seed_version + ")" : "") + ". Reloading…", "ok");
        pendingImport = null; fillLog(); await mountClient(c);
      };
    };
    $("#hubfile", el).addEventListener("change", async e => {
      const file = e.target.files && e.target.files[0]; $("#imp-sum").innerHTML = ""; say("#imp-msg", "");
      if (!file) return;
      let raw; try { raw = JSON.parse(await file.text()); } catch (x) { return say("#imp-msg", "Not a JSON file: " + x.message, "warn"); }
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return say("#imp-msg", "The file is not a hub object.", "warn");
      pendingImport = { name: file.name, size: file.size, raw }; await summarise();
    });
    if (pendingImport) await summarise();
  }

  /* 5. The record of admin actions, newest first. Written by triggers and functions; admins read. */
  async function fillLog() {
    const el = $("#log"); if (!el) return;
    const r = await rest("admin_actions", "select=id,at,actor,action,client_id,detail&order=id.desc&limit=30");
    let users = []; try { users = JSON.parse(($("#users") || {}).dataset.users || "[]"); } catch (e) { }
    const who = id => { if (!id) return "system"; if (me.user.id === id) return "you"; const u = users.find(x => x.id === id); return u ? (u.name || u.email || id.slice(0, 8)) : id.slice(0, 8); };
    const what = a => { const d = a.detail || {}; switch (a.action) {
      case "client.settings": return "settings: " + Object.keys(d).map(k => k + " " + fmtV(d[k].from) + " → " + fmtV(d[k].to)).join(", ");
      case "user.update": return "user " + (d.email || (d.user_id || "").slice(0, 8)) + ": " + Object.keys(d).filter(k => k !== "user_id" && k !== "email").map(k => k + " " + fmtV(d[k].from) + " → " + fmtV(d[k].to)).join(", ");
      case "status.edit": return "status: " + ((d.status_keys || []).concat((d.meta_keys || []).map(k => "meta." + k))).join(", ");
      case "hub.import": return "imported " + (d.release || "") + " (seed " + (d.seed_version || "") + (d.replaced_seed_version ? ", replaced " + d.replaced_seed_version : "") + ")";
      case "hub.restore": return "restored " + (d.release || "") + " (seed " + (d.seed_version || "") + ")";
      case "user.reset_email": return "reset email to " + (d.email || "");
      default: return a.action; } };
    const fmtV = v => v == null ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v);
    el.innerHTML = '<div class="ph"><h4>Admin actions</h4><span class="muted small">last 30</span></div>' + (r.ok ? "" : '<p class="note warn">Could not read the log: ' + esc(errMsg(r)) + "</p>")
      + '<div class="scrollx"><table class="plain" id="log-rows"><tr><th>When</th><th>Who</th><th>Client</th><th>What</th></tr>'
      + rows(r).map(a => "<tr><td class=\"mono small\" style=\"white-space:nowrap\">" + esc(new Date(a.at).toLocaleString()) + "</td><td>" + esc(who(a.actor)) + "</td><td>" + esc(a.client_id ? clientName(a.client_id) : "—") + "</td><td>" + esc(what(a)) + "</td></tr>").join("")
      + (rows(r).length ? "" : '<tr><td colspan="4" class="muted">Nothing recorded yet.</td></tr>') + "</table></div>";
  }

  /* ---------- router ---------- */
  function hashParams() { const h = location.hash.replace(/^#/, ""); return new URLSearchParams(h.includes("=") && !h.startsWith("/") ? h : ""); }
  async function render(opts) {
    const hp = hashParams();
    if (hp.get("error")) { history.replaceState(null, "", location.pathname); save(null); unmount(); return viewSignIn({ error: hp.get("error_description") || hp.get("error_code") || hp.get("error") }); }
    if (hp.get("access_token") && hp.get("type") === "recovery") {
      save({ access_token: hp.get("access_token"), refresh_token: hp.get("refresh_token"), expires_at: Number(hp.get("expires_at")) || (Math.floor(Date.now() / 1000) + Number(hp.get("expires_in") || 3600)), user: null });
      history.replaceState(null, "", location.pathname);
      try { sessionStorage.setItem(RECOVERY, "1"); } catch (e) { }
      return viewSetPassword();
    }
    if (!load()) { unmount(); return viewSignIn(opts); }
    /* A reset link is a one-time sign-in. Until a new password is saved, this tab may only set one. */
    let recovering = false; try { recovering = sessionStorage.getItem(RECOVERY) === "1"; } catch (e) { }
    if (recovering) { unmount(); return viewSetPassword(); }
    if (session.expires_at && session.expires_at * 1000 < Date.now() + 5000) { try { await refresh(); } catch (e) { unmount(); return viewSignIn({ error: e.message }); } }
    let user;
    try { user = await getUser(); } catch (e) { save(null); unmount(); return viewSignIn({ error: e.message }); }
    session.user = user; save(session);
    const verified = (user.factors || []).filter(f => f.status === "verified" && f.factor_type === "totp");
    if (verified.length && (claims().aal || "aal1") !== "aal2") { unmount(); return viewChallenge(verified[0]); }
    return mountWorkspace(user);
  }
  /* A fetch that fails while the workspace is being mounted (the connection dropped, or the page is
     being left) must not end as an unhandled rejection: say so, with a way to try again. */
  const guarded = p => p.catch(e => { console.debug("render stopped: " + e.message); if (!me) { dash.hidden = true; app.hidden = false; app.innerHTML = '<div class="ws-signin"><div class="signin"><span class="tag">' + esc(TAG) + '</span><h2>Could not load</h2><p class="err" role="alert">' + esc(e.message) + '</p><p class="note"><a href="#" id="again">Try again</a></p></div></div>'; const a = $("#again"); if (a) a.onclick = ev => { ev.preventDefault(); guarded(render()); }; } });
  window.addEventListener("hashchange", () => { if (hashParams().get("access_token") || hashParams().get("error")) guarded(render()); else wsRoute(); });
  loadConfig().then(() => {
    const problem = configProblem();
    if (problem) { app.innerHTML = '<div class="ws-signin"><div class="signin"><span class="tag">' + esc(TAG) + '</span><h2>Not configured</h2><p class="err" role="alert" id="cfg-err">' + esc(problem) + "</p></div></div>"; return; }
    document.documentElement.dataset.wsProject = CFG.project;
    guarded(render());
  });
})();
