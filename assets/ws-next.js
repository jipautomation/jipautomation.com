/* Workspace (next): server-checked sign-in against Supabase Auth, plain fetch, no library.
   Loaded only by workspace-next.html (a test page). The live site does not load this file.

   Flow: sign in with email + password -> (second factor if enrolled) -> dashboard that shows the
   profile row, the token's claims and the row counts the user can see. Also: forgot password,
   set a new password from the email link, two-factor enrolment for admins, admin lock/unlock.
   Session (tokens) lives in sessionStorage, so closing the tab signs out. */
(function () {
  "use strict";
  const CFG = Object.assign({
    url: "https://pubdptxwqkffvmptmtmk.supabase.co",
    key: "sb_publishable_yCMyhT-AB8lUMGHk1dJixQ_RdA24mNy"
  }, window.WS_NEXT_CONFIG || {});
  const SESSION = "ws-next-session";
  const TABLES = ["clients", "profiles", "client_data", "metrics_daily", "checklist_ticks"];
  const app = document.getElementById("app");
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  let session = null, refreshTimer = null;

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
  const rest = (t, q, o) => call("/rest/v1/" + t + (q ? "?" + q : ""), o);

  async function signIn(email, password) {
    const r = await auth("/token?grant_type=password", { method: "POST", body: { email, password }, token: CFG.key });
    if (!r.ok) throw new Error(errMsg(r));
    save(fromTokenResponse(r.json));
  }
  async function refresh() {
    if (!session || !session.refresh_token) return;
    const r = await auth("/token?grant_type=refresh_token", { method: "POST", body: { refresh_token: session.refresh_token }, token: CFG.key });
    if (!r.ok) { save(null); render(); throw new Error(errMsg(r)); }
    save(fromTokenResponse(r.json));
  }
  async function signOut(msg) {
    if (session) { try { await auth("/logout", { method: "POST", body: {} }); } catch (e) { } }
    save(null); render(msg ? { notice: msg } : null);
  }
  async function getUser() { const r = await auth("/user"); if (!r.ok) throw new Error(errMsg(r)); return r.json; }

  /* ---------- views ---------- */
  function shell(title, inner, note) {
    return '<div class="ws-signin"><form class="signin" id="f" novalidate><span class="tag">Client workspace · next</span><h2>' + esc(title) + '</h2>' + inner
      + '<p class="err" id="err" role="alert" hidden></p>' + (note || "") + "</form></div>";
  }
  function showErr(m) { const e = document.getElementById("err"); if (e) { e.textContent = m; e.hidden = false; } }

  function viewSignIn(opts) {
    app.innerHTML = shell("Sign in", (opts && opts.notice ? '<p class="note ok">' + esc(opts.notice) + "</p>" : "")
      + '<label>Email<input name="email" type="email" autocomplete="username" required></label>'
      + '<label>Password<input name="password" type="password" autocomplete="current-password" required></label>'
      + '<button class="btn primary" type="submit">Sign in</button>'
      + '<p class="note"><a href="#forgot" id="forgot">Forgot your password?</a></p>');
    if (opts && opts.error) showErr(opts.error);
    const f = document.getElementById("f");
    f.addEventListener("submit", async e => {
      e.preventDefault(); const b = f.querySelector("button"); b.disabled = true; b.textContent = "Checking…";
      try { await signIn(f.email.value.trim().toLowerCase(), f.password.value); await render(); }
      catch (x) { showErr(x.message); b.disabled = false; b.textContent = "Sign in"; f.password.value = ""; }
    });
    document.getElementById("forgot").addEventListener("click", e => { e.preventDefault(); viewForgot(); });
  }

  function viewForgot() {
    app.innerHTML = shell("Reset your password", '<p>Enter your email. If it has an account, a link to set a new password is sent to it.</p>'
      + '<label>Email<input name="email" type="email" autocomplete="username" required></label>'
      + '<button class="btn primary" type="submit">Send the link</button>'
      + '<p class="note"><a href="#signin" id="back">Back to sign in</a></p>');
    const f = document.getElementById("f");
    f.addEventListener("submit", async e => {
      e.preventDefault(); const b = f.querySelector("button"); b.disabled = true;
      const redirect = location.origin + location.pathname;
      const r = await auth("/recover?redirect_to=" + encodeURIComponent(redirect), { method: "POST", body: { email: f.email.value.trim().toLowerCase() }, token: CFG.key });
      if (r.ok) viewSignIn({ notice: "If that address has an account, the link is on its way. It lands back on this page." });
      else { showErr(errMsg(r)); b.disabled = false; }
    });
    document.getElementById("back").addEventListener("click", e => { e.preventDefault(); viewSignIn(); });
  }

  function viewSetPassword() {
    app.innerHTML = shell("Set a new password", '<p>Choose a new password of at least 12 characters.</p>'
      + '<label>New password<input name="p1" type="password" autocomplete="new-password" minlength="12" required></label>'
      + '<label>Again<input name="p2" type="password" autocomplete="new-password" minlength="12" required></label>'
      + '<button class="btn primary" type="submit">Save password</button>');
    const f = document.getElementById("f");
    f.addEventListener("submit", async e => {
      e.preventDefault();
      if (f.p1.value.length < 12) return showErr("At least 12 characters.");
      if (f.p1.value !== f.p2.value) return showErr("The two entries differ.");
      const r = await auth("/user", { method: "PUT", body: { password: f.p1.value } });
      if (!r.ok) return showErr(errMsg(r));
      await signOut("Password saved. Sign in with it.");
    });
  }

  async function viewChallenge(factor) {
    app.innerHTML = shell("Second factor", '<p>Enter the 6-digit code from your authenticator app.</p>'
      + '<label>Code<input name="code" inputmode="numeric" pattern="[0-9]{6}" autocomplete="one-time-code" required></label>'
      + '<button class="btn primary" type="submit">Verify</button>'
      + '<p class="note"><a href="#signout" id="out">Sign out</a></p>');
    const f = document.getElementById("f");
    f.addEventListener("submit", async e => {
      e.preventDefault();
      try { await verifyFactor(factor.id, f.code.value.trim()); await render(); }
      catch (x) { showErr(x.message); f.code.value = ""; }
    });
    document.getElementById("out").addEventListener("click", e => { e.preventDefault(); signOut(); });
  }

  /* The enrol response gives the QR as a data URL wrapping SVG text, which can start with an
     XML declaration and a comment before <svg> and holds '#' in fill colours. A URL reads '#'
     as a fragment, so the image breaks. Re-encode every non-base64 image/svg+xml data URL. */
  function qrSvgText(q) {
    const m = String(q || "").match(/^data:image\/svg\+xml((?:;[^;,]*)*),([\s\S]*)$/i);
    if (!m || /;base64/i.test(m[1])) return null;
    let svg = m[2]; try { svg = decodeURIComponent(svg); } catch (e) { }
    return svg;
  }
  function qrSrc(q) {
    const svg = qrSvgText(q);
    return svg === null ? (q || "") : "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  }
  /* Fallback when the image still fails: inline the <svg> element itself (scripts and event
     attributes stripped), or say to use the key. */
  function qrFallback(img, q) {
    let svg = qrSvgText(q);
    if (svg === null && /^data:image\/svg\+xml;base64,/i.test(q || "")) { try { svg = atob(q.split(",")[1]); } catch (e) { svg = null; } }
    let el = null;
    if (svg) {
      try {
        const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
        el = doc.querySelector("svg");
        if (el) { el.querySelectorAll("script, foreignObject").forEach(n => n.remove()); el.querySelectorAll("*").forEach(n => { for (const a of [...n.attributes]) if (/^on/i.test(a.name) || /^(href|xlink:href)$/i.test(a.name) && /^\s*(javascript|data):/i.test(a.value)) n.removeAttribute(a.name); }); }
      } catch (e) { el = null; }
    }
    const wrap = document.createElement("div");
    if (el) { el.classList.add("qr"); el.setAttribute("role", "img"); el.setAttribute("aria-label", "QR code"); el.removeAttribute("width"); el.removeAttribute("height"); wrap.appendChild(document.importNode(el, true)); }
    else { wrap.className = "note warn"; wrap.textContent = "The QR code could not be shown. In your authenticator app choose \"enter a key manually\" and type the key below."; }
    img.replaceWith(wrap);
  }

  async function verifyFactor(factorId, code) {
    const c = await auth("/factors/" + factorId + "/challenge", { method: "POST", body: {} });
    if (!c.ok) throw new Error(errMsg(c));
    const v = await auth("/factors/" + factorId + "/verify", { method: "POST", body: { challenge_id: c.json.id, code } });
    if (!v.ok) throw new Error(errMsg(v));
    save(fromTokenResponse(v.json));
  }

  async function viewDashboard(user) {
    const cl = claims();
    const profR = await rest("profiles", "select=*&user_id=eq." + user.id);
    const prof = (profR.json || [])[0];
    if (!prof) { app.innerHTML = '<div class="panel"><p>No profile row is visible for this user. Was seed 0002 run?</p><p><button class="btn sm" id="out">Sign out</button></p></div>'; document.getElementById("out").onclick = () => signOut(); return; }
    let clientName = "—";
    if (prof.client_id) { const c = await rest("clients", "select=name&id=eq." + prof.client_id); clientName = ((c.json || [])[0] || {}).name || "(not visible)"; }
    const counts = {};
    for (const t of TABLES) { const r = await rest(t, "select=" + (t === "profiles" ? "user_id" : t === "clients" ? "id" : "client_id"), { headers: { Prefer: "count=exact" } }); counts[t] = r.ok ? ((r.headers.get("content-range") || "").split("/")[1] || (r.json || []).length) : "error " + r.status; }
    const verified = (user.factors || []).filter(f => f.status === "verified");
    const hookOn = typeof cl.user_role === "string";
    let h = '<div class="panel"><div class="ph"><h4>Signed in</h4><span class="pill run">' + esc(prof.role) + "</span></div><div class=\"kv\">"
      + '<div class="r"><span>Email</span><b>' + esc(user.email) + "</b></div>"
      + '<div class="r"><span>Role (profile row)</span><b>' + esc(prof.role) + "</b></div>"
      + '<div class="r"><span>Client (profile row)</span><b>' + esc(clientName) + "</b></div>"
      + '<div class="r"><span>Role (token claim)</span><b>' + (hookOn ? esc(cl.user_role) : '<span class="warn">missing: the access-token hook is not enabled</span>') + "</b></div>"
      + '<div class="r"><span>Locked</span><b>' + (prof.locked ? '<span class="warn">yes</span>' : "no") + "</b></div>"
      + '<div class="r" style="border:0"><span>Assurance level</span><b>' + esc(cl.aal || "aal1") + (verified.length ? " · authenticator enrolled" : " · no authenticator") + "</b></div></div>"
      + '<div class="actions"><button class="btn sm" id="out">Sign out</button><button class="btn sm" id="reload">Refresh counts</button></div></div>';
    h += '<div class="next-grid"><div class="panel"><div class="ph"><h4>Rows this user can see</h4></div><table><tr><th>Table</th><th style="text-align:right">Rows</th></tr>'
      + TABLES.map(t => "<tr><td>" + t + '</td><td class="num">' + esc(counts[t]) + "</td></tr>").join("") + "</table><p class=\"note muted\">Counted by the Data API under this user's token. Anyone signed out sees 0 everywhere.</p></div>";
    if (prof.role === "admin") {
      h += '<div class="panel" id="mfa"><div class="ph"><h4>Two-factor (authenticator app)</h4><span class="pill ' + (verified.length ? "run" : "planned") + '">' + (verified.length ? "On" : "Off") + "</span></div>"
        + (verified.length
          ? '<p>Enrolled on ' + esc(new Date(verified[0].created_at || Date.now()).toLocaleDateString()) + '. Every sign-in now asks for a code, and admin writes need it.</p><div class="actions"><button class="btn sm" id="unenrol">Remove authenticator</button></div>'
          : '<p>Admin writes will require a code once you enrol.</p><div class="actions"><button class="btn sm primary" id="enrol">Enrol an authenticator</button></div>')
        + '<div id="mfa-body"></div><p class="err" id="mfa-err" hidden></p></div>';
      const users = await rest("profiles", "select=user_id,display_name,role,locked,client_id&order=display_name");
      h += '<div class="panel" id="users"><div class="ph"><h4>Users (admin)</h4></div><table><tr><th>User</th><th>Role</th><th>Locked</th><th></th></tr>'
        + (users.json || []).map(u => "<tr><td>" + esc(u.display_name || u.user_id.slice(0, 8)) + "</td><td>" + esc(u.role) + "</td><td>" + (u.locked ? '<span class="warn">yes</span>' : "no") + '</td><td><button class="btn sm" data-lock="' + esc(u.user_id) + '" data-to="' + (u.locked ? "false" : "true") + '">' + (u.locked ? "Unlock" : "Lock") + "</button></td></tr>").join("")
        + '</table><p class="err" id="users-err" hidden></p><p class="note muted">Lock is enforced in the database: a locked user gets no new token and sees no rows.</p></div>';
    }
    h += "</div>";
    app.innerHTML = h;
    document.getElementById("out").onclick = () => signOut();
    document.getElementById("reload").onclick = () => render();
    const mfaErr = m => { const e = document.getElementById("mfa-err"); if (e) { e.textContent = m; e.hidden = !m; } };
    const enrol = document.getElementById("enrol");
    if (enrol) enrol.onclick = async () => {
      enrol.disabled = true; mfaErr("");
      for (const f of (user.factors || []).filter(f => f.status !== "verified")) await auth("/factors/" + f.id, { method: "DELETE" });
      const r = await auth("/factors", { method: "POST", body: { factor_type: "totp", friendly_name: "Authenticator", issuer: "Threaded Automation" } });
      if (!r.ok) { mfaErr(errMsg(r)); enrol.disabled = false; return; }
      const fac = r.json;
      document.getElementById("mfa-body").innerHTML = '<p>Scan this with your authenticator app, then enter the code it shows.</p><img class="qr" id="qr" alt="QR code" src="' + esc(qrSrc(fac.totp.qr_code)) + '"><p class="muted">Or enter the key by hand: <code>' + esc(fac.totp.secret) + "</code></p>"
        + '<form class="inline" id="vf"><input name="code" inputmode="numeric" pattern="[0-9]{6}" placeholder="6-digit code" required><button class="btn sm primary" type="submit">Confirm</button></form>';
      const qr = document.getElementById("qr");
      qr.onerror = () => qrFallback(qr, fac.totp.qr_code);
      if (qr.complete && qr.naturalWidth === 0) qrFallback(qr, fac.totp.qr_code);
      document.getElementById("vf").addEventListener("submit", async e => {
        e.preventDefault();
        try { await verifyFactor(fac.id, e.target.code.value.trim()); await render(); } catch (x) { mfaErr(x.message); }
      });
    };
    const un = document.getElementById("unenrol");
    if (un) un.onclick = async () => {
      if (!confirm("Remove the authenticator? Sign-in goes back to password only.")) return;
      const r = await auth("/factors/" + verified[0].id, { method: "DELETE" });
      if (!r.ok) return mfaErr(errMsg(r)); await render();
    };
    document.querySelectorAll("[data-lock]").forEach(b => b.onclick = async () => {
      b.disabled = true;
      const r = await rest("profiles", "user_id=eq." + b.dataset.lock, { method: "PATCH", body: { locked: b.dataset.to === "true" }, headers: { Prefer: "return=representation" } });
      const e = document.getElementById("users-err");
      if (!r.ok || !(r.json || []).length) { e.textContent = r.ok ? "Nothing changed: the database refused the write (admin writes need the second factor once enrolled, and a locked admin cannot write)." : errMsg(r); e.hidden = false; b.disabled = false; return; }
      await render();
    });
  }

  /* ---------- router ---------- */
  function hashParams() { const h = location.hash.replace(/^#/, ""); return new URLSearchParams(h.includes("=") ? h : ""); }
  async function render(opts) {
    const hp = hashParams();
    if (hp.get("error")) { history.replaceState(null, "", location.pathname); save(null); return viewSignIn({ error: hp.get("error_description") || hp.get("error_code") || hp.get("error") }); }
    if (hp.get("access_token") && hp.get("type") === "recovery") {
      save({ access_token: hp.get("access_token"), refresh_token: hp.get("refresh_token"), expires_at: Number(hp.get("expires_at")) || (Math.floor(Date.now() / 1000) + Number(hp.get("expires_in") || 3600)), user: null });
      history.replaceState(null, "", location.pathname);
      return viewSetPassword();
    }
    if (!load()) return viewSignIn(opts);
    if (session.expires_at && session.expires_at * 1000 < Date.now() + 5000) { try { await refresh(); } catch (e) { return viewSignIn({ error: e.message }); } }
    let user;
    try { user = await getUser(); } catch (e) { save(null); return viewSignIn({ error: e.message }); }
    session.user = user; save(session);
    const verified = (user.factors || []).filter(f => f.status === "verified" && f.factor_type === "totp");
    if (verified.length && (claims().aal || "aal1") !== "aal2") return viewChallenge(verified[0]);
    return viewDashboard(user);
  }
  window.addEventListener("hashchange", () => { if (hashParams().get("access_token") || hashParams().get("error")) render(); });
  render();
})();
