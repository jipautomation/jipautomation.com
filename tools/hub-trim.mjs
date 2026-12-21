/* The private-section trims the workspace copy of a Build Hub always gets.
   Shared by tools/hub-to-sql.mjs (and, later, the admin page's import action). Mirrors what
   tools/hub-compose.mjs does, so a file that was already composed is unchanged by a second pass.

     - journey, deal_docs and sources_from_legacy stay on the private hub;
     - the document archive index is kept for its count but every entry is dropped;
     - the asks section of the checklist carries the client-facing title. */
export const TRIM_MODEL = ["journey", "deal_docs", "sources_from_legacy"];

export function trimHub(hub) {
  const out = JSON.parse(JSON.stringify(hub));
  const model = out.model || (out.model = {}), checklist = out.checklist || (out.checklist = { sections: [], done: [] });
  TRIM_MODEL.forEach(k => { delete model[k]; });
  model.docs = (model.docs || []).map(() => ({}));   // count survives, content does not
  out.docs = {};
  const client = (model.meta && (model.meta.client_short || (model.meta.org || "").split(" · ")[0])) || "the client";
  (checklist.sections || []).forEach(s => { if (s.ken || s.step === "ASK") s.title = "Inputs needed from " + client; });
  checklist.done = checklist.done || [];
  return out;
}

/* Everything the renderer needs must be present; say what is missing rather than ship a page that breaks. */
export function checkHub(hub) {
  const m = hub.model || {}, c = hub.checklist || {}, missing = [];
  ["meta", "mission", "status", "nodes", "edges", "lenses", "traces", "lifecycle", "workflow_details", "tables", "people", "roles", "glossary", "gotchas", "ken_tracker"].forEach(k => { if (!(k in m)) missing.push("model." + k); });
  if (!Array.isArray(c.sections)) missing.push("checklist.sections");
  if (!hub.seed_version) missing.push("seed_version");
  return missing;
}
