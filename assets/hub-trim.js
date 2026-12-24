/* The private-section trims the workspace copy of a Build Hub always gets.
   One file, two homes: the admin page's "Import hub file" loads it as a plain script
   (window.HubTrim) and tools/hub-trim.mjs re-exports it for tools/hub-to-sql.mjs, so the
   command-line import and the page apply exactly the same trims. Mirrors what
   tools/hub-compose.mjs does, so a file that was already composed is unchanged by a second pass.

     - journey, deal_docs and sources_from_legacy stay on the private hub;
     - the document archive index is kept for its count but every entry is dropped;
     - the asks section of the checklist carries the client-facing title. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.HubTrim = factory();
})(typeof self !== "undefined" ? self : this, function () {
  var TRIM_MODEL = ["journey", "deal_docs", "sources_from_legacy"];

  function trimHub(hub) {
    var out = JSON.parse(JSON.stringify(hub));
    var model = out.model || (out.model = {}), checklist = out.checklist || (out.checklist = { sections: [], done: [] });
    TRIM_MODEL.forEach(function (k) { delete model[k]; });
    model.docs = (model.docs || []).map(function () { return {}; });   // count survives, content does not
    out.docs = {};
    var client = (model.meta && (model.meta.client_short || (model.meta.org || "").split(" · ")[0])) || "the client";
    (checklist.sections || []).forEach(function (s) { if (s.ken || s.step === "ASK") s.title = "Inputs needed from " + client; });
    checklist.done = checklist.done || [];
    return out;
  }

  /* What the trims will do to this particular file, for the summary shown before an import. */
  function trimReport(hub) {
    var model = (hub && hub.model) || {}, checklist = (hub && hub.checklist) || {};
    var removed = TRIM_MODEL.filter(function (k) { return k in model; });
    var docEntries = Array.isArray(model.docs) ? model.docs.filter(function (d) { return d && Object.keys(d).length; }).length : 0;
    var archive = hub && hub.docs && typeof hub.docs === "object" ? Object.keys(hub.docs).length : 0;
    var asks = (checklist.sections || []).filter(function (s) { return s.ken || s.step === "ASK"; }).map(function (s) { return s.title; });
    return { removed: removed, docEntries: docEntries, archive: archive, asks: asks };
  }

  /* Everything the renderer needs must be present; say what is missing rather than ship a page that breaks. */
  function checkHub(hub) {
    var m = (hub && hub.model) || {}, c = (hub && hub.checklist) || {}, missing = [];
    ["meta", "mission", "status", "nodes", "edges", "lenses", "traces", "lifecycle", "workflow_details", "tables", "people", "roles", "glossary", "gotchas", "ken_tracker"].forEach(function (k) { if (!(k in m)) missing.push("model." + k); });
    if (!Array.isArray(c.sections)) missing.push("checklist.sections");
    if (!hub || !hub.seed_version) missing.push("seed_version");
    return missing;
  }

  return { TRIM_MODEL: TRIM_MODEL, trimHub: trimHub, trimReport: trimReport, checkHub: checkHub };
});
