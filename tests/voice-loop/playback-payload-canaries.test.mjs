import test from "node:test";
import assert from "node:assert/strict";
import { validEvent } from "../../src/worker/observability.js";

// Offline ChatGPT panel frame around the real metrics module. fetch is a
// recorder, so the playback payloads below are exactly what an opted-in panel
// would POST. Each one is then corrupted with synthetic script text.
const CANARY = "CANARY-27 read aloud: Avery Quill, 12 Lantern Row, card 4111";
const BUILD = "3f9a1c0b7d2e";
let instance = 0;

async function panelPlayback(t) {
  const posts = [];
  const window = new EventTarget();
  const restore = [];
  const element = tag => ({ tag, children: [], append(...nodes) { this.children.push(...nodes); } });
  const storage = { getItem: () => null, setItem() {}, removeItem() {} };
  for (const [key, value] of Object.entries({
    __APP_BUILD__: BUILD,
    self: { origin: "https://tooldrawer-app.web-sandbox.oaiusercontent.com", crossOriginIsolated: false, Worker: function () {} },
    window,
    innerWidth: 420,
    localStorage: storage,
    sessionStorage: storage,
    navigator: {
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15",
      hardwareConcurrency: 10,
      maxTouchPoints: 0,
    },
    document: { createElement: element, querySelectorAll: () => [] },
    fetch: (url, init) => {
      posts.push(init.body);
      return Promise.resolve(new Response(null, { status: 202 }));
    },
  })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    restore.push(() => (old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]));
  }
  const flush = () => window.dispatchEvent(new Event("pagehide"));
  t.after(() => {
    flush();
    for (const undo of restore) undo();
  });

  const m = await import(`../../src/ui/metrics.js?voice-loop-playback-payload=${++instance}`);
  m.startMetrics("panel", true);
  const settings = element("details");
  m.offerPanelMetrics(settings);
  const box = settings.children[0].children.find(node => node.type === "checkbox");
  m.connected("ChatGPT", { downloadFile: {}, updateModelContext: { text: {} } });
  box.checked = true;
  box.onchange();
  m.opened("voice", "host");

  // Mirror voice.js: an unlinked take, then a finished run and its transport.
  m.outcome("playback", "voice")("blocked", { player: "web_audio" });
  m.begin("voice", "script", { warm: true })("ready", { audio_s: 9 });
  const report = m.outcome("playback", "voice");
  report("started", { player: "web_audio", ms: 412 });
  for (const [action, rate] of [["paused", 100], ["resumed", 100], ["seek", 100], ["speed", 125], ["replayed", 125], ["ended", 125]])
    report(action, { rate_pct: rate });
  report("started", { player: "stream", ms: 388 });
  flush();

  return posts.flatMap(body => JSON.parse(body)).filter(e => e.event === "playback");
}

const leaks = e => JSON.stringify(e).includes("CANARY-27") || Object.keys(e).some(k => k.includes("CANARY-27"));

// Ways a playback field could arrive carrying script text instead of a label.
function corruptions(value) {
  return [
    ["nested object", { value, text: CANARY }],
    ["array", [value, CANARY]],
    ["deep nesting", { value, meta: [{ note: { text: CANARY } }] }],
    ["appended", `${value}${CANARY}`],
    ["after newline", `${value}\n${CANARY}`],
    ["after NUL", `${value}\u0000${CANARY}`],
    ["JSON string", JSON.stringify({ value, text: CANARY })],
    ["replaced", CANARY],
  ];
}

test("ChatGPT panel playback payloads from the real metrics module pass the collector clean", async t => {
  const events = await panelPlayback(t);
  assert.deepEqual(
    events.map(e => `${e.action}:${e.player ?? e.rate_pct}`),
    ["blocked:web_audio", "started:web_audio", "paused:100", "resumed:100", "seek:100", "speed:125", "replayed:125", "ended:125", "started:stream"],
  );
  for (const e of events) {
    assert.ok(validEvent(e), `baseline ${e.action} is accepted: ${JSON.stringify(e)}`);
    assert.equal(e.surface, "panel");
    assert.equal(e.client, "openai");
    assert.equal(e.app_build, BUILD);
    assert.ok(!leaks(e));
  }
  assert.equal(events[0].run, undefined, "a take played before any run stays unlinked");
  assert.ok(events.slice(1).every(e => e.run && e.workflow === e.run));
});

test("every playback field rejects nested or malformed canary content", async t => {
  const events = await panelPlayback(t);
  const accepted = [];
  let tried = 0;
  for (const base of events) {
    for (const [field, value] of Object.entries(base)) {
      for (const [how, bad] of corruptions(value)) {
        const mutant = JSON.parse(JSON.stringify({ ...base, [field]: bad }));
        tried++;
        if (validEvent(mutant)) accepted.push(`${base.action}.${field} ${how}`);
      }
    }
  }
  assert.ok(tried > 300, `covered ${tried} corruptions`);
  assert.deepEqual(accepted, [], "collector accepted script text in a playback field");
});

test("extra, renamed and smuggled keys with canary text are dropped", async t => {
  const events = await panelPlayback(t);
  const fields = ["text", "script", "transcript", "title", "message", "stack", "filename", "url", "voice", "label", "properties", "$set", "context", "data"];
  const accepted = [];
  for (const base of events) {
    for (const field of fields)
      for (const value of [CANARY, { text: CANARY }, [CANARY], { nested: { deeper: [CANARY] } }])
        if (validEvent(JSON.parse(JSON.stringify({ ...base, [field]: value })))) accepted.push(`${base.action}+${field}`);
    if (validEvent({ ...base, [CANARY]: "web_audio" })) accepted.push(`${base.action}+canary key`);

    // Raw collector bodies: own __proto__ and constructor keys from JSON.parse.
    const raw = JSON.stringify(base).slice(0, -1);
    for (const tail of [`"__proto__":{"text":"${CANARY}"}`, `"constructor":{"prototype":{"text":"${CANARY}"}}`, `"player":{"__proto__":"${CANARY}"}`]) {
      const mutant = JSON.parse(`${raw},${tail}}`);
      if (validEvent(mutant)) accepted.push(`${base.action}+${tail.slice(1, 12)}`);
    }

    // Duplicate keys: the parser keeps the later clean label, so the text never survives.
    const dup = JSON.parse(`{"player":${JSON.stringify(CANARY)},${JSON.stringify(base).slice(1)}`);
    if (validEvent(dup)) assert.ok(!leaks(dup));
  }
  assert.deepEqual(accepted, [], "collector accepted an event with extra canary content");
  assert.equal({}.text, undefined, "validation never pollutes Object.prototype");
});

test("whole-payload wrappers around a valid playback event are rejected", async t => {
  const [, started] = await panelPlayback(t);
  const wrappers = [
    [started, { text: CANARY }],
    { event: started, text: CANARY },
    { ...started, event: { name: "playback", text: CANARY } },
    { ...started, action: ["started", CANARY] },
    { ...started, tool: { id: "voice", text: CANARY } },
    { batch: [started], text: CANARY },
    `${JSON.stringify(started)}${CANARY}`,
  ];
  for (const w of wrappers) assert.equal(validEvent(JSON.parse(JSON.stringify(w))), false, JSON.stringify(w).slice(0, 80));
});
