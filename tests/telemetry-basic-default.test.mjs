// Basic diagnostics are on by default on the website and in chat cards with a
// reporting ticket. These tests drive the real src/ui/metrics.js in a fake page
// and the real collector. No request leaves the process: fetch is a recorder.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { SEARCH_PATHS } from "../src/search-paths.js";
import { randomUUID } from "node:crypto";
import { isAuditTraffic, isTestTraffic } from "../scripts/posthog-scope.mjs";
import { collect } from "../src/worker/observability.js";
import { eventSchema, stripUnsafeFields, validEvent } from "../src/worker/event-schema.js";
import { issueTicket } from "../src/worker/panel-ticket.js";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";
import { BASIC_ENTRY, BASIC_ENTRY_EVENTS, BASIC_FIELD_SET, BASIC_EVENTS, BASIC_HOST_ACTIONS, BASIC_LINK, BASIC_LINK_EVENTS,
  BASIC_OFF_KEY } from "../src/telemetry/basic.js";
import { REF_CATS, VIA_LABELS } from "../src/telemetry/vocab.js";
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
  // The server's random call ID, on a card's run start and finish only, and
  // why a card's run has or lacks it (a fixed label, on its start only).
  assert.deepEqual([...BASIC_LINK], ["call_id", "call_link"]);
  assert.deepEqual([...BASIC_LINK_EVENTS], ["run_started", "run_finished"]);
  // How a website visit arrived, on its first page view only.
  assert.deepEqual([...BASIC_ENTRY], ["ref_cat", "via"]);
  assert.deepEqual([...BASIC_ENTRY_EVENTS], ["page_viewed"]);
  assert.deepEqual([...eventSchema.options.ref_cat], REF_CATS);
  assert.deepEqual([...eventSchema.options.via], VIA_LABELS);
  for (const banned of ["err_msg", "voice_id", "chars", "chars_added", "chars_removed", "intent", "matches",
    "return_band", "workflow", "retry_of", "check", "items", "issues", "target", "experiment", "variant", "index", "count",
    "drag", "drag_ms", "requested", "model", "webview", "saveData", "mcp_family"])
    assert.equal(BASIC_FIELD_SET.has(banned), false, banned);
  // Every basic field is one the collector already knows.
  const known = new Set([...Object.keys(eventSchema.options), ...Object.keys(eventSchema.numeric), ...eventSchema.binary,
    "event", "action", "tool", "surface", "edition", "visit", "id", "view_id", "run", "load", "app_build", "call_id"]);
  for (const k of BASIC_FIELD_SET) assert.ok(known.has(k), k);
  assert.ok(LIVE.length >= 11, "the live catalog loads");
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
async function page(t, { embedded = false, origin = embedded ? CARD_ORIGIN : SITE, webdriver = false, gpc, dnt,
  local = storage(), session = storage(), referrer, search = "", pathname = "/", hash = "", info } = {}) {
  const posts = [];
  const window = new EventTarget();
  // The address bar: replaceState rewrites it, as a browser would.
  const addresses = [];
  const location = { search, pathname, hash, origin, hostname: new URL(origin).hostname, protocol: "https:" };
  const history = { state: null, replaceState(state, _title, url) {
    const next = new URL(url, SITE);
    addresses.push(url);
    Object.assign(location, { pathname: next.pathname, search: next.search, hash: next.hash });
  } };
  const globals = {
    self: { crossOriginIsolated: true, Worker() {} },
    window,
    innerWidth: 390,
    localStorage: local,
    sessionStorage: session,
    location,
    history,
    navigator: { webdriver, userAgent: UA, hardwareConcurrency: 6, deviceMemory: 4, maxTouchPoints: 5, onLine: true, gpu: {},
      ...(gpc !== undefined && { globalPrivacyControl: gpc }), ...(dnt !== undefined && { doNotTrack: dnt }) },
    fetch: async (url, init) => {
      const body = JSON.parse(init.body);
      posts.push({ url, body, events: Array.isArray(body) ? body : body.events });
      return new Response(null, { status: 202 });
    },
  };
  if (embedded) globals.document = { createElement: element, getElementById: () => null, querySelectorAll: () => [], body: element("body"),
    referrer: referrer ?? "" };
  else if (info) globals.document = Object.assign(new EventTarget(), { querySelector: () => null, querySelectorAll: () => [] });
  else if (referrer !== undefined) globals.document = { referrer };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => (old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]));
  }
  const m = await import(info ?? `../src/ui/metrics.js?basic=${++instance}`);
  if (!info) m.startMetrics(embedded ? "panel" : "app", embedded);
  const flush = () => window.dispatchEvent(new Event("pagehide"));
  const events = () => { flush(); return posts.flatMap(p => p.events); };
  return { m, posts, local, session, window, events, flush, location, addresses };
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
async function submit(t, events, { ticket, release } = {}) {
  const forwarded = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("posthog")) forwarded.push(...JSON.parse(init.body).batch);
    return new Response();
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const env = { APP_METRICS: "on", MCP_SESSION_KEY: KEY, POSTHOG_PROJECT_TOKEN: "synthetic", POSTHOG_REGION: "us",
    ...(release && { RELEASE_SHA: release, EVENT_LIMIT: { limit: async () => ({ success: true }) } }) };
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

test("basic reports keep timing and gap counts without detailed counts or nested values", async t => {
  const { m, events } = await page(t);
  m.opened("voice", "route");
  m.begin("voice", "script")("ready", {
    words: 27, items: 1, issues: 0, chars: 70, count: 8, index: 1,
    load_ms: 40, gaps: 2, gap_ms: 900, gap_max_ms: 600, audio_s: { value: 23 }, stalls: [1],
  });
  const end = events().find(e => e.event === "run_finished");
  assert.ok(end.basic && validEvent(end));
  assert.deepEqual([end.load_ms, end.gaps, end.gap_ms, end.gap_max_ms], [40, 2, 900, 600]);
  for (const field of ["words", "items", "issues", "chars", "count", "index", "audio_s", "stalls"])
    assert.equal(Object.hasOwn(end, field), false, field);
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
// call_id is basic only when a tool result bound it to the run (see the call
// link tests below). A caller's own UUID, as here, never goes out.
const DETAILED_ONLY = ["err_msg", "call_id", "voice_id", "chars", "chars_added", "chars_removed", "control", "interaction",
  "intent", "query", "words", "matches", "workflow", "retry_of", "return_band", "drag", "index", "count", "webview"];

for (const surface of ["card", "web"]) {
  test(`basic ${surface}: content canaries in any field never reach the queue or the collector's output`, async t => {
    const p = surface === "card" ? await card(t, "cutout") : await page(t);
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
    m.inputGiven("cutout", CANARY);
    m.firstValue("cutout", CANARY, data);
    m.inputGiven("cutout", "paste");
    m.firstValue("cutout", "first_result", { ...data, warm: true });
    m.metric("run_finished", "ready", { ...data, tool: "voice", gaps: 2, gap_ms: 900, gap_max_ms: 600 });
    m.outcome("export", "cutout")("browser_started", data);
    const finish = m.begin("cutout", "paste", data);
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

test("Global Privacy Control or Do Not Track: no basic diagnostics even on a retry", async t => {
  for (const signal of [{ gpc: true }, { dnt: "1" }]) {
    for (const id of LIVE) await t.test(id + (signal.gpc ? " GPC" : " DNT"), async t => {
      function retry({ m, events, session }) {
        const error = new TypeError("Failed to fetch");
        const finish = m.begin(id, "sample");
        m.reportError("model_fetch", error);
        finish("failed", {}, error);
        m.begin(id, "sample", { retry: true })("ready");
        assert.deepEqual(events(), []);
        assert.equal(m.diagnosticSummary().reporting, "off");
        assert.equal(session.data.size, 0, "no visit ID is stored");
      }
      retry(await card(t, id, signal));
      const web = await page(t, signal);
      web.m.opened(id, "route");
      retry(web);
    });
  }
});

test("the website off switch stops sending at once and clears the visit ID", async t => {
  const { m, events, local, session, window, posts } = await page(t);
  m.opened("clean-audio", "route");
  assert.equal(m.diagnosticSummary().reporting, "basic");
  assert.equal(session.data.size, 1);
  m.metric("lifecycle", "hidden"); // queued, not yet flushed
  // The privacy page stores a plain flag; another tab hears it through storage.
  local.setItem(BASIC_OFF_KEY, "off");
  window.dispatchEvent(Object.assign(new Event("storage"), { key: BASIC_OFF_KEY }));
  assert.equal(session.data.size, 0, "visit ID cleared");
  assert.equal(m.diagnosticSummary().reporting, "off");
  m.begin("clean-audio", "file")("ready");
  m.reportError("run", new Error("x"));
  const sent = events();
  assert.deepEqual(sent.filter(e => e.event !== "page_viewed"), [], "nothing after the switch, not even queued events");
  assert.deepEqual([...local.data.entries()], [[BASIC_OFF_KEY, "off"]], "only a plain off flag, no ID");
  const before = posts.length;

  // A fresh page in this browser stays off.
  const again = await page(t, { local });
  again.m.opened("clean-audio", "route");
  assert.deepEqual(again.events(), []);
  assert.equal(posts.length, before);

  // Detailed opt-in stays separate and still works; it clears the off flag on the privacy page.
  local.removeItem(BASIC_OFF_KEY);
  local.setItem("td-metrics-v1", "on");
  const detailed = await page(t, { local });
  detailed.m.opened("clean-audio", "route");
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

// ---- Basic call link: the server's random call ID on a card's run. ----

// A card whose host result carried a server call ID, bound before the ticket
// arrives, in the order src/ui/host-input.js uses.
async function boundCard(t, id, call, opts) {
  const p = await page(t, { ...opts, embedded: true });
  p.m.opened("voice", "route");
  p.m.connected("Claude", {});
  p.m.opened(id, "host");
  p.m.bindCall(id, call, false);
  p.ticket = await issueTicket(KEY, Date.now(), "claude");
  p.m.acceptPanelTicket(p.ticket);
  return p;
}
const linked = sent => sent.filter(e => "call_id" in e);

test("basic card: the bound server call ID rides on the run's start and finish only", async t => {
  const call = randomUUID();
  const p = await boundCard(t, "cutout", call);
  assert.equal(p.m.diagnosticSummary().reporting, "basic");
  // A caller's own call_id on a run is never the server's.
  const first = p.m.begin("cutout", "file", { call_id: randomUUID() });
  p.m.outcome("export", "cutout")("browser_started", { call_id: call });
  p.m.metric("host", "connected", { call_id: call });
  first("ready");
  // A finish that overrides it with another UUID goes out without one.
  p.m.begin("cutout", "file")("ready", { call_id: call });
  p.m.metric("run_started", "file", { run: randomUUID(), call_id: call });
  const sent = p.events();
  const runs = sent.filter(e => e.event === "run_started");
  assert.deepEqual(linked(sent).map(e => [e.event, e.run, e.call_id]),
    [["run_started", runs[0].run, call], ["run_finished", runs[0].run, call]]);
  const { forwarded, results } = await submit(t, sent, { ticket: p.ticket });
  assert.ok(results.every(r => r.status === 202 && r.accepted === r.sent), JSON.stringify(results));
  assert.deepEqual(forwarded.filter(r => r.properties.call_id).map(r => [r.event, r.properties.call_id, r.properties.basic]),
    [["td_run_started", call, true], ["td_run_finished", call, true]]);
});

test("basic card: only a UUID is bound, and only on a card", async t => {
  for (const bad of ["Avery Quill", "0F8B2C4E-1D2A-4B3C-8D4E-5F6A7B8C9D0E", "0f8b2c4e-1d2a-1b3c-8d4e-5f6a7b8c9d0e", 42, undefined]) {
    const p = await boundCard(t, "cutout", bad);
    p.m.begin("cutout", "file")("ready");
    assert.deepEqual(linked(p.events()), [], String(bad));
  }
  const w = await page(t);
  w.m.opened("cutout", "route");
  w.m.bindCall("cutout", randomUUID(), false);
  w.m.begin("cutout", "file")("ready");
  assert.deepEqual(linked(w.events()), [], "the website never binds a call");
});

test("basic card: GPC, DNT or Card diagnostics off send no call ID", async t => {
  for (const signal of [{ gpc: true }, { dnt: "1" }]) {
    const p = await boundCard(t, "cutout", randomUUID(), signal);
    p.m.begin("cutout", "file")("ready");
    assert.deepEqual(p.events(), [], JSON.stringify(signal));
  }
  // Off before the result: nothing is bound or sent.
  const p = await page(t, { embedded: true });
  p.m.opened("cutout", "host");
  p.ticket = await issueTicket(KEY, Date.now(), "claude");
  p.m.acceptPanelTicket(p.ticket);
  const button = () => p.m.diagnosticSummary().reporting;
  assert.equal(button(), "basic");
  const toggle = globalThis.document.body.children[0].children.find(c => typeof c?.onclick === "function");
  toggle.onclick();
  assert.equal(button(), "off");
  p.m.bindCall("cutout", randomUUID(), false);
  const before = p.events().length;
  p.m.begin("cutout", "file")("ready");
  assert.equal(p.events().length, before, "nothing while off");
  // Turned back on: the result bound while off stays unlinked.
  toggle.onclick();
  assert.equal(button(), "basic");
  p.m.begin("cutout", "file")("ready");
  const sent = p.events();
  assert.ok(sent.some(e => e.event === "run_started"));
  assert.deepEqual(linked(sent), []);
  // A new result after turning back on links its own run.
  const call = randomUUID();
  p.m.bindCall("cutout", call, false);
  p.m.begin("cutout", "file")("ready");
  assert.deepEqual(linked(p.events()).map(e => e.call_id), [call, call]);
});

test("card diagnostics stay off across expiry, reconnect and renewal without touching web storage", async t => {
  let now = 1_766_000_000_000;
  t.mock.method(Date, "now", () => now);
  const accesses = [];
  const blocked = new Proxy({}, {
    get(_, key) { accesses.push(key); throw new Error("Storage unavailable"); },
    set(_, key) { accesses.push(key); return false; },
  });
  const p = await card(t, "cutout", { local: blocked, session: blocked });
  const { body } = document;
  document.getElementById = id => body.children.find(child => child.id === id);
  const details = document.getElementById("td-panel-diagnostics");
  const toggle = details.children.find(child => typeof child?.onclick === "function");
  toggle.onclick();
  assert.equal(p.m.diagnosticSummary().reporting, "off");
  const before = p.posts.length;

  now += 30 * 60 * 1000;
  document.querySelector = selector => selector === 'meta[name="td-panel-ticket"]' ? { content: p.ticket } : null;
  p.m.acceptPanelTicket(p.ticket);
  p.m.connected("Claude", {});
  const fresh = await issueTicket(KEY, now, "claude");
  p.m.acceptPanelTicket(fresh);
  p.m.acceptPanelTicket(p.ticket);
  assert.equal(p.m.diagnosticSummary().reporting, "off");
  p.m.begin("cutout", "file")("ready");
  p.flush();
  assert.equal(p.posts.length, before);

  toggle.onclick();
  p.m.begin("cutout", "file")("ready");
  p.flush();
  const resumed = p.posts.slice(before);
  assert.ok(resumed.some(post => post.events.some(e => e.event === "run_started")));
  assert.ok(resumed.every(post => post.body.ticket === fresh));
  assert.deepEqual(accesses, []);
});

test("the collector keeps a basic call_id only as a UUID on a card's run start or finish", () => {
  const call = randomUUID();
  const base = extra => ({ tool: "cutout", surface: "panel", client: "claude", edition: "full", visit: randomUUID(),
    id: randomUUID(), basic: true, event: "run_started", action: "file", run: randomUUID(), call_id: call, ...extra });
  for (const event of ["run_started", "run_finished"]) {
    const e = stripUnsafeFields(base({ event, action: event === "run_started" ? "file" : "ready" }));
    assert.equal(e.call_id, call, event);
    assert.equal(validEvent(e), true, event);
  }
  for (const extra of [
    { surface: "web", client: undefined },
    { event: "host", action: "connected" },
    { event: "export", action: "browser_started" },
    { event: "tool_opened", action: "host" },
    { call_id: "Avery Quill" },
    { call_id: call.toUpperCase() },
    { call_id: 7 },
  ]) {
    const raw = base(extra);
    if (raw.client === undefined) delete raw.client;
    // Without stripping, validEvent refuses it; stripping removes only the call ID.
    assert.equal(validEvent({ ...raw }), false, JSON.stringify(extra));
    const e = stripUnsafeFields(raw);
    assert.equal("call_id" in e, false, JSON.stringify(extra));
    assert.equal(validEvent(e), true, JSON.stringify(extra));
  }
});

// ---- How a website visit arrived: ref_cat and via on the first page view. ----

const entryOf = sent => sent.filter(e => "ref_cat" in e || "via" in e);
// Host names and addresses that must never leave the page.
const ADDRESS_RE = /google|glama\.ai|chatgpt|github\.com|duckduckgo|npmjs|example\.test|avery|quill|secret|search\?|https?:|@/i;

test("basic website: the first page view carries a referrer category and an allowed via label, nothing else", async t => {
  const cases = [
    // [referrer, search, ref_cat, via]
    [undefined, "", "direct", undefined],
    ["", "?via=glama", "direct", "glama"],
    ["https://www.google.com/search?q=Avery+Quill+secret+notes", "", "search", undefined],
    ["https://glama.ai/mcp/servers/some-listing?ref=secret", "?via=glama&td_debug=0", "mcp_dir", "glama"],
    ["https://chatgpt.com/c/0f8b2c4e-secret", "?VIA=npm", "ai_chat", undefined],
    ["https://github.com/example/awesome-list#readme", "?via=awesome_mcp", "github", "awesome_mcp"],
    ["https://tooldrawer.app/tools", "", "internal", undefined],
    ["https://private-cedar-kq7x.example.test/Avery/notes.txt?q=secret", "?via=avery.quill%40example.test", "other", undefined],
    ["https://example.test/", "?via=someone-elses-site", "other", undefined],
    ["not a url with Avery Quill", "?via=Glama", "other", "glama"],
  ];
  for (const [referrer, search, ref_cat, via] of cases) {
    await t.test(`${ref_cat} ${search || "(no via)"}`, async t => {
      const p = await page(t, { referrer, search, pathname: "/voice", hash: "#start" });
      p.m.opened("voice", "route");
      p.m.begin("voice", "file")("ready");
      const sent = p.events();
      const entry = entryOf(sent);
      assert.deepEqual(entry.map(e => e.event), ["page_viewed"], "only the first page view");
      assert.equal(entry[0].ref_cat, ref_cat);
      assert.equal(entry[0].via, via);
      assert.ok(sent.every(e => isBasic(e) && validEvent({ ...e })), JSON.stringify(sent));
      assert.doesNotMatch(JSON.stringify(sent), ADDRESS_RE);
      // via never stays in the address bar; everything else does.
      assert.doesNotMatch(p.location.search, /via=/i);
      assert.equal(p.location.pathname, "/voice");
      assert.equal(p.location.hash, "#start");
      if (search.includes("td_debug=0")) assert.equal(p.location.search, "?td_debug=0");
      // The collector forwards both labels and nothing derived from the address.
      const { forwarded, results } = await submit(t, sent);
      for (const r of results) assert.deepEqual([r.status, r.accepted], [202, r.sent]);
      const viewed = forwarded.find(r => r.event === "td_page_viewed");
      assert.equal(viewed.properties.ref_cat, ref_cat);
      assert.equal(viewed.properties.via, via);
      assert.doesNotMatch(JSON.stringify(forwarded), ADDRESS_RE);
    });
  }
});

test("basic website: a resumed visit says nothing about how it arrived", async t => {
  const session = storage();
  const first = await page(t, { session, referrer: "https://duckduckgo.com/", search: "?via=hn" });
  assert.deepEqual(entryOf(first.events()).map(e => [e.ref_cat, e.via]), [["search", "hn"]]);
  // Same tab, same 30-minute visit: a reload or a later page.
  const again = await page(t, { session, referrer: "https://news.ycombinator.com/item?id=1", search: "?via=reddit" });
  const sent = again.events();
  assert.equal(sent[0].event, "page_viewed");
  assert.equal(sent[0].visit, first.events()[0].visit, "the same visit");
  assert.deepEqual(entryOf(sent), []);
  assert.doesNotMatch(again.location.search, /via=/, "via still leaves the address bar");
});

test("GPC, DNT or the off switch: nothing about the visit is sent, and via still leaves the address", async t => {
  for (const opts of [{ gpc: true }, { dnt: "1" }, { local: Object.assign(storage(), {}) }]) {
    if (opts.local) opts.local.setItem(BASIC_OFF_KEY, "off");
    const p = await page(t, { ...opts, referrer: "https://www.bing.com/search?q=Avery", search: "?via=glama&x=1" });
    p.m.opened("voice", "route");
    assert.deepEqual(p.events(), [], JSON.stringify(Object.keys(opts)));
    assert.equal(p.location.search, "?x=1");
    assert.equal(p.session.data.size, 0, "no visit ID is stored");
  }
});

test("detailed website reports carry the same two labels, and cards never do", async t => {
  const local = storage();
  local.setItem("td-metrics-v1", "on");
  const detailed = await page(t, { local, referrer: "https://www.npmjs.com/package/tooldrawer", search: "?via=npm" });
  const rows = detailed.events();
  assert.equal(rows[0].basic, undefined);
  assert.deepEqual(entryOf(rows).map(e => [e.event, e.ref_cat, e.via]), [["page_viewed", "npm", "npm"]]);
  assert.ok(validEvent({ ...rows[0] }));

  const c = await card(t, "voice", { referrer: "https://claude.ai/chat/secret" });
  c.m.metric("page_viewed", "panel", { ref_cat: "ai_chat", via: "glama" });
  assert.deepEqual(entryOf(c.events()), [], "a card has no entry labels");
});

test("the collector keeps ref_cat and via only as listed labels on a website page view", () => {
  const base = extra => ({ tool: "home", surface: "web", edition: "full", visit: randomUUID(), id: randomUUID(),
    basic: true, event: "page_viewed", action: "home", ref_cat: "search", via: "glama", ...extra });
  assert.equal(validEvent(base()), true);
  for (const value of REF_CATS) assert.equal(validEvent(base({ ref_cat: value })), true, value);
  for (const value of VIA_LABELS) assert.equal(validEvent(base({ via: value })), true, value);
  // Anything outside the lists is refused outright.
  for (const extra of [{ ref_cat: "www.google.com" }, { ref_cat: "https://glama.ai/x" }, { via: "avery.quill@example.test" },
    { via: "Glama" }, { via: "someone-elses-site" }, { ref_cat: 3 }])
    assert.equal(validEvent(base(extra)), false, JSON.stringify(extra));
  // On any other event or on a card, basic strips both and detailed is refused.
  for (const extra of [{ event: "tool_opened", action: "route", tool: "voice" }, { surface: "panel", client: "claude", action: "panel" }]) {
    const raw = base(extra);
    assert.equal(validEvent({ ...raw }), false, JSON.stringify(extra));
    assert.equal(validEvent({ ...raw, basic: undefined }), false, JSON.stringify(extra));
    const e = stripUnsafeFields(raw);
    assert.equal("ref_cat" in e || "via" in e, false);
    assert.equal(validEvent(e), true, JSON.stringify(extra));
  }
});

test("production automation marks the first batch without a probe URL", async t => {
  const p = await page(t, { webdriver: true });
  const rows = p.events();
  assert.ok(rows.length);
  assert.ok(rows.every(e => e.probe === "audit" && !e.qa_run));
  // Browser tests on a local copy still see what an unmarked visit sends.
  const local = (await page(t, { webdriver: true, origin: "http://localhost:8787" })).events();
  assert.ok(local.length);
  assert.ok(local.every(e => !e.probe));
});

test("an explicit audit survives unavailable session storage", async t => {
  const p = await page(t, { search: "?td_probe=audit&td_qa_run=abc1234567", session: null });
  const rows = p.events();
  assert.ok(rows.length);
  assert.ok(rows.every(e => e.probe === "audit" && e.qa_run === "abc1234567"));
});

test("a blocked local store cannot prevent marking or clearing the tab for later pages", async t => {
  const session = storage();
  const marked = await page(t, { session, local: null, search: "?td_probe=audit&td_qa_run=abc1234567" });
  assert.deepEqual(marked.events(), [], "unavailable consent storage keeps reporting off");
  const next = (await page(t, { session })).events();
  assert.ok(next.length && next.every(e => e.probe === "audit" && e.qa_run === "abc1234567"));
  const cleared = await page(t, { session, local: null, search: "?td_probe=0" });
  assert.deepEqual(cleared.events(), []);
  assert.equal(session.getItem("td-probe"), null);
  assert.equal(session.getItem("td-qa-run"), null);
});

test("a failed debug write cannot hide a tab audit or let a bare URL replace its run", async t => {
  const session = storage(), local = storage();
  session.setItem("td-probe", "audit");
  session.setItem("td-qa-run", "abc1234567");
  local.setItem = () => { throw new Error("quota"); };
  const rows = (await page(t, { session, local, search: "?td_debug=1&td_qa_run=other12345" })).events();
  assert.ok(rows.length && rows.every(e => e.probe === "audit" && e.qa_run === "abc1234567"));
});

test("automation by itself cannot authorize a QA run from the URL", async t => {
  const rows = (await page(t, { webdriver: true, search: "?td_qa_run=other12345" })).events();
  assert.ok(rows.length && rows.every(e => e.probe === "audit" && !e.qa_run));
});

test("search entry and result stay out of adoption even when storing the debug flag fails", async t => {
  for (const [flag, excluded, audit] of [["td_debug=1", true, false],
    ["td_probe=audit&td_qa_run=a1b2c3d4e5", true, true], ["td_debug=0", false, false]]) {
    await t.test(flag, async t => {
      const local = storage();
      local.setItem = () => { throw new Error("quota"); };
      const p = await page(t, { local, referrer: "https://www.google.com/search?q=canary-notes",
        search: "?" + flag + "&via=canary-notes.pdf", pathname: "/voice" });
      p.m.opened("voice", "route");
      p.m.begin("voice", "script")("ready");
      const sent = p.events();
      const { forwarded } = await submit(t, sent, { release: "abc1234" });
      assert.equal(forwarded.length, sent.length);
      assert.ok(forwarded.some(r => r.event === "td_page_viewed" && r.properties.ref_cat === "search"));
      assert.ok(forwarded.some(r => r.event === "td_run_finished" && r.properties.action === "ready"));
      assert.doesNotMatch(JSON.stringify([sent, forwarded]), /canary|google\.com|notes\.pdf/);
      for (const { properties } of forwarded) {
        assert.equal(isTestTraffic(properties), excluded);
        assert.equal(isAuditTraffic(properties), audit);
        assert.equal(properties.qa_run, audit ? "a1b2c3d4e5" : undefined);
      }
    });
  }
});

test("audit tool and guide links keep their run in a fresh tab", async t => {
  const run = "abc1234567";
  const p = await page(t, { search: "?td_probe=audit&td_qa_run=" + run });
  function activate(path, type) {
    const link = new URL(path, SITE);
    const event = new Event(type);
    Object.defineProperty(event, "target", { value: { closest: () => link } });
    p.window.dispatchEvent(event);
    return link;
  }
  for (const [path, type] of [["/local-subtitles", "click"], ["/clean-audio", "auxclick"], ["/tools", "contextmenu"]]) {
    const link = activate(path + "?via=github#example", type);
    assert.equal(link.searchParams.get("td_probe"), "audit");
    assert.equal(link.searchParams.get("td_qa_run"), run);
    assert.equal(link.searchParams.get("via"), "github");
    assert.equal(link.hash, "#example");
  }
  for (const path of ["/privacy", "/voice?td_probe=0", "https://example.org/voice"])
    assert.equal(activate(path, "click").href, new URL(path, SITE).href);
  p.flush();
  const tab = await page(t, { search: activate("/local-subtitles", "click").search });
  const sent = tab.events();
  assert.ok(sent.length && sent.every(e => e.probe === "audit" && e.qa_run === run));
});

for (const reset of [true, false]) test("ignored storage writes respect audit reset = " + reset, async t => {
  const session = storage();
  session.setItem("td-probe", "audit");
  session.setItem("td-qa-run", "abc1234567");
  session.setItem = session.removeItem = () => {};
  const search = reset ? "?td_probe=0" : "?td_probe=audit&td_qa_run=xyz1234567";
  const p = await page(t, { session, search });
  const sent = p.events();
  assert.ok(sent.length);
  for (const e of sent) {
    assert.equal(e.probe, reset ? undefined : "audit");
    assert.equal(e.qa_run, reset ? undefined : "xyz1234567");
  }
});

for (const off of [false, true]) test("expired first ticket keeps the outcome choice through renewal, off = " + off, async t => {
  const p = await page(t, { embedded: true });
  p.m.acceptPanelTicket(await issueTicket(KEY, Date.now() - 1800001, "claude"));
  const details = document.body.children.find(c => c.id === "td-panel-diagnostics");
  assert.ok(details);
  const toggle = details.children.find(c => typeof c?.onclick === "function");
  assert.equal(toggle.textContent, "Turn off diagnostics");
  const { setOutcomeSink, cancelOutcomes } = await import("../src/ui/run-outcome.js");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const outcomes = [];
  cancelOutcomes();
  setOutcomeSink(o => outcomes.push(o), { isTool: () => true });
  t.after(() => { cancelOutcomes(); setOutcomeSink(null); });
  if (off) toggle.onclick();
  p.m.begin("voice", "script")("ready");
  t.mock.timers.tick(300);
  assert.equal(outcomes.length, off ? 0 : 1);
  assert.deepEqual(p.events(), []);
  p.m.connected("Claude", {});
  p.m.acceptPanelTicket(await issueTicket(KEY, Date.now(), "claude"));
  p.m.begin("voice", "script")("ready");
  assert.equal(p.m.diagnosticSummary().reporting, off ? "off" : "basic");
  assert.equal(p.events().some(e => e.event === "run_started"), !off);
});

test("detailed feedback becomes unavailable at ticket expiry", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const p = await card(t, "voice");
  const settings = element("section");
  p.m.offerPanelMetrics(settings);
  const box = settings.children[0].children[0];
  box.checked = true;
  box.onchange();
  p.m.begin("voice", "script")("ready");
  assert.equal(p.m.canGiveFeedback("voice"), true);
  now += 1800000;
  assert.equal(p.m.canGiveFeedback("voice"), false);
  p.m.begin("voice", "script", { retry: true })("ready");
  assert.equal(p.m.canGiveFeedback("voice"), false);
  assert.equal(p.m.reporting(), true);
});

test("replayed expired audit tickets never downgrade detailed reports to unsigned requests", async t => {
  const p = await page(t, { embedded: true });
  const audit = { audit: true, run: "abc1234567" };
  const expired = await issueTicket(KEY, Date.now() - 1800001, "claude", audit);
  p.m.acceptPanelTicket(expired);
  p.m.acceptPanelTicket(expired);
  const settings = element("section");
  p.m.offerPanelMetrics(settings);
  const box = settings.children[0].children[0];
  box.checked = true;
  box.onchange();
  p.m.begin("voice", "script")("ready");
  p.flush();
  assert.equal(p.posts.length, 0);

  const fresh = await issueTicket(KEY, Date.now(), "claude", audit);
  p.m.acceptPanelTicket(fresh);
  p.m.begin("voice", "script")("ready");
  p.flush();
  assert.ok(p.posts.some(post => post.events.some(e => e.event === "run_started")));
  assert.ok(p.posts.every(post => post.body.ticket === fresh));
});

const generated = new URL("../src/worker/html.generated.js", import.meta.url);
test("built information pages keep guide audit links and their own detailed controls", {
  skip: !existsSync(generated) && "run npm run build:ui first",
}, async t => {
  const { STATIC_ASSETS } = await import(generated);
  const info = new URL("../public" + STATIC_ASSETS["/info.js"].file, import.meta.url);
  const local = storage();
  local.setItem("td-metrics-v1", "on");
  const p = await page(t, { info, local, pathname: "/tools", search: "?td_probe=audit&td_qa_run=abc1234567" });
  for (const path of Object.keys(SEARCH_PATHS)) {
    const link = new URL(path, SITE);
    const event = new Event("click");
    Object.defineProperty(event, "target", { value: { closest: () => link } });
    p.window.dispatchEvent(event);
    assert.equal(link.searchParams.get("td_probe"), "audit", path);
    assert.equal(link.searchParams.get("td_qa_run"), "abc1234567", path);
  }
  const controls = ["atelier.featured_tool", "extras.sound", "diagnostics.copy_report", "diagnostics.clear"];
  for (const id of [...controls, "voice.play", "unknown.control"]) p.m.control(id);
  const sent = p.events();
  assert.deepEqual(sent.filter(e => e.event === "control").map(e => e.action), controls);
  assert.ok(sent.every(e => e.probe === "audit" && e.qa_run === "abc1234567"));
});
