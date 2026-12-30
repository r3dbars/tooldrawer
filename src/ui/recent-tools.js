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
  let raw;
  try { raw = localStorage.getItem(prefix + key); } catch (err) { storageFailed(err); return null; }
  try {
    const ids = JSON.parse(raw);
    return Array.isArray(ids) ? [...new Set(ids.filter(id => typeof id === "string" && toolById(id)))] : [];
  } catch (err) { storageFailed(err); return []; }
}
const lists = { favorites: [], recent: [] }, unread = new Set(["favorites", "recent"]);
const newest = (key, ids) => key === "recent" ? ids.slice(0, 5) : ids;
export function listRecent(key) {
  const saved = unread.has(key) && read(key);
  if (saved) {
    unread.delete(key);
    lists[key] = newest(key, [...new Set([...lists[key], ...saved])]);
  }
  return lists[key];
}
export function writeRecent(key, ids) {
  lists[key] = ids;
  // Never replace unread picks with a partial session list. Only the explicit
  // Clear recent tools action can discard history without reading it first.
  if (key === "recent" && !ids.length) unread.delete(key);
  ids = listRecent(key);
  if (unread.has(key)) return;
  try { localStorage.setItem(prefix + key, JSON.stringify(ids)); } catch (err) { storageFailed(err); /* Session only. */ }
}
export function remember(id) {
  // Standalone routes use the site catalog and never mount this panel.
  if (typeof __SITE_BUILD__ !== "undefined") return;
  if (toolById(id)) writeRecent("recent", newest("recent", [id, ...listRecent("recent").filter(x => x !== id)]));
}
