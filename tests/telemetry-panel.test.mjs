import test from "node:test";
import assert from "node:assert/strict";
import { watchPanel } from "../src/ui/panel-app.js";
import { validEvent } from "../src/worker/observability.js";
import { hostApp } from "../src/telemetry/host-app.js";
import { PANEL_ACTIONS, PANEL_MODES } from "../src/telemetry/vocab.js";
import { CONTROL_SET } from "../src/telemetry/controls/index.js";

const IOS_WEBVIEW = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
const CLAUDE_ORIGIN = "https://0123456789abcdef0123456789abcdef.claudemcpcontent.com";
const TICKET = "1765000000000.0f8b2c4e-1d2a-4b3c-8d4e-5f6a7b8c9d0e." + "A".repeat(43) + "=";

// Shaped like the ext-apps App: an onteardown accessor on the prototype, one
// on* handler per event that runs before added listeners, and an onerror field.
class FakeApp {
  constructor() {
    this.slots = new Map();
    this.onerror = undefined;
    this.hostName = "Claude";
    this.context = { theme: "light", displayMode: "inline" };
  }
  get onteardown() { return this._onteardown; }
  set onteardown(fn) { this._onteardown = fn; }
  slot(name) {
    if (!this.slots.has(name)) this.slots.set(name, { on: undefined, listeners: [] });
    return this.slots.get(name);
  }
  set ontoolresult(fn) { this.slot("toolresult").on = fn; }
  addEventListener(name, fn) { this.slot(name).listeners.push(fn); }
  dispatch(name, params) {
    const slot = this.slot(name);
    slot.on?.(params);
    for (const fn of slot.listeners) fn(params);
  }
  getHostVersion() { return { name: this.hostName }; }
  getHostContext() { return this.context; }
  connect() {
    this.started = true;
    return new Promise((resolve, reject) => { this.resolve = resolve; this.reject = reject; });
  }
  teardown() { return this.onteardown?.({}, {}); }
}

// A fake frame with a manual clock and timers.
function frame({ top = false, width = 400 } = {}) {
  const env = new EventTarget();
  const timers = new Map();
  let id = 0;
  Object.assign(env, {
    now: 0,
    innerWidth: width,
    performance: { now: () => env.now },
    setTimeout: (fn, ms) => { timers.set(++id, { fn, at: env.now + ms }); return id; },
    clearTimeout: t => timers.delete(t),
    navigator: { userAgent: IOS_WEBVIEW },
    location: { origin: CLAUDE_ORIGIN, protocol: "https:" },
    document: { querySelector: () => null },
    advance(ms) {
      env.now += ms;
      for (const [key, timer] of [...timers].sort((a, b) => a[1].at - b[1].at))
        if (timer.at <= env.now && timers.delete(key)) timer.fn();
    },
  });
  env.self = env;
  env.top = top ? env : {};
  return env;
}

// Records panel events and plays the consent switch metrics.js would.
function fakeMetrics() {
  const sent = [], logged = [], errors = [], listeners = new Set();
  let visit;
  return {
    sent, logged, errors,
    api: {
      panelEvent: (action, data) => { logged.push({ action, data }); if (visit) sent.push({ visit, action, data }); },
      reportError: (stage, err, data) => errors.push({ stage, err, data }),
      onDiagnostic: fn => { listeners.add(fn); return () => listeners.delete(fn); },
      diagnosticSummary: () => ({ reporting: visit ? "basic" : "off", visit }),
      hostApp,
      canCompile: () => false,
    },
    start(id) {
      visit = id;
      for (const fn of listeners) fn({ event: "page_viewed", action: "panel" });
    },
    stop() {
      visit = undefined;
      for (const fn of listeners) fn({ event: "page_viewed", action: "panel" });
    },
  };
}

const actions = list => list.map(e => e.action);

test("lifecycle before consent is kept in memory and replayed once per reporting view", async () => {
  const env = frame(), app = new FakeApp(), metrics = fakeMetrics();
  env.now = 180;
  const watch = watchPanel(app, metrics.api, env);
  assert.equal(watch.mode, "restricted");
  assert.deepEqual(actions(metrics.logged), ["mount", "mode"]);
  assert.equal(metrics.logged[0].data.ms, 180, "mount is timed from navigation start");

  const connecting = app.connect();
  env.advance(240);
  app.resolve();
  await connecting;
  await Promise.resolve();
  const ok = metrics.logged.find(e => e.action === "handshake_ok");
  assert.equal(ok.data.handshake_ms, 240);
  assert.equal(ok.data.host_app, "claude_ios");
  assert.equal(ok.data.mode, "restricted");
  assert.deepEqual(metrics.sent, [], "nothing leaves before reporting starts");
  const early = ["mount", "mode", "handshake_start", "handshake_ok", "ticket"];
  assert.deepEqual(actions(metrics.logged), early);
  assert.equal(metrics.logged[4].data.on, false, "no ticket had arrived when the handshake finished");

  metrics.start("aaaaaaaa");
  assert.deepEqual(actions(metrics.sent), early);
  assert.equal(metrics.sent[3].data.handshake_ms, 240, "replay keeps the original timings");
  assert.equal(metrics.sent[3].data.host_app, undefined, "replay lets metrics fill in the current host label");

  // A second page_viewed in the same view does not replay again.
  metrics.start("aaaaaaaa");
  assert.equal(metrics.sent.length, 5);

  // Off then on again mints a new view, which gets its own copy.
  metrics.stop();
  metrics.start("bbbbbbbb");
  assert.deepEqual(actions(metrics.sent.filter(e => e.visit === "bbbbbbbb")), early);
});

test("mode follows the restricted rule: top level is standalone, a frame that compiles is full", () => {
  {
    const metrics = fakeMetrics();
    assert.equal(watchPanel(new FakeApp(), metrics.api, frame({ top: true })).mode, "standalone");
  }
  {
    const metrics = fakeMetrics();
    metrics.api.canCompile = () => true;
    assert.equal(watchPanel(new FakeApp(), metrics.api, frame()).mode, "full");
  }
  for (const mode of ["standalone", "full", "restricted"]) assert.ok(PANEL_MODES.includes(mode));
});

test("a failed handshake reports the original error; a timeout is reported once", async () => {
  {
    const env = frame(), app = new FakeApp(), metrics = fakeMetrics();
    watchPanel(app, metrics.api, env);
    const connecting = app.connect();
    env.advance(50);
    const err = Object.assign(new Error("Connection closed"), { name: "SdkError", code: "CONNECTION_CLOSED" });
    app.reject(err);
    await assert.rejects(connecting, err, "the caller still sees the original rejection");
    await Promise.resolve();
    assert.ok(actions(metrics.logged).includes("handshake_failed"));
    assert.equal(metrics.errors.length, 1);
    assert.equal(metrics.errors[0].stage, "host");
    assert.equal(metrics.errors[0].err, err);
  }
  {
    const env = frame(), app = new FakeApp(), metrics = fakeMetrics();
    watchPanel(app, metrics.api, env);
    const connecting = app.connect();
    env.advance(10000);
    const soft = metrics.logged.filter(e => e.action === "handshake_timeout");
    assert.equal(soft.length, 1, "a slow handshake is flagged before the SDK gives up");
    assert.equal(soft[0].data.handshake_ms, 10000);
    env.advance(50000);
    app.reject(Object.assign(new Error("Request timed out"), { name: "SdkError", code: "REQUEST_TIMEOUT" }));
    await connecting.catch(() => {});
    await Promise.resolve();
    assert.equal(metrics.logged.filter(e => e.action === "handshake_timeout").length, 1);
    assert.equal(metrics.errors.length, 1, "the SDK error itself is still reported");
  }
  {
    // A late success after the soft timeout still records the real duration.
    const env = frame(), app = new FakeApp(), metrics = fakeMetrics();
    watchPanel(app, metrics.api, env);
    const connecting = app.connect();
    env.advance(12000);
    app.resolve();
    await connecting;
    await Promise.resolve();
    assert.equal(metrics.logged.find(e => e.action === "handshake_ok").data.handshake_ms, 12000);
  }
});

test("SDK errors reach reportError and keep an existing onerror handler", () => {
  const app = new FakeApp(), metrics = fakeMetrics(), seen = [];
  app.onerror = err => seen.push(err);
  watchPanel(app, metrics.api, frame());
  const err = Object.assign(new Error("Invalid params"), { name: "ProtocolError", code: -32602 });
  app.onerror(err);
  assert.deepEqual(seen, [err]);
  assert.equal(metrics.errors[0].stage, "host");
  assert.equal(metrics.errors[0].err, err);
});

test("ticket arrival is recorded once from a tool result, legacy globals or the resource", async () => {
  {
    const env = frame(), app = new FakeApp(), metrics = fakeMetrics();
    watchPanel(app, metrics.api, env);
    app.dispatch("toolresult", { isError: true, _meta: { "tooldrawer/report": TICKET } });
    assert.ok(!actions(metrics.logged).includes("ticket"), "an error result does not count");
    app.dispatch("toolresult", { _meta: { "tooldrawer/report": TICKET } });
    app.dispatch("toolresult", { _meta: { "tooldrawer/report": TICKET } });
    assert.deepEqual(metrics.logged.filter(e => e.action === "ticket").map(e => e.data.on), [true]);
    // A handshake after the ticket arrived does not call it missing.
    const connecting = app.connect();
    app.resolve();
    await connecting;
    await Promise.resolve();
    assert.deepEqual(metrics.logged.filter(e => e.action === "ticket").map(e => e.data.on), [true]);
    assert.equal(JSON.stringify(metrics.logged).includes(TICKET), false, "the ticket itself is never a field");
  }
  {
    const env = frame(), app = new FakeApp(), metrics = fakeMetrics();
    watchPanel(app, metrics.api, env);
    const event = new Event("openai:set_globals");
    event.detail = { globals: { toolResponseMetadata: { "tooldrawer/report": TICKET } } };
    env.dispatchEvent(event);
    assert.ok(actions(metrics.logged).includes("ticket"));
  }
  {
    const env = frame(), app = new FakeApp(), metrics = fakeMetrics();
    env.document = { querySelector: sel => sel.includes("td-panel-ticket") ? { content: TICKET } : null };
    watchPanel(app, metrics.api, env);
    const connecting = app.connect();
    app.resolve();
    await connecting;
    await Promise.resolve();
    assert.deepEqual(actions(metrics.logged).slice(-2), ["handshake_ok", "ticket"]);
    assert.equal(metrics.logged.at(-1).data.on, true);
  }
  {
    // Missing at the handshake, then arriving with the first tool result: each once.
    const env = frame(), app = new FakeApp(), metrics = fakeMetrics();
    watchPanel(app, metrics.api, env);
    const connecting = app.connect();
    app.resolve();
    await connecting;
    await Promise.resolve();
    app.dispatch("toolresult", { _meta: { "tooldrawer/report": TICKET } });
    app.dispatch("toolresult", { _meta: { "tooldrawer/report": TICKET } });
    assert.deepEqual(metrics.logged.filter(e => e.action === "ticket").map(e => e.data.on), [false, true]);
  }
});

test("a handshake error goes to the host reporter when one is given, once", async () => {
  const env = frame(), app = new FakeApp(), metrics = fakeMetrics(), host = [];
  watchPanel(app, { ...metrics.api, reportHostError: (err, data) => host.push({ err, data }) }, env);
  const connecting = app.connect();
  env.advance(30);
  const err = Object.assign(new Error("Method not found"), { code: -32601 });
  app.reject(err);
  await connecting.catch(() => {});
  await Promise.resolve();
  assert.equal(host.length, 1);
  assert.equal(host[0].err, err);
  assert.equal(host[0].data.ms, 30);
  assert.equal(metrics.errors.length, 0, "not also reported as a plain error");
});

test("resize and theme changes are coalesced to one event per 5 seconds", async () => {
  const env = frame(), app = new FakeApp(), metrics = fakeMetrics();
  watchPanel(app, metrics.api, env);
  const connecting = app.connect();
  app.resolve();
  await connecting;
  await Promise.resolve();
  const count = action => metrics.logged.filter(e => e.action === action).length;

  // Height-only changes follow our own content and are ignored.
  env.dispatchEvent(new Event("resize"));
  assert.equal(count("resize"), 0);
  for (let i = 0; i < 30; i++) {
    env.innerWidth = 400 + i + 1;
    env.dispatchEvent(new Event("resize"));
    env.advance(100);
  }
  // A leading event and one trailing event at the end of the quiet period.
  assert.equal(count("resize"), 1);
  env.advance(5000);
  assert.equal(count("resize"), 2);
  app.dispatch("hostcontextchanged", { displayMode: "fullscreen" });
  env.advance(5000);
  assert.equal(count("resize"), 3);
  // A drag that keeps going for a minute is still capped.
  for (let i = 0; i < 600; i++) {
    env.innerWidth = 1000 + i;
    env.dispatchEvent(new Event("resize"));
    env.advance(100);
  }
  assert.ok(count("resize") <= 12);

  app.dispatch("hostcontextchanged", { theme: "light" });
  assert.equal(count("theme"), 0, "the initial theme is not a change");
  app.dispatch("hostcontextchanged", { theme: "dark" });
  app.dispatch("hostcontextchanged", { theme: "light" });
  app.dispatch("hostcontextchanged", { theme: "dark" });
  assert.equal(count("theme"), 1);
  env.advance(5000);
  assert.equal(count("theme"), 2);
});

test("teardown is reported once from the host request or the page going away, and the host handler still runs", () => {
  const env = frame(), app = new FakeApp(), metrics = fakeMetrics();
  watchPanel(app, metrics.api, env);
  let closed = 0;
  const handler = () => { closed++; return { saved: true }; };
  app.onteardown = handler;
  assert.equal(typeof app._onteardown, "function", "the SDK accessor still stores a handler");
  env.now = 61000;
  assert.deepEqual(app.teardown(), { saved: true });
  assert.equal(closed, 1);
  env.dispatchEvent(new Event("pagehide"));
  const ends = metrics.logged.filter(e => e.action === "teardown");
  assert.equal(ends.length, 1);
  assert.equal(ends[0].data.ms, 61000);
  app.onteardown = undefined;
  assert.equal(app.onteardown, undefined);
});

test("telemetry failures never reach the product", async () => {
  const env = frame(), app = new FakeApp();
  const boom = () => { throw new Error("broken telemetry"); };
  const api = { panelEvent: boom, reportError: boom, onDiagnostic: boom, diagnosticSummary: boom, hostApp: boom, canCompile: boom };
  watchPanel(app, api, env);
  const connecting = app.connect();
  app.resolve("done");
  assert.equal(await connecting, "done");
  app.onteardown = () => ({});
  assert.deepEqual(app.teardown(), {});
  env.dispatchEvent(new Event("pagehide"));
});

test("every action used is a PANEL_ACTION and the panel control is registered", () => {
  for (const action of ["mount", "mode", "handshake_start", "handshake_ok", "handshake_failed", "handshake_timeout", "ticket", "resize", "theme", "teardown"])
    assert.ok(PANEL_ACTIONS.includes(action), action);
  assert.ok(CONTROL_SET.has("panel.tab_audio"));
});

// End to end with the real metrics module: a Claude iPhone panel that mounts and
// shakes hands before its ticket arrives sends the whole story in basic mode.
test("with real metrics, early lifecycle is sent once basic card diagnostics start", async t => {
  const posts = [];
  const window = new EventTarget();
  const element = () => ({ children: [], style: {}, append() {}, prepend() {}, before() {}, addEventListener() {}, setAttribute() {} });
  const page = Object.assign(new EventTarget(), {
    innerWidth: 390,
    location: { search: "", origin: CLAUDE_ORIGIN, protocol: "https:" },
    navigator: { userAgent: IOS_WEBVIEW, hardwareConcurrency: 6, maxTouchPoints: 5, onLine: true },
    document: { createElement: element, getElementById: () => null, querySelectorAll: () => [], querySelector: () => null, body: element() },
  });
  const globals = {
    self: { crossOriginIsolated: false },
    window,
    innerWidth: 390,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    location: page.location,
    navigator: page.navigator,
    document: page.document,
    fetch: async (url, init) => {
      const body = JSON.parse(init.body);
      posts.push(...(Array.isArray(body) ? body : body.events));
      return new Response(null, { status: 202 });
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => (old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]));
  }
  const m = await import(`../src/ui/metrics.js?panel=${Date.now()}`);
  const app = new FakeApp();
  page.self = page;
  page.top = {};
  page.performance = globalThis.performance;
  page.setTimeout = setTimeout;
  page.clearTimeout = clearTimeout;
  watchPanel(app, { panelEvent: m.panelEvent, reportError: m.reportError, onDiagnostic: m.onDiagnostic,
    diagnosticSummary: m.diagnosticSummary, hostApp, canCompile: () => false }, page);
  m.startMetrics("panel", true);
  // What host-input.js does: its handler runs first, then the watcher's listener.
  app.ontoolresult = result => m.acceptPanelTicket(result?._meta?.["tooldrawer/report"]);
  const connecting = app.connect();
  app.resolve();
  await connecting;
  await Promise.resolve();
  m.connected("Claude", {});
  assert.equal(m.diagnosticSummary().reporting, "off", "no ticket yet, nothing starts");
  app.dispatch("toolresult", { structuredContent: { tab: "voice" }, _meta: { "tooldrawer/report": TICKET } });
  assert.equal(m.diagnosticSummary().reporting, "basic");
  app.onteardown = () => ({});
  app.teardown();
  window.dispatchEvent(new Event("pagehide"));

  const panel = posts.filter(e => e.event === "panel");
  // ticket twice: missing at the handshake, then arrived with the tool result.
  assert.deepEqual(actions(panel), ["mount", "mode", "handshake_start", "handshake_ok", "ticket", "ticket", "teardown"]);
  assert.deepEqual(panel.filter(e => e.action === "ticket").map(e => e.on), [false, true]);
  assert.ok(panel.every(validEvent), JSON.stringify(panel.filter(e => !validEvent(e))));
  assert.ok(panel.every(e => e.basic === true && e.mode === "restricted" && e.host_app === "claude_ios"));
  assert.equal(typeof panel[3].handshake_ms, "number");
  assert.equal(JSON.stringify(posts).includes(TICKET.slice(14, 50)), false);
});
