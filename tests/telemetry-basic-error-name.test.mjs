import test from "node:test";
import assert from "node:assert/strict";
import { collect } from "../src/worker/observability.js";
import { BASIC_FIELD_SET } from "../src/telemetry/basic.js";

// Basic diagnostics keep the error's constructor name (err_name). Those names
// are capitalized fixed constants (TypeError, NetworkError), so they must not
// be dropped by the lowercase label rule, while any other capitalized string is.

const SITE = "https://tooldrawer.app";
const CANARY = /Avery|Quill|example\.test|cedar/i;

const storage = () => {
  const data = new Map();
  return { data, getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)), removeItem: k => data.delete(k) };
};

let instance = 0;
async function site(t) {
  const posts = [];
  const window = new EventTarget();
  const globals = {
    self: { crossOriginIsolated: true, Worker() {} },
    window, innerWidth: 1280, localStorage: storage(), sessionStorage: storage(),
    location: { search: "", origin: SITE, protocol: "https:" },
    navigator: { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/131.0.0.0 Safari/537.36",
      hardwareConcurrency: 8, deviceMemory: 8, maxTouchPoints: 0, onLine: true, gpu: {} },
    fetch: async (url, init) => {
      posts.push(...JSON.parse(init.body));
      return new Response(null, { status: 202 });
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => (old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]));
  }
  const m = await import(`../src/ui/metrics.js?error-name=${++instance}`);
  m.startMetrics("app", false);
  const events = () => { window.dispatchEvent(new Event("pagehide")); return posts; };
  return { m, events };
}

test("basic error and failed-load events keep the fixed error name and never the message", async t => {
  const { m, events } = await site(t);
  m.opened("transcribe", "route");
  m.reportError("model_fetch", Object.assign(new TypeError("Failed to fetch https://example.test/Avery Quill.wav"),
    { code: "fetch_failed", status: 503 }), { tool: "transcribe", model_id: "moonshine", asset: "weights" });
  m.modelTimer("moonshine", { backend: "wasm" }).fail(
    Object.assign(new DOMException("Avery Quill cedar", "NetworkError")), "model_fetch", { tool: "transcribe" });
  // A capitalized string that is not a known error name is still dropped.
  m.metric("error", "run", { tool: "transcribe", err_name: "Avery Quill", err_code: "unknown" });

  const sent = events();
  const errors = sent.filter(e => e.event === "error");
  assert.ok(errors.length >= 2, JSON.stringify(sent));
  assert.deepEqual(errors.slice(0, 2).map(e => [e.action, e.err_name]), [["model_fetch", "TypeError"], ["model_fetch", "NetworkError"]]);
  assert.equal(errors[0].err_code, "http_503");
  assert.equal(errors[0].status, 503);
  assert.equal(errors[0].asset, "weights");
  const failed = sent.find(e => e.event === "model_load" && e.action === "failed");
  assert.equal(failed.err_name, "NetworkError");
  for (const e of sent) {
    assert.equal(e.basic, true);
    for (const k of Object.keys(e)) assert.ok(BASIC_FIELD_SET.has(k), k);
    assert.equal("err_msg" in e, false);
  }
  const stray = errors.find(e => e.action === "run");
  if (stray) assert.equal(stray.err_name, undefined);
  assert.doesNotMatch(JSON.stringify(sent), CANARY);

  // The collector keeps the name on a basic event, too.
  const forwarded = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("posthog")) forwarded.push(...JSON.parse(init.body).batch);
    return new Response();
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const jobs = [];
  const batch = errors.slice(0, 2);
  const res = await collect(new Request(SITE + "/api/events", { method: "POST",
    headers: { origin: SITE, "content-type": "application/json" }, body: JSON.stringify(batch) }),
  { APP_METRICS: "on", POSTHOG_PROJECT_TOKEN: "synthetic", POSTHOG_REGION: "us" }, { waitUntil: p => jobs.push(p) });
  await Promise.all(jobs);
  assert.equal(res.status, 202);
  assert.equal(res.headers.get("x-accepted-events"), "2");
  assert.deepEqual(forwarded.map(e => e.properties.err_name), ["TypeError", "NetworkError"]);
});
