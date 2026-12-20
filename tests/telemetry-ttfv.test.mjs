// Time to first value (td_ttfv) and Text to Speech playback continuity.
// Drives the real src/ui/metrics.js in a fake page with a fake clock and posts
// what it queues to the real collector. No request leaves the process.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { collect, eventSchema, validEvent } from "../src/worker/observability.js";
import { issueTicket } from "../src/worker/panel-ticket.js";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";
import { DRAWERS } from "../src/tools/drawers.js";
import { BASIC_EVENTS, BASIC_FIELD_SET } from "../src/telemetry/basic.js";
import { TTFV_STAGES, INPUT_KINDS } from "../src/telemetry/vocab.js";
import { SpeechQueue } from "../src/tools/voice-stream.mjs";
import { ttfv, GAP_COUNT_BANDS, GAP_MS_BANDS, TTFV_BASELINE } from "../scripts/app-health.mjs";
import { QA_WINDOWS, outsideQa } from "../scripts/analytics/voice-dashboard.mjs";

const SITE = "https://tooldrawer.app";
const CARD_ORIGIN = "https://0123456789abcdef0123456789abcdef.claudemcpcontent.com";
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1";
const LIVE = TOOLS_CATALOG.filter(t => t.status === "live").map(t => t.id);
const KEY = randomUUID();

const storage = () => {
  const data = new Map();
  return { data, getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)), removeItem: k => data.delete(k) };
};
const element = tag => ({
  tag, children: [], style: {}, append(...n) { this.children.push(...n); }, prepend(...n) { this.children.unshift(...n); },
  addEventListener() {}, setAttribute() {}, before() {},
});

let instance = 0;
// A fake page around a fresh copy of metrics.js with a clock the test moves.
async function page(t, { embedded = false, detailed = false } = {}) {
  const posts = [], clock = { t: 1000 };
  const window = new EventTarget();
  const local = storage();
  if (detailed) { local.setItem("td-metrics-v1", "on"); local.setItem("td-metrics-v1-epoch", randomUUID()); }
  const globals = {
    self: { crossOriginIsolated: true, Worker() {} },
    window,
    innerWidth: 390,
    localStorage: local,
    sessionStorage: storage(),
    location: { search: "", origin: embedded ? CARD_ORIGIN : SITE, protocol: "https:" },
    navigator: { userAgent: UA, hardwareConcurrency: 6, deviceMemory: 4, maxTouchPoints: 5, onLine: true, gpu: {} },
    performance: { now: () => clock.t, getEntriesByType: () => [] },
    fetch: async (url, init) => {
      const body = JSON.parse(init.body);
      posts.push({ url, body, events: Array.isArray(body) ? body : body.events });
      return new Response(null, { status: 202 });
    },
  };
  if (embedded) globals.document = { createElement: element, getElementById: () => null, querySelectorAll: () => [], body: element("body") };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => (old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]));
  }
  const m = await import(`../src/ui/metrics.js?ttfv=${++instance}`);
  m.startMetrics(embedded ? "panel" : "app", embedded);
  const events = () => { window.dispatchEvent(new Event("pagehide")); return posts.flatMap(p => p.events); };
  const ttfvs = () => events().filter(e => e.event === "ttfv");
  return { m, clock, events, ttfvs };
}

// A chat card: the requested tool opens, then the signed ticket starts basic diagnostics.
async function card(t, id) {
  const p = await page(t, { embedded: true });
  p.m.opened("voice", "route");
  p.m.connected("Claude", { downloadFile: {} });
  p.m.opened(id, "host");
  p.ticket = await issueTicket(KEY, Date.now(), "claude");
  p.m.acceptPanelTicket(p.ticket);
  return p;
}

async function submit(t, events, { ticket } = {}) {
  const forwarded = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("posthog")) forwarded.push(...JSON.parse(init.body).batch);
    return new Response();
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const env = { APP_METRICS: "on", MCP_SESSION_KEY: KEY, POSTHOG_PROJECT_TOKEN: "synthetic", POSTHOG_REGION: "us",
    ...(ticket && { PANEL_ORIGINS: CARD_ORIGIN }) };
  const jobs = [], results = [];
  for (let i = 0; i < events.length; i += 8) {
    const batch = JSON.parse(JSON.stringify(events.slice(i, i + 8)));
    const req = ticket
      ? new Request(SITE + "/api/panel-events", { method: "POST", headers: { origin: CARD_ORIGIN, "content-type": "text/plain;charset=UTF-8" },
        body: JSON.stringify({ ticket, events: batch }) })
      : new Request(SITE + "/api/events", { method: "POST", headers: { origin: SITE, "content-type": "application/json" }, body: JSON.stringify(batch) });
    const res = await collect(req, env, { waitUntil: p => jobs.push(p) }, !!ticket);
    results.push({ status: res.status, accepted: Number(res.headers.get("x-accepted-events") || 0), sent: batch.length });
  }
  await Promise.all(jobs);
  globalThis.fetch = realFetch;
  return { forwarded, results };
}

const isBasic = e => e.basic === true && Object.keys(e).every(k => BASIC_FIELD_SET.has(k));

test("schema: ttfv is a basic event with bounded stage, input kind and timings", () => {
  assert.ok(BASIC_EVENTS.includes("ttfv"));
  for (const k of ["ttfv_ms", "ttfv_stage", "input_kind", "gaps", "gap_ms", "gap_max_ms"]) assert.ok(BASIC_FIELD_SET.has(k), k);
  assert.deepEqual(eventSchema.actions.ttfv, TTFV_STAGES);
  assert.deepEqual(eventSchema.options.ttfv_stage, TTFV_STAGES);
  assert.deepEqual(eventSchema.options.input_kind, INPUT_KINDS);
  assert.deepEqual(TTFV_STAGES, ["first_words", "first_audio", "first_preview", "first_result", "export_ready", "captions_ready", "other"]);
  assert.deepEqual(INPUT_KINDS, ["file", "drop", "text", "sample", "prefill", "mic", "tab", "link", "paste", "other"]);
  assert.equal(eventSchema.numeric.ttfv_ms, 86400000);
  assert.ok(BASIC_FIELD_SET.has("setup_ms"));
  assert.equal(eventSchema.numeric.setup_ms, 86400000);
  assert.ok(eventSchema.actions.run_started.includes("prefill"), "a chat-prefilled drawer run starts as prefill");
  assert.equal(eventSchema.numeric.gaps, 100000);
  assert.equal(eventSchema.numeric.gap_ms, 86400000);
  assert.equal(eventSchema.numeric.gap_max_ms, 86400000);
  const base = { event: "ttfv", action: "first_result", tool: "cutout", surface: "web", edition: "full", visit: randomUUID(), id: randomUUID() };
  assert.equal(validEvent({ ...base, ttfv_ms: 1200, ttfv_stage: "first_result", input_kind: "drop", warm: false, cache: true, basic: true }), true);
  assert.equal(validEvent({ ...base, ttfv_ms: 86400001 }), false);
  assert.equal(validEvent({ ...base, ttfv_ms: 1.5 }), false);
  assert.equal(validEvent({ ...base, input_kind: "clipboard" }), false);
  assert.equal(validEvent({ ...base, ttfv_stage: "done" }), false);
  assert.equal(validEvent({ ...base, action: "done" }), false);
  const run = { ...base, event: "run_finished", action: "ready", tool: "voice", run: randomUUID() };
  assert.equal(validEvent({ ...run, gaps: 3, gap_ms: 840, gap_max_ms: 600, basic: true }), true);
  assert.equal(validEvent({ ...run, gaps: 100001 }), false);
  assert.equal(validEvent({ ...run, gap_max_ms: -1 }), false);
});

test("one value per input: the first milestone wins, later ones are ignored", async t => {
  const { m, clock, ttfvs } = await page(t);
  m.opened("cutout", "route");
  m.firstValue("cutout", "first_result"); // no input yet
  m.inputGiven("cutout", "drop");
  assert.equal(m.awaitingValue("cutout"), true);
  clock.t += 1234.4;
  m.firstValue("cutout", "first_result");
  clock.t += 500;
  m.firstValue("cutout", "export_ready");
  assert.equal(m.awaitingValue("cutout"), false);
  const sent = ttfvs();
  assert.equal(sent.length, 1);
  assert.deepEqual([sent[0].action, sent[0].ttfv_stage, sent[0].ttfv_ms, sent[0].input_kind, sent[0].tool],
    ["first_result", "first_result", 1234, "drop", "cutout"]);
  assert.ok(isBasic(sent[0]), JSON.stringify(sent[0]));
});

test("narration: an input that awaits first_audio keeps its clock past setup and saves", async t => {
  const { m, clock, ttfvs } = await page(t);
  m.opened("audiobook", "route");
  const setup = m.begin("audiobook", "prefill");
  m.inputGiven("audiobook", "prefill", { awaits: "first_audio" });
  clock.t += 50.4;
  m.firstValue("audiobook", "first_result"); // chapter list: setup only
  setup("step_complete");
  assert.equal(m.awaitingValue("audiobook"), true);
  clock.t += 2000;
  const narration = m.begin("audiobook", "step");
  clock.t += 6000;
  m.firstValue("audiobook", "first_result"); // narration run done: still setup
  narration("step_complete");
  m.firstValue(undefined, "export_ready");   // a save before listening does not count
  m.inputGiven("audiobook", "prefill", { keep: true, awaits: "first_audio" }); // a retry keeps the clock
  clock.t += 1000;
  m.firstValue("audiobook", "first_audio");
  m.firstValue("audiobook", "first_audio");
  const sent = ttfvs();
  assert.equal(sent.length, 1);
  const [e] = sent;
  assert.deepEqual([e.action, e.ttfv_stage, e.input_kind, e.setup_ms, e.ttfv_ms], ["first_audio", "first_audio", "prefill", 50, 9050]);
  assert.match(e.run, /^[0-9a-f-]{36}$/, "the narration run");
  assert.ok(isBasic(e), JSON.stringify(e));
  // Other tools never carry setup_ms, and an unknown awaited stage is ignored.
  m.inputGiven("cutout", "file", { awaits: "heard it" });
  m.firstValue("cutout", "first_result");
  assert.equal(ttfvs().at(-1).setup_ms, undefined);
  assert.equal(ttfvs().at(-1).ttfv_stage, "first_result");
});

test("a new input re-arms; a retry with keep holds the first clock until a value", async t => {
  const { m, clock, ttfvs } = await page(t);
  m.opened("transcribe", "route");
  m.inputGiven("transcribe", "file");
  clock.t += 100;
  m.firstValue("transcribe", "first_words");
  m.inputGiven("transcribe", "sample");
  clock.t += 300;
  m.inputGiven("transcribe", "mic"); // a new input replaces an unfinished one
  clock.t += 50;
  m.inputGiven("transcribe", "file", { keep: true }); // retry of the pending mic take
  clock.t += 70;
  m.firstValue("transcribe", "first_words");
  // Nothing pending: keep starts a clock like any input.
  m.inputGiven("transcribe", "tab", { keep: true });
  clock.t += 10;
  m.firstValue("transcribe", "first_words");
  assert.deepEqual(ttfvs().map(e => [e.input_kind, e.ttfv_ms]), [["file", 100], ["mic", 120], ["tab", 10]]);
});

test("warm, cache and transfer come from the model loads seen after the input", async t => {
  const { m, clock, ttfvs } = await page(t);
  m.opened("clean-audio", "route");
  // No model ever loaded and no explicit flag: warm is unknown and omitted.
  m.inputGiven("clean-contacts", "file");
  m.firstValue("clean-contacts", "first_result");
  // Cold: the load starts after the input and its bytes come from the cache.
  m.inputGiven("clean-audio", "file");
  const timer = m.modelTimer("denoise", { backend: "wasm" });
  timer.mark("start", { tool: "clean-audio" });
  timer.mark("cache_hit", { transfer: "cache" });
  clock.t += 40;
  timer.done();
  m.firstValue("clean-audio", "first_preview");
  // Warm: a model was ready before this input and nothing loaded since.
  m.inputGiven("clean-audio", "sample");
  clock.t += 5;
  m.firstValue("clean-audio", "first_preview", { cache: true });
  // A caller that knows better wins.
  m.inputGiven("voice", "prefill");
  m.firstValue("voice", "first_audio", { warm: false, model_id: "kokoro", backend: "webgpu" });
  const [none, cold, warm, told] = ttfvs();
  assert.equal(none.warm, undefined);
  assert.equal(none.cache, undefined);
  assert.deepEqual([cold.warm, cold.cache, cold.transfer, cold.model_id, cold.ttfv_ms], [false, true, "cache", "denoise", 40]);
  assert.deepEqual([warm.warm, warm.cache, warm.input_kind], [true, undefined, "sample"], "warm runs carry no cache flag");
  assert.deepEqual([told.warm, told.model_id, told.backend, told.input_kind], [false, "kokoro", "webgpu", "prefill"]);
});

test("unknown labels become other, a run is attached, and nothing else rides along", async t => {
  const { m, ttfvs } = await page(t);
  m.opened("redact", "route");
  const finish = m.begin("redact", "paste");
  m.inputGiven("redact", "Avery Quill's clipboard");
  m.firstValue("redact", "finished reading notes.txt", { text: "Avery Quill", filename: "notes.txt", ttfv_ms: 1, input_kind: "file" });
  finish("step_complete");
  const [e] = ttfvs();
  assert.deepEqual([e.action, e.ttfv_stage, e.input_kind], ["other", "other", "other"]);
  assert.match(e.run, /^[0-9a-f-]{36}$/);
  assert.ok(e.ttfv_ms < 5, "a caller cannot set its own ttfv_ms");
  assert.doesNotMatch(JSON.stringify(e), /Avery|Quill|notes/);
});

test("export_ready names the current tool when the caller does not", async t => {
  const { m, ttfvs } = await page(t);
  m.opened("spreadsheet", "route");
  m.inputGiven("spreadsheet", "file");
  m.firstValue(undefined, "export_ready");
  assert.deepEqual(ttfvs().map(e => [e.tool, e.action]), [["spreadsheet", "export_ready"]]);
});

test("an input before card diagnostics start still reports its first value", async t => {
  const p = await page(t, { embedded: true });
  p.m.opened("voice", "route");
  p.m.connected("Claude", { downloadFile: {} });
  p.m.inputGiven("voice", "prefill"); // before any ticket: nothing is sent
  p.m.acceptPanelTicket(await issueTicket(KEY, Date.now(), "claude"));
  p.clock.t += 3600;
  p.m.firstValue("voice", "first_audio", { warm: false });
  const [e] = p.ttfvs();
  assert.deepEqual([e.tool, e.input_kind, e.ttfv_ms, e.surface, e.basic], ["voice", "prefill", 3600, "panel", true]);
});

// Every live tool has a TTFV path: drawers through studio.js, the rest through their own tool.
const SPECIFIC = {
  voice: { file: "src/tools/voice.js", input: 'inputGiven("voice"', value: 'firstValue("voice", "first_audio"', stage: "first_audio" },
  transcribe: { file: "src/tools/transcribe.js", input: "inputGiven(toolId", value: 'firstValue(toolId, "first_words"', stage: "first_words" },
  youtube: { file: "src/tools/transcribe.js", input: 'inputGiven("youtube"', value: 'firstValue(toolId, "captions_ready"', stage: "captions_ready" },
};
const drawerIds = new Set(DRAWERS.map(d => d.id));
// Drawers whose first value is narration heard, not their chapter list.
const NARRATED = new Set(["audiobook", "listening-queue"]);

test("every live tool has a time-to-first-value path", () => {
  const studio = readFileSync("src/tools/studio.js", "utf8");
  assert.ok(studio.includes("inputGiven(tool.id"), "drawers arm on files, drops, samples and pastes");
  assert.ok(studio.includes('firstValue(tool.id, "first_result"'), "drawers report their first rendered result");
  assert.match(studio, /show\(\.\.\.nodes\) \{[^}]*valueShown\(ctx\)/s, "ctx.show reports the first result");
  const sound = readFileSync("src/tools/sound.js", "utf8");
  assert.ok(sound.includes('firstValue(ctx.tool.id, "first_preview"'), "Clean Audio: preview ready to play");
  assert.ok(sound.includes('firstValue(ctx.tool.id, "captions_ready"'), "Caption: captions shown");
  assert.ok(studio.includes('awaits: tool.id === "audiobook" || tool.id === "listening-queue" ? "first_audio"'),
    "Audiobook and Listening Queue wait for narration");
  assert.ok(sound.includes('firstValue(ctx.tool.id, "first_audio")'), "Audiobook and Listening Queue: narration audible");
  for (const id of NARRATED) assert.ok(LIVE.includes(id), id);
  assert.ok(readFileSync("src/tools/controls.js", "utf8").includes('firstValue(undefined, "export_ready")'));
  for (const id of LIVE) {
    const own = SPECIFIC[id];
    assert.ok(own || drawerIds.has(id), `${id} has no TTFV path`);
    if (own) {
      const src = readFileSync(own.file, "utf8");
      assert.ok(src.includes(own.input), `${id}: ${own.input}`);
      assert.ok(src.includes(own.value), `${id}: ${own.value}`);
    }
  }
});

test("every live tool's TTFV is accepted at the basic level by the real collector, card and website", async t => {
  const cardEvents = [], webEvents = [];
  let ticket;
  for (const id of LIVE) {
    const stage = SPECIFIC[id]?.stage ?? (NARRATED.has(id) ? "first_audio" : id === "clean-audio" ? "first_preview" : id === "caption" ? "captions_ready" : "first_result");
    const c = await card(t, id);
    ticket = c.ticket;
    c.m.inputGiven(id, id === "voice" ? "prefill" : "file");
    c.clock.t += 250;
    c.m.firstValue(id, stage, { warm: id !== "voice" });
    const sentCard = c.ttfvs();
    assert.equal(sentCard.length, 1, id);
    cardEvents.push(...sentCard);
    const w = await page(t);
    w.m.opened(id, "route");
    w.m.inputGiven(id, "sample");
    w.m.firstValue(id, stage);
    webEvents.push(...w.ttfvs());
  }
  for (const e of [...cardEvents, ...webEvents]) {
    assert.ok(isBasic(e), JSON.stringify(e));
    assert.ok(validEvent({ ...e }), JSON.stringify(e));
  }
  // Card tickets are per card; any valid ticket from this key accepts any tool.
  const card1 = await submit(t, cardEvents, { ticket });
  assert.ok(card1.results.every(r => r.status === 202 && r.accepted === r.sent), JSON.stringify(card1.results));
  assert.deepEqual(card1.forwarded.map(r => r.properties.tool).sort(), [...LIVE].sort());
  assert.ok(card1.forwarded.every(r => r.event === "td_ttfv" && r.properties.basic === true && Number.isInteger(r.properties.ttfv_ms)));
  const web = await submit(t, webEvents);
  assert.ok(web.results.every(r => r.status === 202 && r.accepted === r.sent), JSON.stringify(web.results));
});

test("detailed reports carry the same ttfv event and the collector accepts it", async t => {
  const { m, ttfvs } = await page(t, { detailed: true });
  m.opened("caption", "route");
  m.inputGiven("caption", "file");
  m.firstValue("caption", "captions_ready", { warm: true });
  const sent = ttfvs();
  assert.equal(sent.length, 1);
  assert.notEqual(sent[0].basic, true);
  const { results } = await submit(t, sent);
  assert.deepEqual([results[0].status, results[0].accepted], [202, 1]);
});

// ---- Stream player continuity, on a fake audio clock ----

const part = start => ({ start, end: start + 1, bytes: new Uint8Array(48000) }); // 1 s at 24 kHz PCM16
function context() {
  const ctx = {
    state: "running", currentTime: 0, destination: {}, nodes: [],
    createBuffer: (channels, length, sampleRate) => ({ length, duration: length / sampleRate, copyToChannel() {} }),
    createBufferSource() {
      const node = { onended: null, connect() {}, disconnect() {}, start(when, offset) { node.when = when; node.offset = offset; }, stop() {} };
      ctx.nodes.push(node);
      return node;
    },
  };
  return ctx;
}
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

test("stream player: late phrase joins count as gaps without moving the schedule", () => {
  const q = new SpeechQueue(() => {});
  q.ctx = context();
  q.offset = 0;
  q.start([part(0), part(1)], 1);
  const [a, b] = q.ctx.nodes;
  near(a.when, .045);
  near(b.when, 1.045);
  assert.deepEqual(q.gaps, { gaps: 0, gap_ms: 0, gap_max_ms: 0 }, "phrases queued ahead are continuous");
  // The third phrase arrives 0.25 s after the second one ended.
  q.ctx.currentTime = 2.295;
  q.append(part(2));
  near(q.ctx.nodes[2].when, 2.295); // unchanged rule: start now and shift the clock by the gap
  // The fourth arrives in time.
  q.ctx.currentTime = 2.5;
  q.append(part(3));
  near(q.ctx.nodes[3].when, 3.295);
  // The fifth arrives 0.6 s late.
  q.ctx.currentTime = 4.895;
  q.append(part(4));
  near(q.ctx.nodes[4].when, 4.895);
  assert.deepEqual(q.gaps, { gaps: 2, gap_ms: 850, gap_max_ms: 600 });
  // A fresh start (resume, seek) is not a gap: its first phrase waits for the clock on purpose.
  q.pause();
  q.ctx.currentTime = 9;
  q.start([part(5)], 1);
  assert.equal(q.gaps.gaps, 2);
  q.resetGaps();
  assert.deepEqual(q.gaps, { gaps: 0, gap_ms: 0, gap_max_ms: 0 });
  // Stalls recorded by the panel add to the same counters, bounded.
  q.noteGap(1500.4);
  q.noteGap(0);
  q.noteGap(Number.NaN);
  assert.deepEqual(q.gaps, { gaps: 1, gap_ms: 1500, gap_max_ms: 1500 });
});

test("voice reports continuity on its run and keeps first_ms and playback started", () => {
  const src = readFileSync("src/tools/voice.js", "utf8");
  assert.match(src, /finish\("ready",\{\.\.\.stats,\.\.\.continuity\(\),/);
  assert.match(src, /finish\("cancelled",\{\.\.\.stats,\.\.\.continuity\(\)\}\)/);
  assert.match(src, /stats\.first_ms \?\?= /);
  assert.match(src, /stream\.report\(stream\.action/);
  assert.match(src, /stallGap\(stall_ms\)/);
  assert.match(src, /queue\.resetGaps\?\.\(\);\s*streamed = true;\s*queue\.start\(parts,playSpeed\)/);
});

// ---- Dashboard definitions ----

test("TTFV and speech dashboards: bounded HogQL over known events, with the baseline in the text", () => {
  const names = ttfv.map(t => t.name);
  assert.deepEqual(names, [
    "Time to first value · By tool and stage", "Time to first value · By client", "Time to first value · By device class",
    "Text to Speech · Time to first words by client", "Text to Speech · Gaps while streaming", "Text to Speech · Longest gap distribution",
  ]);
  for (const t of ttfv) {
    const q = t.query.source.query;
    assert.equal(t.query.source.kind, "HogQLQuery");
    assert.match(t.description, /^Last 30 days\. /);
    for (const clause of ["properties.release != 'local'", "properties.audit_release IS NULL", outsideQa(QA_WINDOWS)]) assert.ok(q.includes(clause), t.name);
    for (const [, name] of q.matchAll(/event='td_([a-z_]+)'/g)) assert.ok(Object.hasOwn(eventSchema.actions, name), name);
    for (const [, a] of q.matchAll(/event='td_ttfv' AND properties\.action='([a-z_]+)'/g)) assert.ok(TTFV_STAGES.includes(a), a);
    assert.doesNotMatch(q, /err_msg|\$current_url|\bperson\b|SELECT \*/);
  }
  for (const name of names.slice(0, 4)) assert.ok(ttfv.find(t => t.name === name).description.includes(TTFV_BASELINE), name);
  assert.match(TTFV_BASELINE, /0\.37 s.*3\.6 s.*8\.9 s.*8\.7 to 16 s/);
  const [byTool, byClient, byDevice, firstWords, gaps, longest] = ttfv.map(t => t.query.source.query);
  for (const q of [byTool, byClient, byDevice]) {
    assert.match(q, /quantile\(0\.5\)\(toFloat\(properties\.ttfv_ms\)\)\) AS p50_ms/);
    assert.match(q, /quantile\(0\.9\)\(toFloat\(properties\.ttfv_ms\)\)\) AS p90_ms/);
  }
  assert.match(byTool, /properties\.tool AS app_tool, properties\.action AS stage/);
  assert.match(byClient, /properties\.host_app/);
  assert.match(byDevice, /properties\.device_class/);
  assert.match(firstWords, /quantileIf\(0\.9\)\(toFloat\(properties\.first_ms\)/);
  assert.match(firstWords, /event='td_playback' AND properties\.action='started'/);
  assert.match(firstWords, /properties\.host_app/);
  for (const q of [gaps, longest]) assert.match(q, /properties\.gaps IS NOT NULL/);
  for (const band of GAP_COUNT_BANDS) assert.ok(gaps.includes(`'${band}'`), band);
  for (const band of GAP_MS_BANDS) assert.ok(longest.includes(`'${band}'`), band);
  // The trend tiles chart only fields the collector accepts.
  const tiles = JSON.parse(execFileSync(process.execPath, ["scripts/telemetry-dashboard.mjs"], { encoding: "utf8" })).insights
    .filter(t => /first value|first sound|first words|gap/i.test(t.name));
  assert.equal(tiles.length, 12);
  const known = new Set([...Object.keys(eventSchema.options), ...Object.keys(eventSchema.numeric), "tool"]);
  for (const t of tiles) {
    const s = t.query.series[0];
    assert.ok(Object.hasOwn(eventSchema.actions, s.event.slice(3)), s.event);
    assert.ok(known.has(t.query.breakdownFilter.breakdowns[0].property), t.name);
    if (s.math_property) assert.ok(Object.hasOwn(eventSchema.numeric, s.math_property), s.math_property);
    assert.ok(["median", "p90", "total"].includes(s.math), s.math);
  }
});
