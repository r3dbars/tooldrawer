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
  // No ticket means neither take has a telemetry run ID. The chat still
  // needs to distinguish the pending save from an identical new outcome.
  const firstSave = metrics.outcome("export", "voice");
  firstSave("requested", { format: "audio" });
  metrics.begin("voice", "script")("ready");
  firstSave("host_confirmed");
  await settle();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].tool, "voice");
  assert.equal(sent[0].status, "ok");
  assert.equal(sent[0].saved, "no");

  // Opt-out after delivery: Save must not emit a fresh saved:"yes" outcome.
  box.checked = false;
  box.onchange();
  const exp = metrics.outcome("export", "voice");
  exp("browser_started", { format: "audio" });
  exp("host_confirmed", { format: "audio" });
  await settle();
  assert.equal(sent.length, 1, "Save after turning Card diagnostics off sends no outcome");

  // Later runs after opt-out also send nothing.
  metrics.begin("voice", "script")("failed");
  metrics.fileRejected("transcribe", "empty_input");
  await settle();
  assert.equal(sent.length, 1, "no outcome after Card diagnostics is turned off");

  // Re-enabling diagnostics restores outcomes, and turning off mid-debounce cancels the pending timer.
  box.checked = true;
  box.onchange();
  metrics.begin("voice", "script")("ready");
  box.checked = false;
  box.onchange();
  await settle();
  assert.equal(sent.length, 1, "turning Card diagnostics off cancels pending debounced outcome");

  // Turning off via the top Card diagnostics button (basic mode) cancels pending timers and blocks Save too.
  const ticket = `${Date.now()}.0f8b2c4e-1d2a-4b3c-8d4e-5f6a7b8c9d0e.${"A".repeat(43)}=`;
  metrics.acceptPanelTicket(ticket);
  const details = globalThis.document.body.children.find(c => c.id === "td-panel-diagnostics");
  const toggleBtn = details.children.find(c => c.tag === "button");
  // Diagnostics are currently off; turn them on, run, let outcome deliver, then turn off via the button.
  toggleBtn.onclick();
  metrics.begin("voice", "script")("ready");
  await settle();
  assert.equal(sent.length, 2, "re-enabled card diagnostics sends outcome");
  toggleBtn.onclick(); // turns Card diagnostics off (setPanelReporting(false, true))
  metrics.outcome("export", "voice")("browser_started", { format: "audio" });
  metrics.outcome("export", "voice")("host_confirmed", { format: "audio" });
  await settle();
  assert.equal(sent.length, 2, "Save after Card diagnostics button opt-out sends no outcome");

  // GPC blocks both runEnded and resultSaved even when diagnostics are turned back on.
  toggleBtn.onclick();
  const prevNav = globalThis.navigator;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { ...prevNav, globalPrivacyControl: true },
  });
  try {
    metrics.begin("voice", "script")("ready");
    metrics.outcome("export", "voice")("browser_started", { format: "audio" });
    metrics.fileRejected("transcribe", "unsupported_format");
    await settle();
    assert.equal(sent.length, 2, "GPC blocks both runEnded and resultSaved");
  } finally {
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: prevNav });
  }

  // A rejected file never starts inference, but the chat can still see why it failed.
  metrics.opened("transcribe", "route");
  metrics.fileRejected("transcribe", "empty_input");
  await settle();
  assert.equal(sent.length, 3);
  assert.deepEqual(sent.at(-1), {
    tool: "transcribe", status: "failed", err_code: "empty_input", stage: "read", ms_band: "under_1s", saved: "no",
  });
});
