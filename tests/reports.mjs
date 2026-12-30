// The collector refuses a whole report when it does not know one action, field or
// label in it (src/worker/event-schema.js), and nobody hears about it. This holds
// what a panel reports to the same rules, so the test that drives the panel fails.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { onDiagnostic, reporting, startMetrics } from "../src/ui/metrics.js";
import { stripUnsafeFields, validEvent } from "../src/worker/event-schema.js";

// A browser whose owner allows detailed reports. Node cannot fetch "/api/events",
// so nothing leaves the test. A test with its own fetch has to answer that address.
const STORES = ["window", "localStorage", "sessionStorage"];
// Newer Node versions have storage of their own, which never holds that permission.
const nodeOwn = new Map(STORES.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)?.get]));
const store = { getItem: key => key === "td-metrics-v1" ? "on" : null, setItem() {}, removeItem() {} };

/** `tool` is the id of the panel that the test opens. */
export function checkReports(t, tool) {
  const refused = new Set();
  const stop = onDiagnostic(({ event, action, fields }) => {
    const report = { tool, surface: "web", edition: "full", ...fields, event, action, visit: randomUUID(), id: randomUUID() };
    if (!validEvent(stripUnsafeFields(report))) refused.add(`${event} ${action} ${JSON.stringify(fields)}`);
  });
  t.after(() => {
    stop();
    assert.deepEqual([...refused], [], "The collector refuses these reports. Add what is new to src/worker/event-schema.js or src/telemetry/.");
  });
  // startMetrics registers lifecycle listeners for the lifetime of one page.
  const browser = {
    window: new EventTarget(), self: {}, document: undefined, localStorage: store, sessionStorage: store, innerWidth: 420,
    location: new URL("https://tooldrawer.app/"), navigator: { userAgent: "", hardwareConcurrency: 8, maxTouchPoints: 0 },
  };
  const before = Object.keys(browser).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  for (const name in browser) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: browser[name] });
  startMetrics("app");
  const undo = ([name, own]) => own ? Object.defineProperty(globalThis, name, own) : delete globalThis[name];
  // Every report checks this browser's choice again, so the page keeps its storage until the test ends.
  const kept = before.filter(([name, own]) => STORES.includes(name) && (!own || (own.get && own.get === nodeOwn.get(name))));
  for (const entry of before) if (!kept.includes(entry)) undo(entry);
  t.after(() => { for (const entry of kept) undo(entry); });
  assert.ok(reporting(), "Reporting did not start, so no run is checked. Does the stand-in browser lack something?");
}
