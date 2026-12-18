import { reportError } from "./metrics.js";

// Report a failed chunk load with its real error, then reject as before.
const failed = err => { reportError("network", err); throw err; };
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
