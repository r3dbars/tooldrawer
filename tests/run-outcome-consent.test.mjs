// The card's diagnostics switch also stops the run outcome to the chat. Uses the real metrics.js in
// a minimal card page: no reporting ticket, so only the person's choice decides.
import { test } from "node:test";
import assert from "node:assert/strict";

const element = tag => ({
  tag, children: [], style: {}, checked: false, textContent: "",
  append(...n) { this.children.push(...n); }, prepend(...n) { this.children.unshift(...n); },
  addEventListener() {}, setAttribute() {}, before() {},
});
Object.assign(globalThis, {
  self: { crossOriginIsolated: true, Worker() {} },
  window: new EventTarget(),
  innerWidth: 390,
  location: { search: "", origin: "https://card.example.com", protocol: "https:" },
  document: { createElement: element, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], body: element("body") },
  fetch: async () => { throw Error("offline test"); },
});
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { userAgent: "Mozilla/5.0 (Macintosh) Safari/605.1.15", hardwareConcurrency: 8, deviceMemory: 8, maxTouchPoints: 0, onLine: true },
});

const metrics = await import("../src/ui/metrics.js");
const { setOutcomeSink } = await import("../src/ui/run-outcome.js");
const sent = [];
setOutcomeSink(o => sent.push(o), { isTool: () => true });
const settle = () => new Promise(r => setTimeout(r, 400));

test("a card tells the chat how a run ended, until the person turns Card diagnostics off", async () => {
  metrics.startMetrics("panel", true);
  metrics.opened("voice", "route");
  const settings = element("section");
  metrics.offerPanelMetrics(settings);
  const box = settings.children.find(c => c.tag === "label").children.find(c => c.tag === "input");

  metrics.begin("voice", "script")("ready");
  await settle();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].tool, "voice");
  assert.equal(sent[0].status, "ok");

  box.checked = false;
  box.onchange();
  metrics.begin("voice", "script")("failed");
  await settle();
  assert.equal(sent.length, 1, "no outcome after Card diagnostics is turned off");
});
