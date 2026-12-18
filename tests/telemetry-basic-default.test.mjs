// Basic diagnostics are on by default on the website and in chat cards with a
// reporting ticket. These tests drive the real src/ui/metrics.js in a fake page
// and the real collector. No request leaves the process: fetch is a recorder.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { collect, eventSchema, stripUnsafeFields, validEvent } from "../src/worker/observability.js";
import { issueTicket } from "../src/worker/panel-ticket.js";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";
import { BASIC_FIELD_SET, BASIC_EVENTS, BASIC_HOST_ACTIONS, BASIC_OFF_KEY } from "../src/telemetry/basic.js";
import { CONTROLS } from "../src/telemetry/controls/index.js";

const SITE = "https://tooldrawer.app";
const CARD_ORIGIN = "https://0123456789abcdef0123456789abcdef.claudemcpcontent.com";
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1";
const LIVE = TOOLS_CATALOG.filter(t => t.status === "live").map(t => t.id);
const KEY = randomUUID();

// Pin the contract so a change to it is a visible, reviewed change.
test("the basic contract is exactly this list", () => {
  assert.deepEqual([...BASIC_EVENTS].sort(), ["capability", "error", "export", "host", "issue", "lifecycle", "model_load", "page_viewed",
    "panel", "playback", "run_closed", "run_finished", "run_hidden", "run_interrupted", "run_started", "tool_opened", "ttfv",
    "voice_load"]);
  assert.deepEqual([...BASIC_HOST_ACTIONS], ["connected", "failed", "launch_failed"]);
  for (const banned of ["err_msg", "call_id", "voice_id", "chars", "chars_added", "chars_removed", "intent", "matches",
    "return_band", "workflow", "retry_of", "check", "items", "issues", "target", "experiment", "variant", "index", "count",
    "drag", "drag_ms", "requested", "model", "webview", "saveData", "mcp_family"])
    assert.equal(BASIC_FIELD_SET.has(banned), false, banned);
  // Every basic field is one the collector already knows.
  const known = new Set([...Object.keys(eventSchema.options), ...Object.keys(eventSchema.numeric), ...eventSchema.binary,
    "event", "action", "tool", "surface", "edition", "visit", "id", "view_id", "run", "load", "app_build"]);
  for (const k of BASIC_FIELD_SET) assert.ok(known.has(k), k);
  assert.ok(LIVE.length >= 40, "the live catalog loads");
});

const storage = () => {
  const data = new Map();
  return { data, getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)), removeItem: k => data.delete(k) };
};
const element = tag => ({
  tag, children: [], style: {}, append(...n) { this.children.push(...n); }, prepend(...n) { this.children.unshift(...n); },
  addEventListener() {}, setAttribute() {}, before() {},
});

let instance = 0;
// A fake page around a fresh copy of metrics.js. `embedded` makes it a chat card.
async function page(t, { embedded = false, gpc, dnt, local = storage(), session = storage() } = {}) {
  const posts = [];
  const window = new EventTarget();
  const globals = {
    self: { crossOriginIsolated: true, Worker() {} },
    window,
    innerWidth: 390,
    localStorage: local,
    sessionStorage: session,
    location: { search: "", origin: embedded ? CARD_ORIGIN : SITE, protocol: "https:" },
    navigator: { userAgent: UA, hardwareConcurrency: 6, deviceMemory: 4, maxTouchPoints: 5, onLine: true, gpu: {},
      ...(gpc !== undefined && { globalPrivacyControl: gpc }), ...(dnt !== undefined && { doNotTrack: dnt }) },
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
  const m = await import(`../src/ui/metrics.js?basic=${++instance}`);
  m.startMetrics(embedded ? "panel" : "app", embedded);
  const flush = () => window.dispatchEvent(new Event("pagehide"));
  const events = () => { flush(); return posts.flatMap(p => p.events); };
  return { m, posts, local, session, window, events, flush };
}

// A card the way a host shows it: the panel boots on its default tab, the host
// result opens the requested tool, then the signed ticket starts diagnostics.
async function card(t, id, opts) {
  const p = await page(t, { ...opts, embedded: true });
  p.m.opened("voice", "route");
  p.m.connected("Claude", { downloadFile: {} });
  p.m.opened(id, "host");
  p.ticket = await issueTicket(KEY, Date.now(), "claude");
  p.m.acceptPanelTicket(p.ticket);
  return p;
}

// Post events to the real collector and return what it would forward.
async function submit(t, events, { ticket } = {}) {
  const forwarded = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("posthog")) forwarded.push(...JSON.parse(init.body).batch);
    return new Response();
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const env = { APP_METRICS: "on", MCP_SESSION_KEY: KEY, POSTHOG_PROJECT_TOKEN: "synthetic", POSTHOG_REGION: "us" };
  const jobs = [], results = [];
  for (let i = 0; i < events.length; i += 8) {
    const batch = JSON.parse(JSON.stringify(events.slice(i, i + 8)));
    const req = ticket
      ? new Request(SITE + "/api/panel-events", { method: "POST", headers: { origin: CARD_ORIGIN, "content-type": "text/plain;charset=UTF-8" },
        body: JSON.stringify({ ticket, events: batch }) })
      : new Request(SITE + "/api/events", { method: "POST", headers: { origin: SITE, "content-type": "application/json" }, body: JSON.stringify(batch) });
    const env2 = ticket ? { ...env, PANEL_ORIGINS: CARD_ORIGIN } : env;
    const res = await collect(req, env2, { waitUntil: p => jobs.push(p) }, !!ticket);
    results.push({ status: res.status, accepted: Number(res.headers.get("x-accepted-events") || 0), sent: batch.length });
  }
  await Promise.all(jobs);
  globalThis.fetch = realFetch;
  return { forwarded, results };
}

const isBasic = e => e.basic === true && Object.keys(e).every(k => BASIC_FIELD_SET.has(k));

test("every live tool's chat card sends tool_opened and run events with basic diagnostics", async t => {
  for (const id of LIVE) {
    await t.test(id, async t => {
      const { m, events, ticket } = await card(t, id);
      const finish = m.begin(id, "file");
      m.modelTimer("other").mark("cache_hit", { asset: "model", transfer: "cache" });
      finish("ready", { stage: "work" });
      const sent = events();
      const opened = sent.filter(e => e.event === "tool_opened");
      assert.deepEqual(opened.map(e => e.tool), [id], "the requested tool, not the default tab");
      assert.equal(sent.find(e => e.event === "page_viewed")?.tool, id);
      const started = sent.find(e => e.event === "run_started"), done = sent.find(e => e.event === "run_finished");
      assert.equal(started?.tool, id);
      assert.equal(done?.action, "ready");
      assert.equal(done.run, started.run);
      assert.ok(Number.isInteger(done.ms));
      assert.ok(sent.every(isBasic), JSON.stringify(sent.filter(e => !isBasic(e))));
      assert.ok(sent.every(e => e.surface === "panel" && e.platform === "ios" && e.browser === "safari" && e.os_major === 18));
      const { results } = await submit(t, sent, { ticket });
      for (const r of results) assert.deepEqual([r.status, r.accepted], [202, r.sent]);
    });
  }
});

test("every live tool on the website sends tool_opened and run events by default", async t => {
  for (const id of LIVE) {
    await t.test(id, async t => {
      const { m, events, local, session } = await page(t);
      m.opened(id, "route");
      const finish = m.begin(id, "sample");
      finish("failed", { stage: "load" }, Object.assign(new Error("Could not open notes for Avery Quill"), { name: "NotReadableError" }));
      const sent = events();
      assert.deepEqual(sent.map(e => e.event), ["page_viewed", "tool_opened", "run_started", "run_finished"]);
      assert.ok(sent.slice(1).every(e => e.tool === id));
      assert.ok(sent.every(e => isBasic(e) && e.surface === "web" && validEvent({ ...e })), JSON.stringify(sent));
      assert.equal(sent[0].return_band, undefined, "no return-day bucket in basic");
      assert.deepEqual([...local.data.keys()], [], "basic writes nothing to localStorage");
      assert.deepEqual([...session.data.keys()], ["td-metrics-v1"], "only the 30-minute visit ID");
      const { results } = await submit(t, sent);
      for (const r of results) assert.deepEqual([r.status, r.accepted], [202, r.sent]);
    });
  }
});

// "kq7x" has letters outside hex, so a random UUID or a number never matches it.
const CANARY = "Avery Quill private-cedar-kq7x /Users/avery/notes.txt https://example.test/?q=secret";
const CANARY_RE = /Avery|Quill|cedar|kq7x|notes\.txt|example\.test|secret/i;
// Every field name a caller might pass, content-ish values included.
function canaryFields() {
  const out = {};
  const names = ["text", "err_msg", "filename", "file", "name", "url", "href", "path", "query", "search", "intent", "message",
    "label", "title", "aria_label", "value", "script", "transcript", "voice", "voice_id", "call_id", "control", "interaction",
    "chars", "chars_added", "chars_removed", "words", "matches", "items", "issues", "check", "target", "return_band", "workflow",
    "retry_of", "experiment", "variant", "requested", "model", "drag", "index", "count", "webview", "saveData", "mcp_family",
    // Basic names with content in them must be dropped too.
    ...BASIC_FIELD_SET];
  for (const k of names) out[k] = CANARY;
  Object.assign(out, { chars: 4321, chars_added: 12, words: 99, call_id: randomUUID(), workflow: randomUUID(), voice_id: "af_heart",
    retry_of: randomUUID(), drag: true, index: 3, count: 7 });
  return out;
}
const DETAILED_ONLY = ["err_msg", "call_id", "voice_id", "chars", "chars_added", "chars_removed", "control", "interaction",
  "intent", "query", "words", "matches", "workflow", "retry_of", "return_band", "drag", "index", "count", "webview"];

for (const surface of ["card", "web"]) {
  test(`basic ${surface}: content canaries in any field never reach the queue or the collector's output`, async t => {
    const p = surface === "card" ? await card(t, "redact") : await page(t);
    const { m, events } = p;
    // A real run ID, so run events stay valid; every other value is a canary.
    const data = { ...canaryFields(), run: randomUUID() };
    for (const [event, actions] of Object.entries(eventSchema.actions)) {
      if (event === "voice_load") continue; // Voice only; the collector refuses it for other tools.
      const action = event === "control" ? CONTROLS[0] : actions[0];
      m.metric(event, action, data);
    }
    for (const action of BASIC_HOST_ACTIONS) m.metric("host", action, data);
    m.reportError("model_fetch", new TypeError(`Failed to fetch ${CANARY}`), data);
    m.reportError("input_read", Object.assign(new Error(CANARY), { name: "NotReadableError" }), data);
    const timer = m.modelTimer("kokoro", data);
    timer.mark("fetch_start", data);
    timer.fail(new Error(CANARY), "model_fetch", data);
    if (CONTROLS[0]) m.control(CONTROLS[0], data);
    m.panelEvent("mount", data);
    // Time to first value and speech continuity: content in the kind, stage or extras never leaves.
    m.inputGiven("redact", CANARY);
    m.firstValue("redact", CANARY, data);
    m.inputGiven("redact", "paste");
    m.firstValue("redact", "first_result", { ...data, warm: true });
    m.metric("run_finished", "ready", { ...data, tool: "voice", gaps: 2, gap_ms: 900, gap_max_ms: 600 });
    m.outcome("export", "redact")("browser_started", data);
    const finish = m.begin("redact", "paste", data);
    finish("failed", data, Object.assign(new Error(CANARY), { name: "QuotaExceededError" }));

    const sent = events();
    const queued = JSON.stringify(sent);
    assert.ok(sent.length > 10, "the basic events still go out");
    const values = sent.filter(e => e.event === "ttfv");
    assert.ok(values.length >= 2, "ttfv events go out");
    assert.ok(values.some(e => e.action === "other" && e.input_kind === "other" && Number.isInteger(e.ttfv_ms)));
    assert.ok(values.some(e => e.action === "first_result" && e.input_kind === "paste" && e.warm === true));
    assert.ok(sent.some(e => e.event === "run_finished" && e.gaps === 2 && e.gap_ms === 900 && e.gap_max_ms === 600));
    assert.doesNotMatch(queued, CANARY_RE);
    for (const e of sent) {
      assert.ok(isBasic(e), JSON.stringify(e));
      for (const k of DETAILED_ONLY) assert.equal(e[k], undefined, `${e.event}/${e.action} has ${k}`);
      assert.ok(BASIC_EVENTS.includes(e.event), e.event);
    }
    assert.ok(!sent.some(e => ["control", "interaction", "feedback", "quality", "audio_control", "action_taken"].includes(e.event)));
    const { forwarded, results } = await submit(t, sent, { ticket: p.ticket });
    assert.ok(results.every(r => r.status === 202 && r.accepted === r.sent), JSON.stringify(results));
    assert.equal(forwarded.length, sent.length);
    assert.doesNotMatch(JSON.stringify(forwarded), CANARY_RE);
    for (const row of forwarded) {
      assert.equal(row.properties.basic, true);
      for (const k of DETAILED_ONLY) assert.equal(row.properties[k], undefined, k);
    }
  });
}

test("Global Privacy Control or Do Not Track: no basic diagnostics on cards or the website", async t => {
  for (const signal of [{ gpc: true }, { dnt: "1" }]) {
    const c = await card(t, "cutout", signal);
    c.m.begin("cutout", "file")("ready");
    c.m.reportError("run", new Error("x"));
    assert.deepEqual(c.events(), [], JSON.stringify(signal));
    assert.equal(c.m.diagnosticSummary().reporting, "off");

    const w = await page(t, signal);
    w.m.opened("cutout", "route");
    w.m.begin("cutout", "file")("ready");
    assert.deepEqual(w.events(), [], JSON.stringify(signal));
    assert.equal(w.session.data.size, 0, "no visit ID is stored");
  }
});

test("the website off switch stops sending at once and clears the visit ID", async t => {
  const { m, events, local, session, window, posts } = await page(t);
  m.opened("caption", "route");
  assert.equal(m.diagnosticSummary().reporting, "basic");
  assert.equal(session.data.size, 1);
  m.metric("lifecycle", "hidden"); // queued, not yet flushed
  // The privacy page stores a plain flag; another tab hears it through storage.
  local.setItem(BASIC_OFF_KEY, "off");
  window.dispatchEvent(Object.assign(new Event("storage"), { key: BASIC_OFF_KEY }));
  assert.equal(session.data.size, 0, "visit ID cleared");
  assert.equal(m.diagnosticSummary().reporting, "off");
  m.begin("caption", "file")("ready");
  m.reportError("run", new Error("x"));
  const sent = events();
  assert.deepEqual(sent.filter(e => e.event !== "page_viewed"), [], "nothing after the switch, not even queued events");
  assert.deepEqual([...local.data.entries()], [[BASIC_OFF_KEY, "off"]], "only a plain off flag, no ID");
  const before = posts.length;

  // A fresh page in this browser stays off.
  const again = await page(t, { local });
  again.m.opened("caption", "route");
  assert.deepEqual(again.events(), []);
  assert.equal(posts.length, before);

  // Detailed opt-in stays separate and still works; it clears the off flag on the privacy page.
  local.removeItem(BASIC_OFF_KEY);
  local.setItem("td-metrics-v1", "on");
  const detailed = await page(t, { local });
  detailed.m.opened("caption", "route");
  const rows = detailed.events();
  assert.ok(rows.length && rows.every(e => e.basic === undefined));
});

test("the collector enforces the basic contract on its own", async t => {
  const base = extra => ({ tool: "cutout", surface: "web", edition: "full", visit: randomUUID(), id: randomUUID(),
    basic: true, event: "run_finished", action: "failed", run: randomUUID(), ...extra });
  // Known detailed fields are stripped from a basic event.
  const stripped = stripUnsafeFields(base({ err_msg: "Failed to fetch", call_id: randomUUID(), voice_id: "af_heart",
    chars: 12, workflow: randomUUID(), retry_of: randomUUID(), webview: true, matches: 3 }));
  assert.deepEqual(Object.keys(stripped).filter(k => !BASIC_FIELD_SET.has(k)), []);
  assert.equal(validEvent(stripped), true);
  // Without stripping, validEvent rejects them anyway.
  for (const extra of [{ err_msg: "Failed to fetch" }, { call_id: randomUUID() }, { voice_id: "af_heart" }, { chars: 3 }, { retry_of: randomUUID() }])
    assert.equal(validEvent(base(extra)), false, JSON.stringify(extra));
  // Non-basic event types are rejected with basic: true and accepted without it.
  for (const [event, action] of [["interaction", "button"], ["feedback", "helpful"], ["action_taken", "search_hit"],
    ["host", "linked"], ["host", "result"], ["audio_control", "play"], ["quality", "checked"], ["control", CONTROLS[0]]]) {
    assert.equal(validEvent(base({ event, action, tool: "transcribe" })), false, `${event}/${action}`);
  }
  assert.equal(validEvent(base({ event: "action_taken", action: "search_hit", basic: false })), true);

  // End to end through collect: a stripped event is forwarded without the fields.
  const { forwarded, results } = await submit(t, [
    base({ chars: 5, voice_id: "af_heart", call_id: randomUUID(), intent: undefined }),
    base({ event: "interaction", action: "button" }),
  ]);
  assert.deepEqual(results.map(r => [r.status, r.accepted]), [[202, 1]]);
  assert.equal(forwarded.length, 1);
  for (const k of ["chars", "voice_id", "call_id"]) assert.equal(k in forwarded[0].properties, false, k);

  // A basic card event needs a ticket: a ticketless panel event is refused.
  const panel = base({ surface: "panel", client: "claude" });
  const req = new Request(SITE + "/api/events", { method: "POST", headers: { origin: CARD_ORIGIN, "content-type": "application/json" },
    body: JSON.stringify([panel]) });
  const res = await collect(req, { APP_METRICS: "on", PANEL_ORIGINS: CARD_ORIGIN }, { waitUntil() {} });
  assert.equal(res.status, 400);
});

test("a native test card flushes its signed audit ticket before switching to a personal call", async t => {
  const p = await page(t, {embedded:true});
  const audit = await issueTicket(KEY, Date.now(), "grok", {audit:true, parts:true});
  const normal = await issueTicket(KEY, Date.now(), "grok");
  p.m.acceptPanelTicket(audit);
  assert.equal(p.m.testVoiceParts(), true);
  p.m.opened("voice", "host");
  p.m.acceptPanelTicket(normal);
  assert.equal(p.m.testVoiceParts(), false);
  p.m.opened("transcribe", "host");
  p.flush();
  assert.equal(p.posts[0].body.ticket, audit);
  assert.equal(p.posts.at(-1).body.ticket, normal);
});
