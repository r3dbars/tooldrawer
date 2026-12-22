import { readFileSync } from "node:fs";

// The package's own package.json is the only place the version and the oldest
// supported Node are written. bin/tooldrawer.mjs loads this file on any Node
// version, so keep the syntax plain.
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
export const VERSION = pkg.version;
export const MIN_NODE = pkg.engines.node.replace(">=", "");

export function compareVersions(a, b) {
  const pa = String(a).split(".").map(n => parseInt(n, 10) || 0);
  const pb = String(b).split(".").map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}
