import test from "node:test";
import assert from "node:assert/strict";
import { validEvent } from "../src/worker/observability.js";

// A website page in Node: storage, location and a collector reply we choose.
function page(t, { search = "", reply = () => new Response(null, { status: 202 }) } = {}) {
  const storage = () => {
    const data = new Map();
    return { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)), removeItem: k => data.delete(k) };
  };
  const requests = [];
  const globals = {
    self: globalThis, window: new EventTarget(), innerWidth: 380, location: { search },
    sessionStorage: storage(), localStorage: storage(),
    fetch: async (_, init) => { requests.push(JSON.parse(init.body)); return reply(requests.length); },
  };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  }
  return requests;
}
const tick = () => new Promise(resolve => setImmediate(resolve));
// The collector removes the mark before it validates, so compare without it.
const stripped = e => { const { probe, ...rest } = e; return rest; };

test("?td_probe=audit marks every report from this tab, including the one sent on close", async t => {
  const requests = page(t, { search: "?td_probe=audit" });
  const { startMetrics, begin } = await import("../src/ui/metrics.js?probe-url");
  startMetrics("app");
  const finish = begin("voice", "script");
  await tick();
  // The ending waits in the queue until the page closes.
  finish("ready");
  const before = requests.length;
  window.dispatchEvent(new Event("pagehide"));
  await tick();
  assert.equal(requests.length, before + 1);
  assert.ok(requests.at(-1).some(e => e.event === "run_finished"));
  const events = requests.flat();
  for (const e of events) assert.equal(e.probe, "audit", e.event);
  assert.ok(events.every(e => validEvent(stripped(e))));
  assert.equal(sessionStorage.getItem("td-probe"), "audit");
});

test("a probe request's reply marks the reports the page sends later, such as on close", async t => {
  // Only the first request carried the probe header, so only its reply says so.
  const requests = page(t, {
    reply: n => new Response(null, { status: 202, headers: n === 1 ? { "X-ToolDrawer-Probe": "audit" } : {} }),
  });
  const { startMetrics, begin } = await import("../src/ui/metrics.js?probe-echo");
  startMetrics("app");
  const finish = begin("voice", "script");
  await tick();
  assert.ok(requests[0].every(e => e.probe === undefined));
  finish("ready");
  window.dispatchEvent(new Event("pagehide"));
  await tick();
  const closing = requests.slice(1).flat();
  assert.ok(closing.some(e => e.event === "run_finished"));
  for (const e of closing) assert.equal(e.probe, "audit", e.event);
});

test("ordinary pages never send the mark and ?td_probe=0 clears it", async t => {
  const requests = page(t, { search: "?td_probe=0" });
  sessionStorage.setItem("td-probe", "audit");
  const { startMetrics, begin } = await import("../src/ui/metrics.js?probe-off");
  startMetrics("app");
  begin("voice", "script")("ready");
  window.dispatchEvent(new Event("pagehide"));
  await tick();
  assert.ok(requests.flat().length >= 2);
  assert.ok(requests.flat().every(e => !("probe" in e) || e.probe === undefined));
  assert.equal(sessionStorage.getItem("td-probe"), null);
});

test("a busy collector gets a second, later retry before a batch counts as lost", async t => {
  const statuses = [429, 429, 202];
  const requests = page(t, { reply: n => new Response(null, { status: statuses[n - 1] ?? 202 }) });
  const waits = [];
  const delay = globalThis.setTimeout;
  const old = Object.getOwnPropertyDescriptor(globalThis, "setTimeout");
  Object.defineProperty(globalThis, "setTimeout", { configurable: true,
    value: (fn, ms, ...args) => ms >= 1500 ? (waits.push(ms), delay(fn, 0, ...args)) : delay(fn, ms, ...args) });
  t.after(() => Object.defineProperty(globalThis, "setTimeout", old));
  const { startMetrics, begin } = await import("../src/ui/metrics.js?busy");
  startMetrics("app");
  begin("voice", "script");
  for (let i = 0; i < 10 && requests.length < 3; i++) await new Promise(resolve => delay(resolve, 5));
  assert.equal(requests.length, 3);
  assert.deepEqual(requests[2], requests[0]);
  assert.equal(waits[0], 1500);
  assert.ok(waits[1] >= 15000 && waits[1] <= 20000, String(waits[1]));
  // Nothing was lost, so the next report does not claim missing events.
  begin("voice", "script");
  await new Promise(resolve => delay(resolve, 5));
  assert.equal(requests.at(-1)[0].missing_events, undefined);
});
