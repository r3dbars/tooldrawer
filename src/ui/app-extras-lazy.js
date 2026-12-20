// app-extras.js and app-extras-lazy.js export the same API. Source and tests
// import app-extras.js, which loads the library and intent search eagerly. The
// website and chat panel builds swap in app-extras-lazy.js for app.js and
// drawer.js (split-website-tools in scripts/build-html.mjs), which loads them as
// separate chunks on first use. tests/app-extras.test.mjs keeps the exports equal.
import { reportError } from "./metrics.js";

// Report a failed chunk load with its real error, then reject as before.
const failed = err => { reportError("network", err, { err_site: "lazy_chunk" }); throw err; };
let intentMod = null;
let intentP = null;
let libFn = null;
let libP = null;

export function getIntentHelpers() { return intentMod; }
export function loadIntentHelpers() {
  if (intentMod) return Promise.resolve(intentMod);
  return (intentP ??= Promise.all([
    import("../tools/intent.js"),
    import("../tools/workflow-intent.js"),
  ]).then(([a, b]) => (intentMod = {
    intentFor: a.intentFor,
    fallbackTools: a.fallbackTools,
    workflowIntent: b.workflowIntent,
  }), err => { intentP = null; return failed(err); }));
}
export function getLibrary() { return libFn; }
export function loadLibrary() {
  if (libFn) return Promise.resolve(libFn);
  return (libP ??= import("./library.js").then(m => (libFn = m.library), err => { libP = null; return failed(err); }));
}
