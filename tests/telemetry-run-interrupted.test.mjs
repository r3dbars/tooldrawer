// A run that took its tab down must look different from one the person left.
// These tests drive src/ui/run-marker.js with a fake tab storage and clock, and
// the real src/ui/metrics.js in a fake page with fake lifecycle events. No
// request leaves the process: fetch is a recorder, and events go through the
// real collector validation.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { RUN_MARKER_KEY, elapsedBand, navType, runMarkers } from "../src/ui/run-marker.js";
import { readFileSync } from "node:fs";
import { REPORTABLE_TOOLS } from "../src/telemetry/run-schema.js";
import { newQaRun } from "../src/telemetry/qa-run.js";
import { imageGenerator } from "../src/tools/image-generator-meta.js";
import { eventSchema, ids, live, stripUnsafeFields, validEvent } from "../src/worker/event-schema.js";
import { BASIC_EVENTS, BASIC_FIELD_SET, BASIC_OFF_KEY } from "../src/telemetry/basic.js";
import { ACTIVE_RUN_STAGES, ERROR_CODES, ELAPSED_BANDS, NAV_TYPES, RUN_MARK_STAGES } from "../src/telemetry/vocab.js";
import { issueTicket } from "../src/worker/panel-ticket.js";

const KEY = randomUUID();

const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1";

const storage = () => {
  const data = new Map();
  return { data, getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)), removeItem: k => data.delete(k) };
};

// ---- The tab note on its own ----

function notes(start = 1_000_000) {
  const session = storage();
  let t = start;
  const m = runMarkers({ storage: () => session, now: () => t });
  return { m, session, tick: ms => { t += ms; }, saved: () => JSON.parse(session.getItem(RUN_MARKER_KEY) ?? "null") };
}

test("a started run leaves a note of fixed labels that run_finished removes", () => {
  const { m, saved, session } = notes();
  const visit = randomUUID(), run = randomUUID();
  m.start({ tool: "transcribe", run, visit, backend: "webgpu" });
  assert.deepEqual(saved(), [{ tool: "transcribe", run, visit, stage: "work", at: 1_000_000, backend: "webgpu" }]);
  m.note("transcribe", run, { stage: "load", model_id: "moonshine" });
  m.note("transcribe", run, { stage: "infer", heap_pct: 45 });
  assert.equal(saved()[0].stage, "infer");
  assert.equal(saved()[0].model_id, "moonshine");
  assert.equal(saved()[0].heap_pct, 45);
  m.finish("transcribe", run);
  assert.equal(session.getItem(RUN_MARKER_KEY), null);
});

test("an unfinished, unclosed run comes back once on the next load in the same visit", () => {
  const { m, tick, session } = notes();
  const visit = randomUUID(), run = randomUUID();
  m.start({ tool: "transcribe", run, visit });
  m.note("transcribe", run, { stage: "load", model_id: "moonshine", backend: "wasm" });
  m.note("transcribe", run, { hidden: true, heap_pct: 80 });
  tick(42_000);
  assert.deepEqual(m.recover(visit), [{ tool: "transcribe", run, stage: "load", elapsed_band: "under_1m", hidden: true,
    model_id: "moonshine", backend: "wasm", heap_pct: 80 }]);
  assert.equal(session.getItem(RUN_MARKER_KEY), null, "recover removes every note");
  assert.deepEqual(m.recover(visit), [], "reported once");
});

test("a closed run, another visit and a finished run report nothing", () => {
  const { m } = notes();
  const visit = randomUUID(), a = randomUUID(), b = randomUUID(), c = randomUUID();
  m.start({ tool: "transcribe", run: a, visit });
  m.note("transcribe", a, { closed: true });
  m.start({ tool: "voice", run: b, visit: randomUUID() });
  m.start({ tool: "cutout", run: c, visit });
  m.finish("cutout", c);
  assert.deepEqual(m.recover(visit), []);
});

test("a page restored from the back-forward cache reopens its run", () => {
  const { m } = notes();
  const visit = randomUUID(), run = randomUUID();
  m.start({ tool: "transcribe", run, visit });
  m.note("transcribe", run, { closed: true });
  m.note("transcribe", run, { closed: false });
  assert.equal(m.recover(visit).length, 1);
});

test("a new run of the same tool replaces its note and the list stays small", () => {
  const { m, saved } = notes();
  const visit = randomUUID();
  const first = randomUUID(), second = randomUUID();
  m.start({ tool: "transcribe", run: first, visit });
  m.start({ tool: "transcribe", run: second, visit });
  assert.deepEqual(saved().map(n => n.run), [second]);
  for (const tool of ["voice", "cutout", "upscale", "edit-video", "add-captions", "remove-music"]) m.start({ tool, run: randomUUID(), visit });
  assert.equal(saved().length, 4);
});

test("tampered or stale notes are dropped, and nothing but fixed labels comes back", () => {
  const { m, session, tick } = notes();
  const visit = randomUUID(), run = randomUUID();
  const good = { tool: "transcribe", run, visit, stage: "load", at: 1_000_000 };
  session.setItem(RUN_MARKER_KEY, JSON.stringify([
    { ...good, model_id: "https://example.com/x", backend: "cuda", heap_pct: 900, extra: "private-cedar-7319" },
    { ...good, tool: "private-cedar-7319" },
    { ...good, tool: "Private Cedar notes.m4a" },
    { ...good, run: "private-cedar-7319" },
    { ...good, stage: "uploading my-file.wav" },
    { ...good, at: 5_000_000 },
  ]));
  tick(1000);
  const found = m.recover(visit);
  assert.equal(found.length, 1);
  assert.deepEqual(found[0], { tool: "transcribe", run, stage: "load", elapsed_band: "under_10s", hidden: false });
  session.setItem(RUN_MARKER_KEY, "{not json");
  assert.deepEqual(m.recover(visit), []);
  session.setItem(RUN_MARKER_KEY, JSON.stringify([{ ...good, at: 1_000_000 - 2 * 86400000 }]));
  assert.deepEqual(m.recover(visit), [], "older than a day");
});

test("no storage, throwing storage or a full quota degrade silently", () => {
  const visit = randomUUID(), run = randomUUID();
  const throwing = { getItem() { throw new Error("SecurityError"); }, setItem() { throw new Error("QuotaExceededError"); },
    removeItem() { throw new Error("SecurityError"); } };
  for (const s of [() => null, () => { throw new Error("SecurityError"); }, () => throwing]) {
    const m = runMarkers({ storage: s });
    assert.doesNotThrow(() => {
      m.start({ tool: "transcribe", run, visit });
      m.note("transcribe", run, { stage: "load", hidden: true });
      m.finish("transcribe", run);
      m.clear();
    });
    assert.deepEqual(m.recover(visit), []);
  }
});

test("elapsed bands and navigation types are fixed labels", () => {
  assert.deepEqual([0, 9999, 10000, 59999, 299999, 1799999, 1800000].map(elapsedBand),
    ["under_10s", "under_10s", "under_1m", "under_1m", "under_5m", "under_30m", "over_30m"]);
  assert.equal(elapsedBand(-1), undefined);
  for (const b of [5, 20000, 100000, 600000, 4000000]) assert.ok(ELAPSED_BANDS.includes(elapsedBand(b)));
  const perf = type => ({ getEntriesByType: () => [{ type }] });
  assert.equal(navType(perf("reload")), "reload");
  assert.equal(navType(perf("navigate")), "navigate");
  assert.equal(navType(perf("back_forward")), "back_forward");
  assert.equal(navType(perf("prerender")), "other");
  assert.equal(navType({ getEntriesByType() { throw new Error("no"); } }), "other");
  assert.equal(navType(undefined), "other");
});

// ---- The collector contract ----

test("the collector accepts the run marks as basic events and nothing looser", () => {
  for (const ev of ["run_hidden", "run_closed", "run_interrupted"]) assert.ok(BASIC_EVENTS.includes(ev), ev);
  assert.ok(BASIC_FIELD_SET.has("elapsed_band"));
  assert.deepEqual(eventSchema.actions.run_hidden, ACTIVE_RUN_STAGES);
  assert.deepEqual(eventSchema.actions.run_closed, ACTIVE_RUN_STAGES);
  assert.deepEqual(eventSchema.actions.run_interrupted, NAV_TYPES);
  assert.deepEqual(eventSchema.options.stage, RUN_MARK_STAGES);
  const base = { tool: "transcribe", surface: "web", edition: "full", visit: randomUUID(), id: randomUUID(), basic: true };
  const ok = { ...base, event: "run_interrupted", action: "reload", run: randomUUID(), stage: "load", elapsed_band: "under_1m",
    hidden: true, model_id: "moonshine", backend: "webgpu", heap_pct: 80 };
  assert.equal(validEvent(ok), true);
  assert.equal(validEvent({ ...base, event: "run_closed", action: "infer", run: randomUUID(), ms: 1234, hidden: false }), true);
  for (const change of [{ run: undefined }, { action: "crashed" }, { stage: "private-cedar-7319" }, { elapsed_band: "42s" },
    { tool: "constructor" }])
    assert.equal(validEvent(JSON.parse(JSON.stringify({ ...ok, ...change }))), false, JSON.stringify(change));
  const stripped = stripUnsafeFields({ ...ok, workflow: randomUUID() });
  assert.equal("workflow" in stripped, false);
});

// ---- The real metrics.js in a fake page ----

let instance = 0;
async function page(t, { session = storage(), local = storage(), nav = "navigate", embedded = false, search = "", gpc } = {}) {
  const posts = [];
  const window = new EventTarget();
  const doc = new EventTarget();
  doc.visibilityState = "visible";
  Object.assign(doc, { createElement: () => ({ append() {}, prepend() {}, addEventListener() {}, setAttribute() {}, style: {} }),
    getElementById: () => null, querySelectorAll: () => [], body: { append() {}, prepend() {} } });
  const real = globalThis.performance;
  const perf = { now: () => real.now(), timeOrigin: real.timeOrigin, memory: { usedJSHeapSize: 812, jsHeapSizeLimit: 1000 },
    getEntriesByType: type => type === "navigation" ? [{ type: nav, responseStart: 0 }] : [] };
  const globals = {
    self: { crossOriginIsolated: false, Worker() {} },
    window, document: doc, performance: perf, innerWidth: 390,
    localStorage: local, sessionStorage: session,
    location: { search, origin: embedded ? "https://0123456789abcdef0123456789abcdef.claudemcpcontent.com" : "https://tooldrawer.app", protocol: "https:" },
    navigator: { userAgent: UA, hardwareConcurrency: 6, deviceMemory: 4, maxTouchPoints: 5, onLine: true,
      ...(gpc !== undefined && { globalPrivacyControl: gpc }) },
    fetch: async (url, init) => {
      const body = JSON.parse(init.body);
      posts.push({ url, init, events: Array.isArray(body) ? body : body.events });
      return new Response(null, { status: 202 });
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => (old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]));
  }
  const m = await import(`../src/ui/metrics.js?interrupted=${++instance}`);
  m.startMetrics("app", embedded);
  const hide = () => { doc.visibilityState = "hidden"; doc.dispatchEvent(new Event("visibilitychange")); };
  const show = () => { doc.visibilityState = "visible"; doc.dispatchEvent(new Event("visibilitychange")); };
  const pagehide = () => window.dispatchEvent(new Event("pagehide"));
  const sent = () => posts.flatMap(p => p.events);
  const named = ev => sent().filter(e => e.event === ev);
  return { m, posts, session, local, hide, show, pagehide, sent, named, nav: () => nav };
}

// Every event the fake page sent must pass the real collector unchanged.
function collectorAccepts(events) {
  for (const e of events) {
    const copy = stripUnsafeFields(JSON.parse(JSON.stringify(e)));
    assert.deepEqual(copy, JSON.parse(JSON.stringify(e)), "nothing stripped: " + e.event);
    assert.equal(validEvent(copy), true, JSON.stringify(e));
  }
}

test("website: a run cut off without pagehide is reported as run_interrupted on reload", async t => {
  const session = storage();
  let run;
  {
    const p = await page(t, { session });
    p.m.opened("transcribe", "route");
    p.m.begin("transcribe", "sample");
    run = p.named("run_started")[0].run;
    const timer = p.m.modelTimer("moonshine", { backend: "webgpu" });
    timer.mark("start");
    timer.mark("fetch_start");
    p.hide();
    const hidden = p.named("run_hidden");
    assert.equal(hidden.length, 1);
    assert.equal(hidden[0].action, "load");
    assert.equal(hidden[0].run, run);
    assert.equal(hidden[0].model_id, "moonshine");
    assert.equal(hidden[0].heap_pct, 80);
    assert.equal(hidden[0].basic, true);
    assert.ok(p.posts.at(-1).init.keepalive, "the hidden mark leaves with keepalive right away");
    p.show();
    p.hide();
    assert.equal(p.named("run_hidden").length, 1, "once per run");
    collectorAccepts(p.sent());
    // The browser kills the tab: no pagehide, no run_finished.
  }
  const p = await page(t, { session, nav: "reload" });
  p.pagehide();
  const found = p.named("run_interrupted");
  assert.equal(found.length, 1);
  const e = found[0];
  assert.equal(e.action, "reload");
  assert.equal(e.tool, "transcribe");
  assert.equal(e.run, run);
  assert.equal(e.stage, "load");
  assert.equal(e.hidden, true);
  assert.equal(e.model_id, "moonshine");
  assert.equal(e.backend, "webgpu");
  assert.equal(e.heap_pct, 80);
  assert.ok(ELAPSED_BANDS.includes(e.elapsed_band));
  assert.equal(e.basic, true);
  assert.equal(e.visit, p.named("page_viewed")[0].visit, "same visit");
  collectorAccepts(p.sent());
  assert.equal(session.getItem(RUN_MARKER_KEY), null);
});

test("website: a warm second run interrupted without a cold load preserves the tool's backend", async t => {
  const session = storage();
  let warmRun;
  {
    const p = await page(t, { session });
    p.m.opened("transcribe", "route");
    // First (cold) run sets the per-tool backend and finishes cleanly.
    const finishFirst = p.m.begin("transcribe", "sample");
    p.m.setBackend("webgpu", "apple", "transcribe");
    finishFirst("ready");
    assert.equal(session.getItem(RUN_MARKER_KEY), null);
    // Second (warm) run has no modelTimer / noteLoad and dies without pagehide.
    p.m.begin("transcribe", "file");
    warmRun = p.named("run_started").at(-1).run;
    assert.equal(JSON.parse(session.getItem(RUN_MARKER_KEY))[0].backend, "webgpu");
  }
  const p = await page(t, { session, nav: "reload" });
  p.pagehide();
  const found = p.named("run_interrupted");
  assert.equal(found.length, 1);
  assert.equal(found[0].run, warmRun);
  assert.equal(found[0].backend, "webgpu");
  collectorAccepts(p.sent());
});

test("website: closing or leaving mid-run sends run_closed and no later run_interrupted", async t => {
  const session = storage();
  {
    const p = await page(t, { session });
    p.m.opened("transcribe", "route");
    p.m.begin("transcribe", "file");
    p.m.inputGiven("transcribe", "file");
    p.m.firstValue("transcribe", "first_words");
    p.pagehide();
    const closed = p.named("run_closed");
    assert.equal(closed.length, 1);
    assert.equal(closed[0].action, "output");
    assert.equal(closed[0].hidden, false);
    assert.ok(p.posts.some(post => post.init.keepalive && post.events.some(e => e.event === "run_closed")));
    collectorAccepts(p.sent());
  }
  const p = await page(t, { session, nav: "reload" });
  p.pagehide();
  assert.deepEqual(p.named("run_interrupted"), []);
});

test("website: duplicate pagehide sends one exit per view across navigation", async t => {
  const session = storage();
  for (const tool of ["transcribe", "voice"]) {
    const p = await page(t, { session });
    p.m.opened(tool, "route");
    p.hide();
    p.pagehide();
    assert.deepEqual(p.named("lifecycle").map(e => e.action), ["hidden", "exit"]);
    const count = p.posts.length;
    p.pagehide();
    assert.equal(p.posts.length, count, "no extra batch on a second pagehide");
  }
});

test("website: a finished run leaves no note and no marks", async t => {
  const session = storage();
  {
    const p = await page(t, { session });
    p.m.opened("transcribe", "route");
    const done = p.m.begin("transcribe", "sample");
    done("ready");
    assert.equal(session.getItem(RUN_MARKER_KEY), null);
    p.hide();
    p.pagehide();
    assert.deepEqual([...p.named("run_hidden"), ...p.named("run_closed")], []);
  }
  const p = await page(t, { session, nav: "reload" });
  p.pagehide();
  assert.deepEqual(p.named("run_interrupted"), []);
});

test("website: model loads only move a run's stage forward", async t => {
  const session = storage();
  const p = await page(t, { session });
  p.m.opened("transcribe", "route");
  p.m.begin("transcribe", "sample");
  const stage = () => JSON.parse(session.getItem(RUN_MARKER_KEY))[0].stage;
  assert.equal(stage(), "work");
  const timer = p.m.modelTimer("moonshine");
  timer.mark("start");
  assert.equal(stage(), "load");
  timer.done();
  assert.equal(stage(), "infer");
  p.m.modelTimer("silero_vad").mark("start");
  assert.equal(stage(), "infer", "a second load does not move it back");
  p.pagehide();
});

test("website: an active run closes once after repeated back-forward cache restores", async t => {
  const p = await page(t);
  p.m.opened("transcribe", "route");
  p.m.inputGiven("transcribe", "file");
  p.m.begin("transcribe", "file");
  const { run } = p.named("run_started")[0];
  for (let i = 0; i < 2; i++) {
    p.hide();
    for (const type of ["pagehide", "pageshow"])
      globalThis.window.dispatchEvent(Object.assign(new Event(type), { persisted: true }));
    p.show();
  }
  p.m.firstValue("transcribe", "first_words");
  p.hide();
  assert.deepEqual(p.named("run_closed"), []);
  p.pagehide();
  assert.deepEqual(p.named("run_closed").map(e => [e.run, e.action]), [[run, "output"]]);
  collectorAccepts(p.sent());
});

test("website: a back-forward cache restore keeps the run unclosed", async t => {
  const session = storage();
  {
    const p = await page(t, { session });
    p.m.opened("transcribe", "route");
    p.m.begin("transcribe", "sample");
    p.pagehide();
    const restored = new Event("pageshow");
    restored.persisted = true;
    globalThis.window.dispatchEvent(restored);
  }
  const p = await page(t, { session, nav: "reload" });
  p.pagehide();
  assert.equal(p.named("run_interrupted").length, 1);
});

test("website: a note from another visit or with reporting off is dropped, never sent", async t => {
  const session = storage();
  {
    const p = await page(t, { session });
    p.m.opened("transcribe", "route");
    p.m.begin("transcribe", "sample");
  }
  // The visit ID expired: the next load gets a new one.
  const prior = JSON.parse(session.getItem("td-metrics-v1"));
  session.setItem("td-metrics-v1", JSON.stringify({ ...prior, time: Date.now() - 3_600_000 }));
  {
    const p = await page(t, { session, nav: "reload" });
    p.pagehide();
    assert.deepEqual(p.named("run_interrupted"), []);
    assert.equal(session.getItem(RUN_MARKER_KEY), null);
    p.m.begin("transcribe", "sample");
  }
  // GPC on the next load: basic is off, nothing is sent and the note is gone.
  const p = await page(t, { session, nav: "reload", gpc: true });
  p.pagehide();
  assert.deepEqual(p.sent(), []);
  assert.equal(session.getItem(RUN_MARKER_KEY), null);
});

test("website: turning basic off mid-run removes the note", async t => {
  const session = storage(), local = storage();
  const p = await page(t, { session, local });
  p.m.opened("transcribe", "route");
  p.m.begin("transcribe", "sample");
  assert.ok(session.getItem(RUN_MARKER_KEY));
  local.setItem(BASIC_OFF_KEY, "off");
  globalThis.window.dispatchEvent(Object.assign(new Event("storage"), { key: BASIC_OFF_KEY }));
  assert.equal(session.getItem(RUN_MARKER_KEY), null);
});

test("chat card: runs never touch web storage, and missing storage is silent", async t => {
  const session = storage();
  const touched = [];
  const watched = { getItem: k => { touched.push(k); return session.getItem(k); },
    setItem: (k, v) => { touched.push(k); session.setItem(k, v); }, removeItem: k => { touched.push(k); session.removeItem(k); } };
  const p = await page(t, { session: watched, embedded: true });
  p.m.opened("transcribe", "host");
  p.m.connected("Claude", { downloadFile: {} });
  p.m.acceptPanelTicket(await issueTicket(KEY, Date.now(), "claude"));
  p.m.begin("transcribe", "file");
  assert.equal(p.named("run_started").length, 1, "card diagnostics are on");
  p.hide();
  p.pagehide();
  assert.equal(p.named("run_hidden").length, 1);
  assert.equal(p.named("run_closed").length, 1);
  assert.equal(p.named("run_closed")[0].surface, "panel");
  assert.deepEqual(touched, [], "a card writes nothing to web storage");

  // A website page whose sessionStorage getter throws, as in some partitioned frames.
  const old = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  const q = await page(t);
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, get() { throw new Error("SecurityError"); } });
  t.after(() => old && Object.defineProperty(globalThis, "sessionStorage", old));
  assert.doesNotThrow(() => {
    q.m.begin("transcribe", "sample");
    q.hide();
    q.pagehide();
  });
  assert.equal(q.named("run_hidden").length, 1, "marks still send without storage");
});

test("the browser allowlist matches the live catalog plus home", () => {
  assert.equal(live.length, 11);
  assert.deepEqual([...REPORTABLE_TOOLS].sort(), [...ids].sort());
});

for (const beta of [false, true]) for (const embedded of [false, true]) for (const detailed of [false, true]) {
  const mode = detailed ? "detailed" : "basic";
  test(`${mode} ${embedded ? "card" : "website"} sends only tools allowed on this surface${beta ? " with the image beta" : ""}`, async t => {
    if (beta) {
      globalThis.__FLUX_BETA__ = true;
      t.after(() => { delete globalThis.__FLUX_BETA__; });
    }
    const run = newQaRun(), local = storage();
    if (!embedded && detailed) local.setItem("td-metrics-v1", "on");
    const p = await page(t, { embedded, local, search: "?td_probe=audit&td_qa_run=" + run });
    if (embedded) {
      p.m.acceptPanelTicket(await issueTicket(KEY, Date.now(), "claude", { audit: true, run }));
      if (detailed) {
        let box;
        document.createElement = () => ({ append(child) { if (child?.type === "checkbox") box = child; } });
        p.m.offerPanelMetrics({ append() {} });
        box.checked = true;
        box.onchange();
      }
    }
    const allowed = [...ids], denied = ["private-cedar-7319", "constructor"];
    (embedded || !beta ? denied : allowed).push(imageGenerator.id);
    for (const tool of [...allowed, ...denied]) {
      p.m.opened(tool, "switch");
      p.m.metric("run_started", "file", { tool, run: randomUUID() });
    }
    p.m.opened("voice", "route");
    for (const tool of denied) p.m.metric("run_started", "file", { tool, run: randomUUID() });
    for (const stage of ["read", "decode"]) {
      p.m.metric("run_hidden", stage, { run: randomUUID() });
      p.m.metric("run_closed", stage, { run: randomUUID() });
      p.m.metric("run_interrupted", "reload", { run: randomUUID(), stage });
    }
    p.m.metric("run_interrupted", "unlisted", { run: randomUUID(), stage: "work" });
    p.m.metric("run_interrupted", "reload", { run: randomUUID(), stage: "unlisted" });
    if (embedded) p.m.metric("run_interrupted", "reload", { run: randomUUID(), stage: "work" });
    p.hide();
    assert.deepEqual(p.named("tool_opened").map(e => e.tool), [...allowed, "voice"]);
    assert.deepEqual(p.named("run_started").map(e => e.tool), allowed);
    assert.ok(p.named("run_started").every(e => !!e.basic === !detailed));
    assert.equal(p.sent().filter(e => ["run_hidden", "run_closed", "run_interrupted"].includes(e.event)).length, 0);
    for (const { probe, qa_run, ...event } of p.sent()) {
      if (!embedded) assert.deepEqual([probe, qa_run], ["audit", run]);
      assert.ok(validEvent(event), JSON.stringify(event));
    }
  });
}

test("only a website can recover an interrupted run", () => {
  const e = { tool: "voice", event: "run_interrupted", action: "reload", stage: "work", edition: "full",
    visit: randomUUID(), id: randomUUID(), run: randomUUID() };
  assert.ok(validEvent({ ...e, surface: "web" }));
  assert.equal(validEvent({ ...e, surface: "panel" }), false);
});

test("input stages belong to finished runs, never active markers or recovered notes", () => {
  const base = { tool: "transcribe", surface: "web", edition: "full", visit: randomUUID(), id: randomUUID(), run: randomUUID() };
  for (const stage of ["read", "decode"]) {
    for (const action of ["failed", "cancelled", "timeout"])
      assert.ok(validEvent({ ...base, event: "run_finished", action, stage }));
    assert.equal(validEvent({ ...base, event: "run_finished", action: "ready", stage }), false);
    for (const event of ["run_hidden", "run_closed"])
      assert.equal(validEvent({ ...base, event, action: stage }), false);
    assert.equal(validEvent({ ...base, event: "run_interrupted", action: "reload", stage }), false);
    const { m, session } = notes();
    session.setItem(RUN_MARKER_KEY, JSON.stringify([{ ...base, stage, at: 1_000_000 }]));
    assert.deepEqual(m.recover(base.visit), []);
  }
});

test("the reference lists exactly the error codes the collector accepts", () => {
  const reference = readFileSync(new URL("../docs/telemetry-reference.md", import.meta.url), "utf8");
  const table = reference.split("### Codes\n")[1].split("\n\nNew codes")[0];
  assert.deepEqual([...table.matchAll(/`([a-z0-9_]+)`/g)].map(m => m[1]).sort(), [...ERROR_CODES].sort());
});

function cachePage(session) {
  const transition = type => window.dispatchEvent(Object.assign(new Event(type), { persisted: true }));
  transition("pagehide");
  // A second ToolDrawer page in this tab consumes closed notes on load.
  const visit = JSON.parse(session.getItem("td-metrics-v1")).id;
  assert.deepEqual(runMarkers({ storage: () => session }).recover(visit), []);
  return () => transition("pageshow");
}

test("website: a restored run survives another page consuming its closed note", async t => {
  const p = await page(t);
  p.m.opened("transcribe", "route");
  p.m.begin("transcribe", "sample");
  p.m.modelTimer("moonshine").mark("start");
  p.hide();
  const before = p.session.getItem(RUN_MARKER_KEY);
  cachePage(p.session)();
  assert.equal(p.session.getItem(RUN_MARKER_KEY), before);
  const next = await page(t, { session: p.session, nav: "reload" });
  next.pagehide();
  assert.deepEqual(next.named("run_interrupted").map(e => e.run), [JSON.parse(before)[0].run]);
});

for (const change of ["unchanged", "off", "off-on", "detailed"]) {
  test("website: cached run completion with consent " + change, async t => {
    const p = await page(t);
    p.m.opened("transcribe", "route");
    const finish = p.m.begin("transcribe", "sample");
    const restore = cachePage(p.session);
    const start = p.named("run_started")[0];
    if (change === "off") p.local.setItem(BASIC_OFF_KEY, "off");
    if (change === "off-on") p.local.setItem(BASIC_OFF_KEY + "-generation", "1");
    if (change === "detailed") p.local.setItem("td-metrics-v1", "on");
    const count = p.sent().length;
    restore();
    if (change !== "unchanged") assert.equal(p.session.getItem(RUN_MARKER_KEY), null);
    finish("ready");
    finish("ready");
    p.pagehide();
    assert.equal(p.named("run_closed").length, 0);
    assert.deepEqual(p.named("run_finished").map(e => e.run), change === "unchanged" ? [start.run] : []);
    assert.equal(p.session.getItem(RUN_MARKER_KEY), null);
    if (change === "off") assert.equal(p.sent().length, count);
    if (change !== "unchanged") assert.ok(p.sent().slice(count).every(e => e.visit !== start.visit));
  });
}
