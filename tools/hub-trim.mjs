/* The private-section trims the workspace copy of a Build Hub always gets.
   The logic lives in assets/hub-trim.js, which the admin page's "Import hub file" loads as a
   plain script; this module re-exports it for tools/hub-to-sql.mjs so both apply the same trims. */
import HubTrim from "../assets/hub-trim.js";
export const { TRIM_MODEL, trimHub, trimReport, checkHub } = HubTrim;
