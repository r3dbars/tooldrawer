import { readFileSync } from "node:fs";

// The package's own package.json is the only place the version is written.
export const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
