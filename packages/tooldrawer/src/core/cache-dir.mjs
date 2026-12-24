// Where downloaded models live. A file of its own, because assets.mjs reports
// through diagnostics.mjs and both of them need the folder.
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export function getCacheDir() {
  const explicit = process.env.TOOLDRAWER_CACHE_DIR?.trim();
  if (explicit) return resolve(explicit);
  const xdg = process.env.XDG_CACHE_HOME?.trim();
  if (xdg) return resolve(xdg, "tooldrawer");
  return join(homedir(), ".cache", "tooldrawer");
}
