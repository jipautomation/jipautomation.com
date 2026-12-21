/* Workspace (next): Dashboard and Metrics views fed from the database.
   Loaded only by workspace-next.html (a test page). The live site does not load this file.

   The layout and most of the wording are the live site's (assets/site.js); the numbers now
   come from three database sources instead of a hand-written baseline:
     - the client's hub content (via JipHub, once assets/hub.js has it)
     - metrics_daily rows for the client (one per day, written by n8n from Session 4)
     - the client's settings row (minutes per document, hourly rate, costs, go-live date)
   Nothing here is client-specific: every label that named a real client or number is gone. */
window.WsNextViews = (function () {
  "use strict";
  const esc = v => String(v == null ? "" : v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const hubOk = () => !!(window.JipHub && JipHub.ready());
  const num = v => (v == null || v === "" ? 0 : Number(v) || 0);
  const fmtInt = n => Math.round(n).toLocaleString("en-US");
  const fmtMoney = n => "$" + Math.round(n).toLocaleString("en-US");
  const fmt1 = n => (Math.round(n * 10) / 10).toLocaleString("en-US", { maximumFractionDigits: 1 });
  const pct = (a, b) => (b ? Math.round(a / b * 100) + "%" : "—");
  const sum = (rows, k) => rows.reduce((t, r) => t + num(r[k]), 0);
  const docsOf = r => num(r.orders_filed) + num(r.invoices_filed);
  const exceptionsOf = r => Object.values(r.exceptions || {}).reduce((t, v) => t + num(v), 0);
  const median = a => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const monthKey = d => d.slice(0, 7);
  const weekKey = d => { const t = new Date(d + "T00:00:00Z"); const day = (t.getUTCDay() + 6) % 7; t.setUTCDate(t.getUTCDate() - day); return t.toISOString().slice(0, 10); };
  const shortDate = d => { const t = new Date(d + "T00:00:00Z"); return t.getUTCDate() + " " + ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][t.getUTCMonth()]; };

  /* ---------- period filter ---------- */
  const PERIODS = { month: "This month", quarter: "Quarter", all: "Since go-live" };
  function inPeriod(rows, period, today) {
    const t = today || new Date().toISOString().slice(0, 10);
    if (period === "month") return rows.filter(r => monthKey(r.day) === monthKey(t));
    if (period === "quarter") { const y = +t.slice(0, 4), q = Math.floor((+t.slice(5, 7) - 1) / 3); return rows.filter(r => +r.day.slice(0, 4) === y && Math.floor((+r.day.slice(5, 7) - 1) / 3) === q); }
    return rows;
  }
  function monthsSpanned(rows) { if (!rows.length) return 0; const s = new Set(rows.map(r => monthKey(r.day))); return s.size; }

  /* ---------- value computation (the definitions printed at the foot of the Metrics page) ---------- */
  function compute(rows, settings) {
    const s = settings || {};
    const docs = rows.reduce((t, r) => t + docsOf(r), 0);
    const manual = num(s.manual_minutes_per_doc), reviewer = num(s.reviewer_minutes_per_doc), rate = num(s.loaded_hourly_rate);
    const hours = s.manual_minutes_per_doc != null ? docs * Math.max(0, manual - reviewer) / 60 : null;
    const labour = hours != null && s.loaded_hourly_rate != null ? hours * rate : null;
    const protectedUsd = sum(rows, "variances_caught_usd") + sum(rows, "duplicates_blocked_usd") + sum(rows, "tariff_freight_corrections_usd");
    const months = monthsSpanned(rows);
    const runCost = s.monthly_run_cost != null ? num(s.monthly_run_cost) * months : null;
    const net = labour != null && runCost != null ? labour + protectedUsd - runCost : null;
    const shown = sum(rows, "fields_shown"), changed = sum(rows, "fields_changed");
    const turnaround = median(rows.filter(r => r.hours_upload_to_approval != null).map(r => num(r.hours_upload_to_approval)));
    const exceptions = rows.reduce((t, r) => t + exceptionsOf(r), 0);
    const perMonthNet = net != null && months ? net / months : null;
    return { docs, orders: sum(rows, "orders_filed"), invoices: sum(rows, "invoices_filed"), received: sum(rows, "docs_received"), hours, labour, protectedUsd, runCost, net, months,
      shown, changed, turnaround, exceptions, variances: sum(rows, "variances_caught_count"), variancesUsd: sum(rows, "variances_caught_usd"),
      duplicates: sum(rows, "duplicates_blocked_count"), duplicatesUsd: sum(rows, "duplicates_blocked_usd"), tariff: sum(rows, "tariff_freight_corrections_usd"),
      noApproval: sum(rows, "rows_without_approval"), notices: sum(rows, "notices_sent"),
      payback: perMonthNet && s.build_cost != null && perMonthNet > 0 ? num(s.build_cost) / perMonthNet : null,
      roi: net != null && num(s.build_cost) > 0 ? net / num(s.build_cost) : null };
  }

  /* ---------- Dashboard ---------- */
  function dashData(ctx) {
    const d = { progress: { title: "Build progress", v: "—", sub: "", note: "No build in progress.", bars: [], barsEmpty: "Steps appear once a build starts." },
      tiles: [{ l: "Open questions for you", v: "—", n: "Nothing waiting" }, { l: "Workflows built", v: "—", n: "None yet" }, { l: "Tables live", v: "—", n: "None yet" }, { l: "Last update", v: "—", n: "No activity yet" }],
      project: { title: "Project", note: "No phase in progress", phases: [1, 2, 3, 4].map(i => ({ label: "Phase " + i, small: "Not started", state: "" })), now: null, next: null },
      needs: [], needsEmpty: "Nothing waiting on you.", needsNote: "", builder: [], builderEmpty: "Nothing queued for the builder.",
      automations: [], automationsNote: "0 workflows", automationsEmpty: "No automations configured yet.",
      tables: [], tablesNote: "0 tables", tablesEmpty: "No tables yet.",
      impact: [["Documents processed", "—"], ["Hours returned", "—"], ["Rows written without a person approving", "—"]],
      docs: [], docsEmpty: "Documents will appear here once the pipeline files them.", changes: [], changesEmpty: "No activity yet." };
    const rows = (ctx && ctx.metrics) || [], v = compute(rows, ctx && ctx.settings);
    if (rows.length) d.impact = [["Documents processed", fmtInt(v.docs)], ["Hours returned", v.hours == null ? "— · settings missing" : fmt1(v.hours) + " h"], ["Money protected", fmtMoney(v.protectedUsd)], ["Rows written without a person approving", fmtInt(v.noApproval)]];
    if (!hubOk()) return d;
    const M = JipHub.model(), C = JipHub.checklist(), meta = M.meta || {};
    const done = (JipHub.state().checklist || {}).done || C.done || [], kenSt = (JipHub.state().ken || {}).items || {};
    const count = list => { let t = 0, dd = 0; list.forEach(s => s.items.forEach(it => { t++; if (done.indexOf(it.id) >= 0) dd++; })); return { t, d: dd }; };
    const secs = k => C.sections.filter(s => String(s.phase || 2) === String(k));
    const p2 = count(secs(2)), p = p2.t ? Math.round(p2.d / p2.t * 100) : 0;
    d.progress = { title: "Build progress · " + (meta.phase || "Phase 2"), v: p + "%", sub: p2.d + " of " + p2.t + " items", note: meta.phase_progress_note || "",
      bars: secs(2).map(s => { const x = count([s]); return { label: s.step + " · " + s.title, d: x.d, t: x.t }; }), barsEmpty: "" };
    const wf = M.nodes.filter(n => n.kind === "workflow"), wfDone = wf.filter(n => n.status === "done" || n.status === "live").length, wfTest = wf.filter(n => n.status === "next").length;
    const tb = M.nodes.filter(n => n.kind === "table"), tbLive = tb.filter(n => n.status === "live").length, tbSeed = tb.filter(n => n.status === "seeded").length, tbPh = tb.filter(n => n.status === "placeholder").length;
    const urg = { now: 0, soon: 0, later: 0 }; (M.ken_tracker.groups || []).forEach(g => g.items.forEach(it => { if ((kenSt[it.id] || {}).status !== "answered") urg[it.urgency] = (urg[it.urgency] || 0) + 1; }));
    const open = urg.now + urg.soon + urg.later;
    d.tiles = [{ l: "Open questions for you", v: String(open), n: urg.now + " now · " + urg.soon + " soon · " + urg.later + " later" },
      { l: "Workflows built", v: wfDone + " of " + wf.length, n: wfTest ? wfTest + " in testing" : "None in testing" },
      { l: "Tables live", v: tbLive + " of " + tb.length, n: tbSeed + " seeded · " + tbPh + " placeholder" },
      { l: "Last update", v: String(meta.updated || "—").replace(/, \d{4}$/, ""), n: "Release " + (meta.release || "—") }];
    const ph = C.phases || {}; const t = k => ((ph[k] && ph[k].title) || ("Phase " + k)).split(" — ");
    const p3 = count(secs(3)), p4 = count(secs(4));
    const later = x => x.d ? x.d + " of " + x.t + " items · started" : x.t + " items · planned";
    d.project = { title: "Project · " + (meta.phase || ""), note: p2.d + " of " + p2.t + " Phase 2" + (p3.d ? " · " + p3.d + " of " + p3.t + " Phase 3" : "") + " items done", phases: [
      { label: "Phase 1 · Foundation", small: "Database, review gate, alerts · done", state: "done" },
      { label: "Phase 2 · " + (t(2)[1] || "Extraction pipeline"), small: p2.d + " of " + p2.t + " items · in progress", state: "now" },
      { label: "Phase 3 · " + (t(3)[1] || ""), small: later(p3), state: "" },
      { label: "Phase 4 · " + (t(4)[1] || ""), small: later(p4), state: "" }],
      now: M.status.now || null, next: M.status.next || null };
    const needs = []; (M.ken_tracker.groups || []).forEach(g => g.items.forEach(it => { const st = kenSt[it.id] || {}; if (st.status !== "answered") needs.push({ item: it.item, urg: it.urgency, who: it.who, unblocks: it.unblocks, status: st.status || "open" }); }));
    const ord = { now: 0, soon: 1, later: 2 }; needs.sort((a, b) => ord[a.urg] - ord[b.urg]);
    d.needs = needs.slice(0, 6); d.needsNote = open + " open";
    d.builder = (M.status.waiting_you || []).slice(0, 6);
    const pill = { done: ["run", "Running"], live: ["run", "Live"], next: ["test", "Testing"], planned: ["planned", "Planned"], proposed: ["planned", "Proposed"], phase3: ["planned", "Phase 3"], seeded: ["test", "Seeded"], placeholder: ["exc", "Placeholder"] };
    const st = x => pill[x] || ["planned", x];
    d.automations = wf.map(n => ({ name: n.label, sub: n.sub, pill: st(n.status)[0], state: st(n.status)[1], href: "#/workflows/" + n.id }));
    d.automationsNote = wfDone + " running · " + wfTest + " testing · " + (wf.length - wfDone - wfTest) + " planned";
    d.tables = tb.map(n => ({ name: n.label, sub: n.sub, pill: st(n.status)[0], state: st(n.status)[1], href: "#/data/" + n.id }));
    d.tablesNote = tbLive + " live of " + tb.length;
    if (!rows.length) d.impact = [["Documents processed", "— · no daily rows yet"], ["Gotchas caught and written down", String(M.gotchas.length)], ["Rows written without a person approving", "—"]];
    else d.impact.splice(2, 0, ["Gotchas caught and written down", String(M.gotchas.length)]);
    d.changes = (M.status.changes || []).slice(0, 6);
    return d;
  }
  function dashboardHtml(ctx) {
    const d = dashData(ctx);
    const tiles = d.tiles.map((x, i) => '<div class="stat' + (i === 0 && /^[1-9]/.test(x.v) ? " attn" : "") + '"><span class="l">' + esc(x.l) + '</span><span class="v">' + esc(x.v) + '</span><span class="l">' + esc(x.n) + "</span></div>").join("");
    const bars = d.progress.bars.length ? '<div class="bars">' + d.progress.bars.map(b => { const p = b.t ? Math.round(b.d / b.t * 100) : 0; return '<div class="bar"><span class="bl">' + esc(b.label) + '</span><span class="bt"><i style="width:' + p + '%"></i></span><span class="bn">' + b.d + "/" + b.t + "</span></div>"; }).join("") + "</div>" : '<div class="chart empty"><span>' + esc(d.progress.barsEmpty) + "</span></div>";
    const phases = d.project.phases.map(p => '<div class="phs ' + esc(p.state) + '"><i></i>' + esc(p.label) + "<small>" + esc(p.small) + "</small></div>").join("");
    const status = (d.project.now || d.project.next) ? '<div class="kv" style="margin-top:6px">' + (d.project.now ? '<div class="r" style="display:grid;grid-template-columns:110px 1fr"><span>Just finished</span><b style="font-weight:500">' + esc(d.project.now.title) + "</b></div>" : "") + (d.project.next ? '<div class="r" style="border:0;display:grid;grid-template-columns:110px 1fr"><span>Next action</span><b style="font-weight:500">' + esc(d.project.next.title) + "</b></div>" : "") + "</div>" : "";
    const rows = (list, empty, f) => list.length ? '<div class="tbl">' + list.map(f).join("") + "</div>" : '<div class="empty">' + esc(empty) + "</div>";
    const linkRow = a => '<div class="tr"><div class="t"><b>' + (a.href ? '<a href="' + esc(a.href) + '" style="text-decoration:none;color:inherit">' + esc(a.name) + "</a>" : esc(a.name)) + "</b><span>" + esc(a.sub) + '</span></div><span class="pill ' + esc(a.pill) + '">' + esc(a.state) + "</span></div>";
    const urgPill = { now: ["exc", "Now"], soon: ["test", "Soon"], later: ["planned", "Later"] };
    const needs = rows(d.needs, d.needsEmpty, n => '<div class="tr"><div class="t"><b style="white-space:normal">' + esc(n.item) + "</b><span>Unblocks: " + esc(n.unblocks) + (n.who ? " · for " + esc(n.who) : "") + (n.status === "asked" ? " · asked" : "") + '</span></div><span class="pill ' + (urgPill[n.urg] || urgPill.later)[0] + '">' + (urgPill[n.urg] || urgPill.later)[1] + "</span></div>");
    const builder = rows(d.builder, d.builderEmpty, x => '<div class="tr" style="grid-template-columns:1fr"><div class="t"><b style="white-space:normal;font-weight:400">' + esc(x) + "</b></div></div>");
    const kv = list => '<div class="kv">' + list.map((r, i) => '<div class="r"' + (i === list.length - 1 ? ' style="border:0"' : "") + "><span>" + esc(r[0]) + "</span><b>" + esc(r[1]) + "</b></div>").join("") + "</div>";
    const changes = d.changes.length ? '<div class="kv">' + d.changes.map((c, i) => '<div class="r" style="display:grid;grid-template-columns:max-content 1fr;gap:12px' + (i === d.changes.length - 1 ? ";border:0" : "") + '"><span class="mono" style="color:var(--accent);font-size:.74rem;white-space:nowrap">' + esc(c[0]) + '</span><span style="color:var(--ink)">' + esc(c[1]) + "</span></div>").join("") + "</div>" : '<div class="empty">' + esc(d.changesEmpty) + "</div>";
    const head = (t, n) => '<div class="ph"><h4>' + esc(t) + '</h4><span style="font-size:.78rem;color:var(--ink-2)">' + esc(n) + "</span></div>";
    return '<div class="cockpit"><div class="panel">' + head(d.progress.title, d.progress.sub) + '<div class="big"><span class="v">' + esc(d.progress.v) + '</span></div><p class="note">' + esc(d.progress.note) + "</p>" + bars + '</div><div class="stats">' + tiles + "</div></div>"
      + '<div class="panel" id="d-phase">' + head(d.project.title, d.project.note) + '<div class="phases">' + phases + "</div>" + status + "</div>"
      + '<div class="row2"><div class="panel" id="d-needs">' + head("Waiting on you", d.needsNote) + needs + '</div><div class="panel" id="d-builder">' + head("Queued for the builder", "") + builder + "</div></div>"
      + '<div class="row2"><div class="panel" id="d-auto">' + head("Automations", d.automationsNote) + rows(d.automations, d.automationsEmpty, linkRow) + "</div>"
      + '<div class="panel" id="d-tables">' + head("Data model", d.tablesNote) + rows(d.tables, d.tablesEmpty, linkRow) + "</div></div>"
      + '<div class="row2"><div class="panel" id="d-impact">' + head("Business impact", "From the daily metrics rows") + kv(d.impact) + "</div>"
      + '<div class="panel" id="d-docs">' + head("Documents", "Recent") + rows(d.docs, d.docsEmpty, () => "") + "</div></div>"
      + '<div class="panel" id="d-changes">' + head("Latest changes", "From the build log") + changes + "</div>";
  }

  /* ---------- Metrics ---------- */
  function metricsData(ctx, period) {
    const s = (ctx && ctx.settings) || {}, all = (ctx && ctx.metrics) || [], rows = inPeriod(all, period, ctx && ctx.today);
    const client = hubOk() && JipHub.meta() ? (JipHub.meta().client_short || "the client") : ((ctx && ctx.clientName) || "the client");
    const dash = "—";
    const d = { client, live: !!(s.go_live_date && all.length), period: PERIODS[period] || PERIODS.all, periodKey: period, rows: rows.length,
      hero: [{ k: "Hours returned", v: dash, u: "h", n: "Documents × minutes a person no longer spends" }, { k: "Labour value returned", v: dash, u: "$", n: "Hours returned × loaded hourly rate" },
        { k: "Money protected", v: dash, u: "$", n: "Variances and duplicates caught before the books" }, { k: "Net value", v: dash, u: "$", n: "Value returned and protected, minus the cost to run" }],
      time: [{ k: "Documents processed", v: dash, n: "Orders + invoices, filed" }, { k: "Documents received", v: dash, n: "Everything that arrived" }, { k: "Turnaround, upload → approval", v: dash, n: "Hours, median of daily medians" },
        { k: "Minutes per document, before", v: dash, n: "Manual retype, from settings" }, { k: "Reviewer minutes per document", v: dash, n: "Open form → approve, from settings" }, { k: "Notices sent", v: dash, n: "Alerts and digests" }],
      money: [{ k: "Invoice variances caught", v: dash, n: "Count · $ over the order" }, { k: "Duplicates blocked", v: dash, n: "Count · $ not paid twice" }, { k: "Tariff and freight corrections", v: dash, n: "Estimate → actual, $ moved" },
        { k: "Cost to run", v: dash, n: "Monthly run cost × months in the period" }, { k: "Payback", v: dash, n: "Months of net value to cover the build" }, { k: "Return on the build", v: dash, n: "Net value ÷ build cost" }],
      quality: [{ k: "Fields accepted unchanged", v: dash, n: "Fields shown minus fields changed" }, { k: "Exceptions per 100 documents", v: dash, n: "Sent to the exceptions list" }, { k: "Exceptions by type", v: dash, n: "From the daily rows" }, { k: "Rows written without approval", v: dash, n: "Must stay 0" }],
      assumptions: [["Manual minutes per document", dash], ["Reviewer minutes per document", dash], ["Loaded hourly rate", dash], ["Build cost", dash], ["Monthly run cost", dash], ["Go-live date", dash]],
      sources: [["Every count and dollar", "metrics_daily, one row per day, written by n8n"], ["Minutes, rate and costs", "clients (settings), edited on the admin page"], ["Hub counts on the Dashboard", "client_data (the hub import)"]],
      charts: [{ t: "Hours returned per week", e: "Starts with the first daily row." }, { t: "Net value per month", e: "Value returned and protected, minus cost to run." }, { t: "Documents per week by type", e: "Orders and invoices." }, { t: "Turnaround per day", e: "Upload → approval, in hours." }] };
    const sv = (k, f) => s[k] == null ? "— · not set" : f(s[k]);
    d.assumptions = [["Manual minutes per document", sv("manual_minutes_per_doc", v => fmt1(num(v)) + " min")], ["Reviewer minutes per document", sv("reviewer_minutes_per_doc", v => fmt1(num(v)) + " min")],
      ["Loaded hourly rate", sv("loaded_hourly_rate", v => fmtMoney(num(v)) + " / h")], ["Build cost", sv("build_cost", v => fmtMoney(num(v)))], ["Monthly run cost", sv("monthly_run_cost", v => fmtMoney(num(v)))], ["Go-live date", sv("go_live_date", v => String(v))]];
    if (!rows.length) return d;
    const v = compute(rows, s);
    const m = (x, f) => x == null ? dash : f(x);
    d.hero[0].v = m(v.hours, fmt1); d.hero[1].v = m(v.labour, x => fmtInt(x)); d.hero[2].v = fmtInt(v.protectedUsd); d.hero[3].v = m(v.net, x => fmtInt(x));
    d.time[0].v = fmtInt(v.docs); d.time[1].v = fmtInt(v.received); d.time[2].v = m(v.turnaround, x => fmt1(x) + " h"); d.time[3].v = s.manual_minutes_per_doc == null ? dash : fmt1(num(s.manual_minutes_per_doc)) + " min";
    d.time[4].v = s.reviewer_minutes_per_doc == null ? dash : fmt1(num(s.reviewer_minutes_per_doc)) + " min"; d.time[5].v = fmtInt(v.notices);
    d.money[0].v = fmtInt(v.variances) + " · " + fmtMoney(v.variancesUsd); d.money[1].v = fmtInt(v.duplicates) + " · " + fmtMoney(v.duplicatesUsd); d.money[2].v = fmtMoney(v.tariff);
    d.money[3].v = m(v.runCost, x => fmtMoney(x) + " · " + v.months + " mo"); d.money[4].v = m(v.payback, x => fmt1(x) + " months"); d.money[5].v = m(v.roi, x => fmt1(x) + "×");
    d.quality[0].v = pct(v.shown - v.changed, v.shown); d.quality[1].v = v.docs ? fmt1(v.exceptions / v.docs * 100) : dash;
    const byType = {}; rows.forEach(r => Object.entries(r.exceptions || {}).forEach(([k, n]) => byType[k] = (byType[k] || 0) + num(n)));
    d.quality[2].v = Object.keys(byType).length ? Object.entries(byType).sort((a, b) => b[1] - a[1]).map(([k, n]) => k.replace(/_/g, " ") + " " + n).join(" · ") : "none";
    d.quality[3].v = fmtInt(v.noApproval);
    /* chart series */
    const group = (key, f) => { const g = {}; rows.forEach(r => { const k = key(r.day); g[k] = g[k] || []; g[k].push(r); }); return Object.keys(g).sort().map(k => ({ k, v: f(g[k]) })); };
    const perDocHours = s.manual_minutes_per_doc == null ? 0 : Math.max(0, num(s.manual_minutes_per_doc) - num(s.reviewer_minutes_per_doc)) / 60;
    d.series = {
      hours: group(weekKey, g => g.reduce((t, r) => t + docsOf(r), 0) * perDocHours).map(p => ({ label: shortDate(p.k), v: Math.round(p.v * 10) / 10 })),
      net: group(monthKey, g => compute(g, s)).map(p => ({ label: p.k, v: p.v.net == null ? 0 : Math.round(p.v.net) })),
      docs: group(weekKey, g => [sum(g, "orders_filed"), sum(g, "invoices_filed")]).map(p => ({ label: shortDate(p.k), v: p.v[0], v2: p.v[1] })),
      turnaround: rows.filter(r => r.hours_upload_to_approval != null).map(r => ({ label: shortDate(r.day), v: num(r.hours_upload_to_approval) }))
    };
    return d;
  }
  /* Small bar chart, inline SVG, the site's colours via CSS variables. Two series stack. */
  function barChart(points, opts) {
    if (!points || !points.length) return null;
    const W = 640, H = 200, pl = 42, pr = 12, pt = 14, pb = 28, n = points.length;
    const max = Math.max(1, ...points.map(p => Math.abs(p.v) + Math.abs(p.v2 || 0)));
    const step = (W - pl - pr) / n, bw = Math.max(2, Math.min(28, step * 0.6));
    const y = v => pt + (H - pt - pb) * (1 - v / max);
    const ticks = [0, 0.25, 0.5, 0.75, 1].map(f => max >= 20 ? Math.round(max * f) : Math.round(max * f * 10) / 10);
    let s = '<svg viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="' + esc(opts.label) + '">';
    ticks.forEach(t => { s += '<line x1="' + pl + '" x2="' + (W - pr) + '" y1="' + y(t) + '" y2="' + y(t) + '" stroke="var(--line)"/><text x="' + (pl - 6) + '" y="' + (y(t) + 4) + '" text-anchor="end" font-size="10" fill="var(--ink-3)" font-family="var(--f-mono)">' + (opts.money ? "$" : "") + t.toLocaleString("en-US") + "</text>"; });
    const every = Math.max(1, Math.ceil(n / 10));
    points.forEach((p, i) => {
      const x = pl + step * i + (step - bw) / 2, v1 = Math.max(0, p.v), v2 = Math.max(0, p.v2 || 0);
      s += '<rect x="' + x + '" y="' + y(v1) + '" width="' + bw + '" height="' + (y(0) - y(v1)) + '" fill="var(--accent)" rx="2"><title>' + esc(p.label + ": " + p.v + (p.v2 != null ? " / " + p.v2 : "")) + "</title></rect>";
      if (v2) s += '<rect x="' + x + '" y="' + y(v1 + v2) + '" width="' + bw + '" height="' + (y(v1) - y(v1 + v2)) + '" fill="var(--ink-3)" rx="2"/>';
      if (i % every === 0) s += '<text x="' + (x + bw / 2) + '" y="' + (H - 8) + '" text-anchor="middle" font-size="10" fill="var(--ink-3)" font-family="var(--f-mono)">' + esc(p.label) + "</text>";
    });
    if (opts.baseline != null && opts.baseline <= max) s += '<line x1="' + pl + '" x2="' + (W - pr) + '" y1="' + y(opts.baseline) + '" y2="' + y(opts.baseline) + '" stroke="var(--warn,#a1620a)" stroke-dasharray="4 3"/>';
    return s + "</svg>";
  }
  function metricsHtml(ctx, period) {
    const d = metricsData(ctx, period || "all");
    const hero = d.hero.map(h => '<div class="stat hero"><span class="l">' + esc(h.k) + '</span><span class="v"' + (h.v !== "—" ? ' style="color:var(--ink)"' : "") + ">" + (h.u === "$" && h.v !== "—" ? "$" : "") + esc(h.v) + (h.u === "h" && h.v !== "—" ? "<small>h</small>" : "") + '</span><span class="l">' + esc(h.n) + "</span></div>").join("");
    const grid = list => '<div class="mgrid">' + list.map(x => '<div class="m"><span class="k">' + esc(x.k) + '</span><span class="v"' + (x.v !== "—" ? ' style="color:var(--ink)"' : "") + ">" + esc(x.v) + '</span><span class="n">' + esc(x.n) + "</span></div>").join("") + "</div>";
    const kv = list => '<div class="kv">' + list.map((r, i) => '<div class="r"' + (i === list.length - 1 ? ' style="border:0"' : "") + "><span>" + esc(r[0]) + "</span><b" + (/^—/.test(r[1]) ? ' style="color:var(--ink-3);font-weight:400"' : "") + ">" + esc(r[1]) + "</b></div>").join("") + "</div>";
    const head = (t, n) => '<div class="ph"><h4>' + esc(t) + '</h4><span style="font-size:.78rem;color:var(--ink-2)">' + esc(n) + "</span></div>";
    const sr = d.series || {};
    const chart = (c, svg) => '<div class="panel">' + head(c.t, "") + (svg ? '<div class="chart">' + svg + "</div>" : '<div class="chart empty"><span>' + esc(c.e) + "</span></div>") + "</div>";
    const seg = Object.keys(PERIODS).map(k => '<button type="button" data-period="' + k + '" aria-pressed="' + (k === d.periodKey) + '">' + PERIODS[k] + "</button>").join("");
    const base = ctx && ctx.settings && ctx.settings.manual_minutes_per_doc != null ? num(ctx.settings.manual_minutes_per_doc) / 60 : null;
    return '<div class="mtop"><div class="seg" role="group" aria-label="Period">' + seg + '</div><span class="pill ' + (d.live ? "run" : "planned") + '">' + (d.live ? "Live" : "Not live yet") + " · " + d.rows + " daily rows</span></div>"
      + '<div class="stats hero4">' + hero + "</div>"
      + '<div class="row2">' + chart(d.charts[0], barChart(sr.hours, { label: "Hours returned per week" })) + chart(d.charts[1], barChart(sr.net, { label: "Net value per month", money: true })) + "</div>"
      + '<div class="panel">' + head("Time", "Where the hours come from") + grid(d.time) + "</div>"
      + '<div class="panel">' + head("Money", "What the system protects and what it costs") + grid(d.money) + "</div>"
      + '<div class="panel">' + head("Accuracy", "What keeps the money numbers honest") + grid(d.quality) + "</div>"
      + '<div class="row2">' + chart(d.charts[2], barChart(sr.docs, { label: "Documents per week: orders then invoices" })) + chart(d.charts[3], barChart(sr.turnaround, { label: "Turnaround per day in hours", baseline: base })) + "</div>"
      + '<div class="row2"><div class="panel">' + head("Assumptions", "The levers that turn counts into dollars") + kv(d.assumptions) + "</div>"
      + '<div class="panel">' + head("Data sources", "Which table each number is read from") + kv(d.sources) + "</div></div>"
      + '<div class="panel">' + head("How each number is computed", "Fixed now, so the live numbers need no interpretation") + '<div class="defs">'
      + "<div><b>Hours returned</b><span>documents filed × (manual minutes per document − reviewer minutes per document) ÷ 60</span></div>"
      + "<div><b>Labour value returned</b><span>hours returned × loaded hourly rate</span></div>"
      + "<div><b>Money protected</b><span>invoice variances caught + duplicates blocked + tariff and freight corrections, in dollars</span></div>"
      + "<div><b>Net value</b><span>labour value returned + money protected − monthly run cost × months in the period</span></div>"
      + "<div><b>Fields accepted unchanged</b><span>(fields shown − fields changed) ÷ fields shown</span></div>"
      + "<div><b>Payback</b><span>build cost ÷ average monthly net value</span></div>"
      + "</div></div>";
  }
  return { dashData, dashboardHtml, metricsData, metricsHtml, compute, inPeriod, barChart };
})();
