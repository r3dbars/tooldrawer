// A hook for planting a fault in a local audit build (scripts/loop/audit-worker.js), so the
// improvement loop can prove that triage finds a regression from audit traffic.
//
// The key is a module-private symbol. No Wrangler var, secret, header or request body can name
// it, so only code that imports this module and wraps the Worker can set it. The only such code
// is a local Wrangler entry that is never deployed (wrangler.toml's main is src/worker/index.js;
// tests/audit-traffic.test.mjs checks both). In production env[DEV_FAULT] is always undefined.
export const DEV_FAULT = Symbol("tooldrawer.dev_fault");
