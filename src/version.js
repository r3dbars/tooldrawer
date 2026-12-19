// The release version, read from the root package.json so it is written once.
// scripts/build-html.mjs swaps this module for a one-line constant in browser
// bundles, so the rest of package.json never ships to the page.
import pkg from "../package.json" with { type: "json" };

export const VERSION = pkg.version;
