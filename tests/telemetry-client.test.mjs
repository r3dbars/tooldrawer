import test from "node:test";
import assert from "node:assert/strict";
import { validEvent } from "../src/worker/event-schema.js";
import { hostApp, osMajor, isWebview } from "../src/telemetry/host-app.js";
import { formatEntry, mountDiagnostics } from "../src/ui/diagnostics-view.js";
import { Element } from "./helpers.mjs";
import { CONTROLS, CONTROL_SET } from "../src/telemetry/controls/index.js";

// Area lists fill in separately. Until one has a label, exercise the gate with a
// label added to the in-memory set only; the collector check then needs a real one.
const CONTROL = CONTROLS[0] ?? "player.test_only";
CONTROL_SET.add(CONTROL);
const collectorKnows = CONTROLS.includes(CONTROL);

// Synthetic user agents. No request leaves the process: fetch is a recorder.
const UA = {
  safariMac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15",
  chromeMac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  safariIphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1",
  iosWebview: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
  chromeAndroid: "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  androidWebview: "Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36",
  claudeDesktop: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Claude/0.9.3 Chrome/128.0.6613.36 Electron/32.0.1 Safari/537.36",
  chatgptIos: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 ChatGPT/1.2024.1",
  windowsChrome: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
};
const CLAUDE_ORIGIN = "https://0123456789abcdef0123456789abcdef.claudemcpcontent.com";
const CHATGPT_ORIGIN = "https://tooldrawer-app.web-sandbox.oaiusercontent.com";
const TICKET = `${Date.now()}.0f8b2c4e-1d2a-4b3c-8d4e-5f6a7b8c9d0e.${"A".repeat(43)}=`;

test("hostApp names the app from client name, origin, protocol and user agent", () => {
  const cases = [
    [{ clientName: "Claude", ua: UA.iosWebview, origin: CLAUDE_ORIGIN, embedded: true }, "claude_ios"],
    [{ clientName: "claude-ai", ua: UA.claudeDesktop, origin: CLAUDE_ORIGIN, embedded: true }, "claude_desktop"],
    [{ clientName: "Claude", ua: UA.chromeMac, origin: CLAUDE_ORIGIN, embedded: true }, "claude_web"],
    [{ clientName: "", ua: UA.androidWebview, origin: CLAUDE_ORIGIN, embedded: true }, "claude_android"],
    [{ clientName: "", ua: UA.safariMac, origin: CHATGPT_ORIGIN, embedded: true }, "chatgpt_web"],
    [{ clientName: "ChatGPT", ua: UA.chatgptIos, origin: CHATGPT_ORIGIN, embedded: true }, "chatgpt_ios"],
    [{ clientName: "", ua: UA.iosWebview, origin: CHATGPT_ORIGIN, embedded: true }, "chatgpt_ios"],
    [{ ua: UA.safariIphone, origin: "https://tooldrawer.app" }, "browser"],
    [{ ua: UA.chromeAndroid, origin: "https://tooldrawer.app" }, "browser"],
    [{ ua: UA.chromeMac, protocol: "sand-mcp-app:", embedded: true }, "grok"],
    [{ clientName: "T3 Code", ua: UA.chromeMac, embedded: true }, "t3"],
    [{ clientName: "Mystery Host", ua: UA.chromeMac, embedded: true }, "other"],
    [{ origin: "not a url", embedded: true }, "other"],
  ];
  for (const [input, want] of cases) assert.equal(hostApp(input), want, JSON.stringify(input));
});

test("osMajor and isWebview read only coarse facts from the user agent", () => {
  assert.equal(osMajor(UA.safariIphone), 18);
  assert.equal(osMajor(UA.chromeAndroid), 15);
  assert.equal(osMajor(UA.windowsChrome), 10);
  assert.equal(osMajor(UA.safariMac), 0, "macOS is frozen at 10.15, so unknown");
  assert.equal(osMajor("nothing"), 0);
  assert.equal(isWebview(UA.iosWebview), true);
  assert.equal(isWebview(UA.safariIphone), false);
  assert.equal(isWebview(UA.androidWebview), true);
  assert.equal(isWebview(UA.chromeAndroid), false);
  assert.equal(isWebview(UA.chromeMac), false);
});

let instance = 0;
const storage = () => {
  const data = new Map();
  return { data, getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)), removeItem: k => data.delete(k) };
};
const element = tag => ({
  tag, children: [], style: {}, append(...n) { this.children.push(...n); }, prepend(...n) { this.children.unshift(...n); },
  addEventListener() {}, setAttribute() {},
});

// A fake page around a fresh copy of the real metrics module.
// Basic website diagnostics are on by default. These tests turn them off with
// the privacy-page switch unless they ask for basic; tests/telemetry-basic-default
// covers the default.
async function page(t, { ua = UA.safariMac, search = "", origin = "https://tooldrawer.app", consent = false, embedded = false, clock, basic = false } = {}) {
  const posts = [];
  const local = storage();
  if (consent) local.setItem("td-metrics-v1", "on");
  else if (!basic) local.setItem("td-basic-v1", "off");
  const window = new EventTarget();
  const globals = {
    self: { crossOriginIsolated: false },
    window,
    innerWidth: 420,
    localStorage: local,
    sessionStorage: storage(),
    location: { search, origin, protocol: new URL(origin).protocol },
    navigator: { userAgent: ua, hardwareConcurrency: 8, maxTouchPoints: 0, onLine: true },
    fetch: async (url, init) => {
      const body = JSON.parse(init.body);
      posts.push({ url, events: Array.isArray(body) ? body : body.events });
      return new Response(null, { status: 202 });
    },
  };
  if (embedded) globals.document = { createElement: element, getElementById: () => null, querySelectorAll: () => [], body: element("body") };
  if (clock) globals.performance = { now: () => clock.now };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => (old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]));
  }
  const m = await import(`../src/ui/metrics.js?client=${++instance}`);
  m.startMetrics(embedded ? "panel" : "app", embedded);
  const flush = () => window.dispatchEvent(new Event("pagehide"));
  t.after(flush);
  const events = () => { flush(); return posts.flatMap(p => p.events); };
  return { m, posts, local, window, events };
}

test("reporting off: errors, controls and model loads stay in the local log and nothing is sent", async t => {
  const { m, posts, events } = await page(t);
  const err = new TypeError("Failed to fetch https://example.test/model.onnx for Avery Quill");
  m.reportError("model_fetch", err, { model_id: "kokoro", backend: "webgpu", script: "secret words" });
  m.control(CONTROL, { on: true, text: "secret words" });
  m.modelTimer("kokoro").fail(new Error("timeout"));
  assert.deepEqual(events(), []);
  assert.equal(posts.length, 0);
  const log = m.diagnosticLog();
  const error = log.find(e => e.event === "error" && e.action === "model_fetch");
  assert.equal(error.sent, false);
  assert.equal(error.fields.err_name, "TypeError");
  assert.equal(error.fields.err_code, "fetch_failed");
  assert.match(error.fields.err_msg, /<url>/, "the local copy keeps the scrubbed message");
  assert.doesNotMatch(JSON.stringify(log), /secret|example\.test/);
  assert.ok(log.some(e => e.event === "model_load" && e.action === "failed" && !e.sent));
  assert.equal(m.diagnosticSummary().reporting, "off");
});

for (const mode of ["off", "basic", "detailed"]) {
  test(`Copy report keeps error messages on screen only, including when the clipboard is blocked (${mode})`, async t => {
    const { m } = await page(t, { basic: mode === "basic", consent: mode === "detailed" });
    assert.equal(m.diagnosticSummary().reporting, mode);
    const err = Object.assign(new Error("Could not play Quindle Meadow rehearsal.wav"), { code: "decode_failed" });
    m.reportError("playback", err, { tool: "voice", err_site: "review_player" });

    const container = new Element("div");
    container.ownerDocument = {
      head: new Element("head"), getElementById: () => null,
      createElement: tag => Object.assign(new Element(tag), { isConnected: true }),
    };
    const dispose = mountDiagnostics(container, m);
    t.after(dispose);
    assert.match(container.textContent, /message: Could not play/);
    const copy = container.querySelector(".tdd-keys button");
    const fallback = container.querySelector("textarea");
    let copied, selected;
    navigator.clipboard = { writeText(text) { copied = text; } };
    await copy.onclick();
    assert.equal(fallback.hidden, true);
    navigator.clipboard.writeText = () => { throw Error("blocked"); };
    fallback.select = () => { selected = fallback.value; };
    await copy.onclick();
    assert.equal(fallback.hidden, false);
    for (const text of [copied, selected]) {
      assert.match(text, /playback, Error, decode_failed/);
      assert.match(text, /err_site=review_player/);
      assert.doesNotMatch(text, /message:|err_msg|Could not play|Quindle|Meadow|rehearsal/i);
    }
    assert.ok(m.diagnosticLog().some(e => e.fields.err_msg), "copy leaves the local log intact");
  });
}

test("detailed web report: bounded error fields, scrubbed message, active run, budget and dedupe", async t => {
  const clock = { now: 1000 };
  const { m, events } = await page(t, { consent: true, clock });
  m.opened("voice", "route");
  const finish = m.begin("voice", "script");
  const err = Object.assign(new Error('Could not load "my secret file.wav" from /Users/someone/x/y'), { name: "NotReadableError" });
  m.reportError("input_read", err, { attempt: 2, filename: "nope.wav" });
  m.reportError("input_read", err); // duplicate within 2 s
  clock.now += 2500;
  m.reportError("input_read", err);
  finish("failed");
  const sent = events();
  assert.ok(sent.every(validEvent), JSON.stringify(sent.filter(e => !validEvent(e))));
  const errors = sent.filter(e => e.event === "error");
  assert.equal(errors.length, 2, "identical errors inside 2 s collapse");
  const [first] = errors;
  const run = sent.find(e => e.event === "run_started").run;
  assert.equal(first.run, run);
  assert.equal(first.err_name, "NotReadableError");
  assert.equal(first.attempt, 2);
  assert.equal(first.online, true);
  assert.equal(first.filename, undefined);
  assert.equal(first.err_msg, undefined, "a browser message without a fixed code stays on the device");
  assert.doesNotMatch(JSON.stringify(sent), /secret|someone/);
  assert.equal(first.host_app, "browser");
  assert.equal(typeof first.os_major, "number");

  for (let i = 0; i < 40; i++) { clock.now += 2001; m.reportError("ui", new Error("x")); }
  assert.equal(events().filter(e => e.event === "error").length, 25, "at most 25 error events per view");
});

for (const basic of [true, false]) test(`a quick retry reports its own failure once (${basic ? "basic" : "detailed"})`, async t => {
  const clock = { now: 1000 };
  const { m, events } = await page(t, { basic, consent: !basic, clock });
  m.opened("transcribe", "route");
  for (const retry of [undefined, true, true]) {
    const finish = m.begin("transcribe", "file", { retry });
    const error = new TypeError("Failed to fetch https://example.com/private-take.wav");
    m.reportError("model_fetch", error);
    m.reportError("model_fetch", error);
    finish("failed", {}, error);
    clock.now += 300;
  }
  const sent = events();
  assert.ok(sent.every(validEvent));
  assert.doesNotMatch(JSON.stringify(sent), /private-take|example\.com/);
  const starts = sent.filter(e => e.event === "run_started");
  assert.equal(starts.length, 3);
  assert.deepEqual(sent.filter(e => e.event === "error").map(e => e.run), starts.map(e => e.run));
  for (const [i, start] of starts.entries()) {
    const end = sent.find(e => e.event === "run_finished" && e.run === start.run);
    assert.equal(end.action, "failed");
    assert.equal(end.err_code, "fetch_failed");
    for (const e of [start, end]) {
      assert.equal(e.retry_of, basic ? undefined : starts[i - 1]?.run);
      assert.equal(e.workflow, basic ? undefined : starts[0].run);
    }
  }
});

test("a recovered error does not hide the final failure that follows it inside 2 s", async t => {
  const clock = { now: 1000 };
  const { m, events } = await page(t, { consent: true, clock });
  const err = new TypeError("Failed to fetch");
  m.reportError("model_fetch", err, { model_id: "moonshine", backend: "wasm", attempt: 1, fallback: true });
  clock.now += 300;
  m.reportError("model_fetch", err, { model_id: "moonshine", backend: "wasm", attempt: 2 });
  m.reportError("model_fetch", err, { model_id: "moonshine", backend: "wasm", attempt: 2 }); // duplicate within 2 s
  const errors = events().filter(e => e.event === "error" && e.action === "model_fetch");
  assert.deepEqual(errors.map(e => [e.err_code, e.fallback ?? false, e.attempt]), [["fetch_failed", true, 1], ["fetch_failed", false, 2]]);
});

test("two tools that fail the same way inside 2 s are two reports", async t => {
  const { m, events } = await page(t, { consent: true, clock: { now: 1000 } });
  const full = () => Object.assign(new Error("x"), { name: "QuotaExceededError" });
  for (const tool of ["edit-video", "add-captions", "edit-video"]) m.reportError("export", full(), { tool });
  assert.deepEqual(events().filter(e => e.event === "error").map(e => e.tool), ["edit-video", "add-captions"]);
});

for (const basic of [true, false]) {
  test(`model fallback keeps only fixed labels in ${basic ? "basic" : "detailed"} reports`, async t => {
    const { m, events } = await page(t, { basic, consent: !basic });
    const timer = m.modelTimer("kokoro", { backend: "wasm", attempt: 1 });
    timer.mark("start");
    const valid = { err_name: "TypeError", err_code: "webgpu_unavailable", gpu_vendor: "apple", execution: "main" };
    timer.mark("fallback", valid);
    timer.mark("fallback", Object.fromEntries(Object.keys(valid).map(key => [key, "unlisted"])));
    timer.done();
    const rows = events().filter(e => e.event === "model_load" && e.action === "fallback");
    assert.equal(rows.length, 2);
    for (const [key, value] of Object.entries(valid)) {
      assert.equal(rows[0][key], value);
      assert.equal(rows[1][key], undefined);
    }
    assert.ok(rows.every(validEvent));
  });

  test(`long runs keep valid timings and fixed backend labels in ${basic ? "basic" : "detailed"} reports`, async t => {
    const clock = { now: 0 };
    const { m, events } = await page(t, { basic, consent: !basic, clock });
    m.opened("transcribe", "route");
    for (const backend of ["wasm", "unknown", "private_label", 3]) {
      const finish = m.begin("transcribe", "file");
      clock.now += 86400001;
      finish("ready", { backend, compute_ms: 86400001, decode_ms: 12.6, read_ms: -1 });
    }
    m.metric("panel", "mount", { ttfb_ms: 86400001, blocked_ms: 600001 });
    const rows = events();
    const ends = rows.filter(e => e.event === "run_finished");
    assert.deepEqual(ends.map(e => e.backend), ["wasm", "other", "other", undefined]);
    for (const e of ends)
      assert.deepEqual([e.ms, e.compute_ms, e.decode_ms, e.read_ms], [86400000, 86400000, 13, 0]);
    const panel = rows.find(e => e.event === "panel");
    assert.deepEqual([panel.ttfb_ms, panel.blocked_ms], [86400000, 600000]);
    assert.ok(rows.every(validEvent));
  });
}

test("modelTimer reports per-stage and cumulative timings and ignores marks after the end", async t => {
  const clock = { now: 0 };
  const { m, events } = await page(t, { consent: true, clock });
  const timer = m.modelTimer("kokoro", { backend: "webgpu", attempt: 1 });
  const at = (ms, stage, extra) => { clock.now = ms; timer.mark(stage, extra); };
  at(10, "start");
  at(20, "fetch_start");
  at(520, "fetch_done", { bytes_mb: 32 });
  at(600, "verify_done");
  at(900, "decode_done");
  at(1400, "session_created");
  clock.now = 1500;
  timer.done();
  timer.fail(new Error("late failure after ready"));
  at(1700, "first_infer");
  at(1800, "fetch_start"); // after the end: ignored
  timer.fail(new Error("late"));
  const loads = events().filter(e => e.event === "model_load");
  assert.ok(loads.every(validEvent));
  assert.deepEqual(loads.map(e => e.action), ["start", "fetch_start", "fetch_done", "verify_done", "decode_done", "session_created", "ready", "first_infer"]);
  const by = Object.fromEntries(loads.map(e => [e.action, e]));
  assert.equal(by.fetch_done.ms, 500);
  assert.equal(by.fetch_done.fetch_ms, 500);
  assert.equal(by.fetch_done.bytes_mb, 32);
  assert.equal(by.verify_done.verify_ms, 80);
  assert.equal(by.ready.decode_ms, 300);
  assert.equal(by.ready.session_ms, 500);
  assert.equal(by.ready.load_ms, 1500);
  assert.equal(by.first_infer.first_infer_ms, 200);
  assert.ok(loads.every(e => e.model_id === "kokoro" && e.backend === "webgpu" && e.attempt === 1));
  assert.equal(events().filter(e => e.event === "error").length, 0);

  clock.now = 2000;
  const failing = m.modelTimer("moonshine", { backend: "wasm" });
  failing.mark("fetch_start");
  clock.now = 2300;
  failing.fail(Object.assign(new Error("HTTP 503"), { status: 503 }));
  failing.fail(new Error("again"));
  failing.mark("ready");
  const sent = events();
  const failed = sent.filter(e => e.event === "model_load" && e.model_id === "moonshine" && e.action === "failed");
  assert.equal(failed.length, 1);
  assert.equal(failed[0].err_code, "http_503");
  assert.equal(failed[0].load_ms, 300);
  const error = sent.find(e => e.event === "error");
  assert.equal(error.action, "model_fetch");
  assert.equal(error.model_id, "moonshine");
  assert.equal(error.status, 503);
  assert.ok(sent.every(validEvent));
});

test("control: consent gated, label checked, fields allowlisted and budgeted", async t => {
  const { m, events } = await page(t, { consent: true });
  m.control("player.made_up_label", { on: true });
  m.control(CONTROL, { on: true, rate_pct: 125.4, label: "Play the secret", voice_id: "System voice of Avery", position_s: -3 });
  for (let i = 0; i < 100; i++) m.control(CONTROL, { on: i % 2 === 0 });
  const sent = events().filter(e => e.event === "control");
  assert.equal(sent.length, 80, "at most 80 per control per view");
  assert.equal(sent[0].action, CONTROL);
  assert.equal(new Set(sent.map(e => e.view_id)).size, 1);
  assert.equal(sent[0].rate_pct, 125);
  assert.equal(sent[0].position_s, 0);
  assert.equal(sent[0].voice_id, "other", "an unknown voice name never becomes a label");
  assert.equal(sent[0].label, undefined);
  if (collectorKnows) assert.ok(sent.every(validEvent));
  assert.ok(!m.diagnosticLog().some(e => e.action === "player.made_up_label"));
});

test("control: at most 400 per view across labels, and nothing without consent", async t => {
  const labels = Array.from({ length: 6 }, (_, i) => "player.budget_" + i);
  for (const id of labels) CONTROL_SET.add(id);
  t.after(() => labels.forEach(id => CONTROL_SET.delete(id)));
  {
    const { m, events } = await page(t, { consent: true });
    for (const id of labels) for (let i = 0; i < 80; i++) m.control(id, { index: i });
    assert.equal(events().filter(e => e.event === "control").length, 400);
  }
  {
    const { m, events } = await page(t);
    m.control(labels[0], { on: true });
    assert.deepEqual(events(), []);
    const entry = m.diagnosticLog().find(e => e.event === "control");
    assert.deepEqual(entry.fields, { on: true });
    assert.equal(entry.sent, false);
  }
});

test("basic panel diagnostics send errors, model loads and panel events but never controls or messages", async t => {
  const { m, events } = await page(t, { embedded: true, ua: UA.iosWebview, origin: CLAUDE_ORIGIN });
  m.connected("Claude", {});
  m.acceptPanelTicket(TICKET);
  assert.equal(m.diagnosticSummary().reporting, "basic");
  m.setBackend("webgpu", "apple");
  m.panelEvent("mode", { mode: "restricted", handshake_ms: 120, note: "x" });
  m.reportError("model_fetch", new TypeError("Load failed"), { model_id: "kokoro" });
  m.control(CONTROL, { on: true });
  m.modelTimer("kokoro").mark("start");
  const sent = events();
  assert.ok(sent.every(e => e.basic === true));
  assert.ok(sent.every(validEvent), JSON.stringify(sent.filter(e => !validEvent(e))));
  assert.equal(sent.filter(e => e.event === "control").length, 0);
  const error = sent.find(e => e.event === "error");
  assert.equal(error.err_msg, undefined);
  assert.equal(error.err_code, "fetch_failed");
  assert.equal(error.host_app, "claude_ios");
  assert.equal(error.gpu_vendor, "apple");
  assert.equal(error.backend, "webgpu");
  const panel = sent.find(e => e.event === "panel");
  assert.equal(panel.mode, "restricted");
  assert.equal(panel.note, undefined);
  assert.ok(sent.some(e => e.event === "model_load" && e.action === "start"));
  const local = m.diagnosticLog().find(e => e.event === "error");
  assert.equal(local.sent, true);
  assert.equal(local.fields.err_msg, "Load failed", "the local log keeps the message");
});

// Card runs once arrived with no host_app, from builds whose basic events carried no
// device fields. Every basic run event must name a host_app in every chat host, before
// and after the host names itself.
test("every basic card run event names a host app in each chat host", async t => {
  const hosts = [
    [{ ua: UA.iosWebview, origin: CLAUDE_ORIGIN }, "Claude", "claude_ios"],
    [{ ua: UA.chromeMac, origin: CHATGPT_ORIGIN }, "ChatGPT", "chatgpt_web"],
    [{ ua: UA.iosWebview, origin: "sand-mcp-app://panel" }, "", "grok"],
    [{ ua: UA.chromeMac, origin: "https://panel.example.test" }, "codex-example-host", "codex"],
  ];
  for (const [where, name, want] of hosts) {
    const { m, events } = await page(t, { embedded: true, basic: true, ...where });
    m.acceptPanelTicket(TICKET);
    const early = m.begin("voice", "prefill");
    early("ready");
    m.connected(name, {});
    const late = m.begin("voice", "prefill");
    late("ready");
    const runs = events().filter(e => e.event === "run_started" || e.event === "run_finished");
    assert.equal(runs.length, 4, want);
    assert.ok(runs.every(e => e.basic === true && typeof e.host_app === "string" && e.host_app), want + ": " + JSON.stringify(runs.map(e => e.host_app)));
    assert.ok(runs.every(validEvent), want);
    assert.deepEqual(runs.slice(2).map(e => e.host_app), [want, want], "after the host names itself");
  }
});

test("the debug flag marks events but never turns reporting on", async t => {
  {
    const { m, local, events } = await page(t, { search: "?td_debug=1" });
    assert.equal(local.getItem("td-debug"), "1");
    m.reportError("ui", new Error("x"));
    assert.deepEqual(events(), [], "debug alone sends nothing");
    assert.equal(m.diagnosticSummary().debug, true);
  }
  {
    const { m, events } = await page(t, { search: "?td_debug=1", consent: true });
    m.reportError("ui", new Error("x"));
    const sent = events();
    assert.ok(sent.length && sent.every(e => e.debug === true && validEvent(e)));
  }
  {
    const { local } = await page(t, { search: "?td_debug=0" });
    assert.equal(local.getItem("td-debug"), null);
  }
});

test("window errors reach reportError and keep the three-per-view cap", async t => {
  const clock = { now: 0 };
  const { window, events } = await page(t, { consent: true, clock });
  for (let i = 0; i < 6; i++) {
    clock.now += 3000;
    window.dispatchEvent(Object.assign(new Event("error"), { error: new RangeError("Maximum call stack size exceeded") }));
  }
  const sent = events();
  assert.equal(sent.filter(e => e.event === "issue").length, 3);
  const errors = sent.filter(e => e.event === "error");
  assert.equal(errors.length, 3);
  assert.equal(errors[0].action, "script");
  assert.equal(errors[0].err_name, "RangeError");
});

for (const basic of [true, false]) test(`script errors and promise rejections scrub media filenames (${basic ? "basic" : "detailed"})`, async t => {
  const { m, window, events } = await page(t, { basic, consent: !basic });
  m.opened("transcribe", "route");
  window.dispatchEvent(Object.assign(new Event("unhandledrejection"), {
    reason: new DOMException("Unable to decode Quindle (2).WAVE", "EncodingError"),
  }));
  window.dispatchEvent(Object.assign(new Event("error"), {
    error: new Error("Unsupported format: Meadow's-take.weba"),
    filename: "https://example.com/decoder.js",
  }));
  const sent = events();
  assert.deepEqual(sent.filter(e => e.event === "error").map(e => [e.action, e.err_code]), [
    ["promise", "decode_failed"], ["script", "unsupported_format"],
  ]);
  assert.doesNotMatch(JSON.stringify(sent), /Quindle|Meadow|example\.com|decoder\.js|filename|err_msg/i);
  assert.deepEqual(m.diagnosticLog().filter(e => e.event === "error").map(e => e.fields.err_msg), [
    "Unable to decode <file>", "Unsupported format: <file>",
  ]);
});

// Production showed this shape on Firefox for iPhone, which injects scripts into every page:
// script errors with no thrown value (err_name other, err_code unknown) in visits that worked.
test("muted script errors from other origins are not reported and leave the cap for ours", async t => {
  const clock = { now: 0 };
  const { m, window, events } = await page(t, { consent: true, clock });
  const muted = { message: "Script error.", filename: "", lineno: 0, colno: 0, error: null };
  for (const shape of [muted, { ...muted, filename: "user-script:4" }, { ...muted, filename: "https://injected.example/a.js" }]) {
    for (let i = 0; i < 2; i++) {
      clock.now += 3000;
      window.dispatchEvent(Object.assign(new Event("error"), shape));
    }
  }
  assert.equal(events().filter(e => e.event === "issue" || e.event === "error").length, 0, "nothing from a muted error");
  // Ours still count: a thrown value, even a string, or no value from the page's own file.
  const ours = [
    { error: new RangeError("Maximum call stack size exceeded") },
    { error: "plain text", filename: "" },
    { error: null, filename: "https://tooldrawer.app/tools.js", message: "x" },
  ];
  for (const shape of ours) {
    clock.now += 3000;
    window.dispatchEvent(Object.assign(new Event("error"), shape));
  }
  const sent = events();
  assert.equal(sent.filter(e => e.event === "issue").length, 3, "the three-per-view cap went to our errors");
  assert.deepEqual(sent.filter(e => e.event === "error").map(e => e.err_name), ["RangeError", "other", "ErrorEvent"]);
  // No thrown value from our own file: a fixed code, not unknown (tests/telemetry-error-causes.test.mjs).
  assert.equal(sent.filter(e => e.event === "error").at(-1).err_code, "script_no_value");
  assert.equal(m.mutedScriptError({ error: null, filename: "https://a.example/x.js" }, "https://b.example"), true);
  assert.equal(m.mutedScriptError({ error: null, filename: "https://b.example/x.js" }, "https://b.example"), false);
  assert.equal(m.mutedScriptError({ error: new Error("x"), filename: "" }, "https://b.example"), false);
});

test("the diagnostics view formats entries as plain text", () => {
  assert.equal(formatEntry({ t: 1500, event: "error", action: "ui", fields: { err_code: "unknown" }, sent: false }),
    "    1.5s local error ui err_code=unknown");
});

test("modelTimer keeps a caller-timed stage, and asset and transfer reach load and error events", async t => {
  const clock = { now: 0 };
  const { m, events } = await page(t, { consent: true, clock });
  const timer = m.modelTimer("kokoro", { backend: "javascript" });
  clock.now = 10; timer.mark("fetch_start", { asset: "weights", transfer: "stream" });
  clock.now = 20; timer.mark("fetch_done", { ms: 1830.4, asset: "weights", transfer: "smuggled" });
  clock.now = 30; timer.mark("decode_done", { ms: 412 });
  clock.now = 40; timer.fail(new TypeError("Load failed"), "model_fetch", { asset: "lexicon", transfer: "gzip", bytes_mb: 3.2 });
  const sent = events();
  assert.ok(sent.every(validEvent), JSON.stringify(sent.filter(e => !validEvent(e))));
  const by = Object.fromEntries(sent.filter(e => e.event === "model_load").map(e => [e.action, e]));
  assert.equal(by.fetch_start.asset, "weights");
  assert.equal(by.fetch_start.transfer, "stream");
  assert.equal(by.fetch_done.ms, 1830, "the Worker's own time, not the page delta");
  assert.equal(by.fetch_done.fetch_ms, 1830);
  assert.equal(by.fetch_done.transfer, undefined, "an unknown transfer label is dropped");
  assert.equal(by.decode_done.ms, 412);
  assert.equal(by.failed.decode_ms, 412);
  assert.equal(by.failed.backend, "javascript");
  const error = sent.find(e => e.event === "error");
  assert.deepEqual([error.asset, error.transfer, error.bytes_mb, error.backend], ["lexicon", "gzip", 3, "javascript"]);
});

test("reportError keeps format and size; panelEvent keeps on; setBackend takes any case and any name", async t => {
  const { m, events } = await page(t, { consent: true });
  m.setBackend("WebGPU");
  m.reportError("export", new RangeError("Invalid array length"), { format: "audio", bytes_mb: 48.6, name: "Avery.wav" });
  m.setBackend("WebGL2");
  m.reportError("output", new Error("x"), { format: "spreadsheet" });
  m.panelEvent("ticket", { on: false });
  const sent = events();
  assert.ok(sent.every(validEvent), JSON.stringify(sent.filter(e => !validEvent(e))));
  const exp = sent.find(e => e.event === "error" && e.action === "export");
  assert.deepEqual([exp.format, exp.bytes_mb, exp.backend, exp.name], ["audio", 49, "webgpu", undefined]);
  const out = sent.find(e => e.action === "output");
  assert.equal(out.format, undefined, "an unknown format is dropped");
  assert.equal(out.backend, "other", "a backend with no label of its own is other");
  assert.equal(sent.find(e => e.event === "panel").on, false);
});

test("detailed events carry elapsed_ms, and eight of them still fit one 8 KiB batch", async t => {
  const clock = { now: 0 };
  const { m, events } = await page(t, { consent: true, clock });
  clock.now = 4321;
  const long = "Fetch failed while loading the local model in a worker after several tries ".repeat(3);
  for (let i = 0; i < 8; i++) {
    clock.now += 2001;
    m.reportError("model_fetch", Object.assign(new Error(long + i), { status: 503, code: "fetch_failed" }), { model_id: "kokoro", backend: "webgpu",
      attempt: 2, fallback: true, asset: "weights", transfer: "stream", format: "audio", bytes_mb: 92, ms: 1000 });
  }
  const sent = events();
  const errors = sent.filter(e => e.event === "error");
  assert.equal(errors.length, 8);
  assert.ok(sent.every(e => Number.isInteger(e.elapsed_ms) && validEvent(e)));
  assert.equal(errors[0].elapsed_ms, 4321 + 2001);
  assert.ok(errors.every(e => !("err_msg" in e) && e.status === 503));
  assert.ok(JSON.stringify(errors).length < 8192, "eight full detailed errors fit in 8 KiB");
});

test("basic card diagnostics keep asset, transfer and on", async t => {
  const { m, events } = await page(t, { embedded: true, ua: UA.iosWebview, origin: CLAUDE_ORIGIN });
  m.connected("Claude", {});
  m.acceptPanelTicket(TICKET);
  m.modelTimer("kokoro").mark("fetch_start", { asset: "voice", transfer: "native" });
  m.reportError("model_fetch", new TypeError("Load failed"), { model_id: "kokoro", asset: "voice", transfer: "native" });
  m.panelEvent("ticket", { on: true });
  const sent = events();
  assert.ok(sent.every(e => e.basic === true && validEvent(e)), JSON.stringify(sent.filter(e => !validEvent(e))));
  const load = sent.find(e => e.event === "model_load");
  assert.deepEqual([load.asset, load.transfer], ["voice", "native"]);
  const error = sent.find(e => e.event === "error");
  assert.deepEqual([error.asset, error.transfer, error.err_msg], ["voice", "native", undefined]);
  assert.equal(sent.find(e => e.event === "panel").on, true);
  assert.ok(m.diagnosticLog().length > 0);
});

test("review fixes: escaped quotes are scrubbed, host errors never send a message", async t => {
  const { scrubMessage, isScrubbedMessage } = await import("../src/telemetry/vocab.js");
  const leaky = "Unknown message type: " + JSON.stringify({ text: 'He said "call Avery Quill at home" twice' });
  const scrubbed = scrubMessage(leaky);
  assert.doesNotMatch(scrubbed, /Avery|Quill|call/);
  assert.ok(isScrubbedMessage(scrubbed));

  const { m, events } = await page(t, { consent: true });
  m.reportError("host", new Error("Download refused for Avery budget plan"));
  m.reportError("export", Object.assign(new Error("Encoder stopped"), { code: "encode_failed" }));
  m.reportError("input_read", new DOMException("Cannot open Avery budget.pdf", "NotReadableError"));
  m.reportError("worker", { name: "ErrorEvent", message: "Uncaught Error: Avery", code: "not_a_code" });
  m.reportError("model_session", { name: "ErrorEvent", message: "Uncaught Error: Avery notes", code: "worker_crashed" });
  const sent = events().filter(e => e.event === "error");
  const host = sent.find(e => e.action === "host"), exp = sent.find(e => e.action === "export");
  const read = sent.find(e => e.action === "input_read"), worker = sent.find(e => e.action === "worker");
  assert.ok(host && exp && read && worker);
  assert.equal(host.err_msg, undefined, "host-stage errors can echo host text, so no message is sent");
  assert.equal(exp.err_code, "encode_failed");
  assert.equal(exp.err_msg, undefined, "a message thrown with a fixed code stays local");
  assert.equal(read.err_msg, undefined, "a browser message is never sent");
  assert.equal(worker.err_msg, undefined, "an unknown code does not count as a fixed code");
  const crash = sent.find(e => e.action === "model_session");
  assert.ok(crash);
  assert.equal(crash.err_code, "worker_crashed");
  assert.equal(crash.err_msg, undefined, "a worker ErrorEvent message is never sent, even with a fixed code");
  assert.doesNotMatch(JSON.stringify(sent), /Avery/);
});

test("a run resumed after a long sleep stays within the telemetry duration limit", async t => {
  const clock = { now: 1000 };
  const { m, events } = await page(t, { consent: true, clock });
  m.opened("transcribe", "route");
  const finish = m.begin("transcribe", "file");
  clock.now += 90_000_000;
  finish("cancelled");
  const end = events().find(e => e.event === "run_finished");
  assert.equal(end?.ms, 86_400_000);
  assert.ok(validEvent(end));
});
