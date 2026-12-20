// Every run's visit has a device capability snapshot: metrics.js queues one
// just before a visit's first run_started unless that visit already sent one,
// whatever page started the run and whether or not the page ever went idle.
// Website basic reports, the real client and the real collector rules.
import test from "node:test";
import assert from "node:assert/strict";

const SITE = "https://tooldrawer.app";
const posts = [];
const storage = () => {
  const data = new Map();
  return { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)), removeItem: k => data.delete(k) };
};
const window = new EventTarget();
Object.assign(globalThis, {
  self: { crossOriginIsolated: true, Worker() {} },
  window,
  innerWidth: 1280,
  localStorage: storage(),
  sessionStorage: storage(),
  location: { search: "", pathname: "/voice", hash: "", origin: SITE, hostname: "tooldrawer.app", protocol: "https:" },
  history: { state: null, replaceState() {} },
  // No idle callback at all: the snapshot must not depend on one.
  requestIdleCallback: undefined,
  fetch: async (_url, init) => {
    const body = JSON.parse(init.body);
    posts.push(...(Array.isArray(body) ? body : body.events));
    return new Response(null, { status: 202 });
  },
});
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    hardwareConcurrency: 8, deviceMemory: 8, maxTouchPoints: 0, onLine: true,
    // A browser whose storage promises never settle (seen in some embedded views).
    storage: { estimate: () => new Promise(() => {}), persisted: () => new Promise(() => {}) } },
});

const m = await import("../src/ui/metrics.js");
// Importing the capability module is enough: no watchCapabilities(), no boot.js.
await import("../src/telemetry/capabilities.js");
const { stripUnsafeFields, validEvent } = await import("../src/worker/observability.js");

const flush = () => window.dispatchEvent(new Event("pagehide"));
const sent = () => { flush(); return posts.splice(0); };
const name = e => e.event + "/" + e.action;

m.startMetrics("app");

test("the first run of a visit is preceded by its capability snapshot, sent at once", () => {
  m.opened("voice", "route");
  sent();
  m.begin("voice", "script")("ready");
  const events = sent();
  const order = events.map(name);
  const snap = order.indexOf("capability/snapshot"), start = order.indexOf("run_started/script");
  assert.ok(snap >= 0, "a snapshot was sent: " + order.join(", "));
  assert.ok(snap < start, "the snapshot precedes run_started: " + order.join(", "));
  const snapshot = events[snap], run = events[start];
  assert.equal(snapshot.visit, run.visit, "same visit");
  assert.equal(snapshot.basic, true);
  assert.equal(typeof snapshot.wasm_simd, "boolean");
  // Storage never answered, so its facts are left out rather than holding the snapshot.
  assert.equal("persisted" in snapshot, false);
  for (const e of [snapshot, run]) assert.ok(validEvent(stripUnsafeFields({ ...e })), name(e) + " passes the collector");
});

test("later runs in the same visit send no second snapshot", () => {
  m.begin("voice", "script")("ready");
  m.begin("transcribe", "file")("ready");
  const order = sent().map(name);
  assert.equal(order.filter(n => n === "capability/snapshot").length, 0, order.join(", "));
  assert.equal(order.filter(n => n === "run_started/script" || n === "run_started/file").length, 2);
});

test("a new visit gets its own snapshot before its first run", () => {
  const old = sent().concat(posts.splice(0));
  // The website off switch, then on again (src/ui/metrics.js listens for both).
  const toggle = value => {
    if (value) localStorage.setItem("td-basic-v1", value);
    else localStorage.removeItem("td-basic-v1");
    window.dispatchEvent(Object.assign(new Event("storage"), { key: "td-basic-v1" }));
  };
  toggle("off");
  toggle(null);
  m.opened("voice", "route");
  sent();
  m.begin("voice", "script")("ready");
  const events = sent();
  const order = events.map(name);
  const snap = order.indexOf("capability/snapshot"), start = order.indexOf("run_started/script");
  assert.ok(start >= 0, order.join(", "));
  assert.ok(snap >= 0 && snap < start, "the new visit's first run is preceded by a snapshot: " + order.join(", "));
  assert.equal(events[snap].visit, events[start].visit);
  assert.ok(!old.some(e => e.visit === events[start].visit), "a new visit ID");
});
