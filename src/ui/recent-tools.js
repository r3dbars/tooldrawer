import { toolById } from "../tools/registry.js";
import { directoryBuild } from "../edition.js";
import { reportError } from "./metrics.js";

const prefix = directoryBuild ? "tooldrawer:focused:" : "tooldrawer:";
// Sandboxed chat frames deny storage by design (SecurityError). That is the
// expected session-only mode, not a failure worth a report.
function storageFailed(err) {
  if (err?.name !== "SecurityError") reportError("storage", err, { err_site: "recent_tools" });
}
function read(key) {
  try {
    const ids = JSON.parse(localStorage.getItem(prefix + key));
    return Array.isArray(ids) ? [...new Set(ids.filter(id => typeof id === "string" && toolById(id)))] : [];
  } catch (err) { storageFailed(err); return []; }
}
let favorites, recent;
export function listRecent(key) {
  return key === "favorites" ? favorites ??= read(key) : recent ??= read(key);
}
export function writeRecent(key, ids) {
  if (key === "favorites") favorites = ids;
  else recent = ids;
  try { localStorage.setItem(prefix + key, JSON.stringify(ids)); } catch (err) { storageFailed(err); /* Session only. */ }
}
export function remember(id) {
  // Standalone routes use the site catalog and never mount this panel.
  if (typeof __SITE_BUILD__ !== "undefined") return;
  if (toolById(id)) writeRecent("recent", [id, ...listRecent("recent").filter(x => x !== id)].slice(0, 5));
}
