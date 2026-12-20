// The privacy canary: no content leaves in telemetry, through any field, now
// or later. Canary content (a sentence, a filename, a link, an email, a long
// error message, a JSON-RPC argument value and a raw client name with spaces)
// goes in through every entry point: client metric calls given content by
// mistake, thrown errors, the chat card's host payloads, MCP tool calls,
// initialize, headers, query strings, collector bodies and the CLI's local
// events. Every outbound body is captured with fakes: what the page sends to
// the Worker, PostHog batches, Sentry envelopes, Analytics Engine data points
// and the Worker's own log lines. None may hold a canary or a fragment of one,
// at basic or at detailed level. Detailed `err_msg` is the one documented
// exception: a bounded message that scrubMessage has cleaned, so the canary
// must be gone from it too.
//
// Coverage is driven by the schema, not by a hand list: every field the
// collector accepts (schemaFields()), every event type and action, every MCP
// tool the Worker lists and every argument key it declares. The new-field
// guard fails when the collector gains a field of an unknown kind, or when any
// sink carries a property no class below covers (label, number, flag, bounded
// enum, id and a few fixed shapes), so a future field cannot slip in
// unclassified. See docs/telemetry.md (Rules, Validation and limits).
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import worker from "../src/worker/index.js";
import { audioControls, eventSchema, forward, observeServerError, schemaFields, stripUnsafeFields, validEvent } from "../src/worker/observability.js";
import { issueTicket } from "../src/worker/panel-ticket.js";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";
import { ERROR_NAMES, ERROR_STAGES, FALLBACK_REASONS, isScrubbedMessage, scrubMessage } from "../src/telemetry/vocab.js";
import { BASIC_FIELD_SET, BASIC_HOST_ACTIONS, basicEvent } from "../src/telemetry/basic.js";
import { CONTROLS } from "../src/telemetry/controls/index.js";
import { validQaRun } from "../src/telemetry/qa-run.js";
import { LOCAL_EVENT_MAX_BYTES } from "../src/worker/local-events.js";

// ---- Canaries. Fictional people, example domains, made-up words. ----

const CANARY = {
  sentence: "Marisol Quenby signed the Vexmoor lease on Thursday",
  file: "canary-7f3a.pdf",
  url: "https://example.com/canary?q=vexmoor-lease",
  email: "canary@example.com",
  long: 'Upload stalled: "Marisol Quenby lease notes" from /Users/marisol/Documents/canary-7f3a.pdf via ' +
    "https://example.com/canary?q=vexmoor for canary@example.com, then " +
    "the reader stopped before the end of the stream and retried with a smaller chunk size; ".repeat(6),
  rpc: "quindle-rpc-argument-zephyrine",
  client: "Vexmoor Desk Client 4.2 for Marisol Quenby",
};
const CANARIES = Object.values(CANARY);
// Any of these in an outbound body is a leak. Made-up words only, so a random
// ID or a release hash can never match by chance.
const FRAGMENTS = ["canary", "marisol", "quenby", "vexmoor", "quindle", "zephyrine", "example.com", "7f3a.pdf", "thursday",
  "203.0.113.77"];
const IP = "203.0.113.77";
// Thrown messages a person's content could reach, in the forms scrubMessage
// removes: links, emails, filenames, paths and quoted text.
const THROWN = [
  "Failed to fetch " + CANARY.url,
  "Sent to " + CANARY.email + " failed",
  "Could not decode " + CANARY.file,
  'JSON Parse error: Unexpected identifier "' + CANARY.sentence + '"',
  "Unknown client “" + CANARY.client + "”",
  "Bad argument '" + CANARY.rpc + "'",
  CANARY.long,
];

const SITE = "https://tooldrawer.app";
const CARD_ORIGIN = "https://0123456789abcdef0123456789abcdef.claudemcpcontent.com";
const KEY = randomUUID() + randomUUID();
const DSN = "https://" + "a".repeat(32) + "@o42.ingest.us.sentry.io/101";
const RELEASE = "abc123def456";
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1";
const LIVE = TOOLS_CATALOG.filter((t) => t.status === "live").map((t) => t.id);
const TOOL_IDS = new Set(["home", ...LIVE]);
const ALL_ACTIONS = new Set([...Object.values(eventSchema.actions).flat(), ...CONTROLS]);
const LABEL = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// ---- Where coverage is counted, for the summary at the end. ----

const COVERAGE = { entry: new Map(), keys: new Map() };
const entry = (name, n = 1) => COVERAGE.entry.set(name, (COVERAGE.entry.get(name) || 0) + n);
const seen = (sink, key) => {
  if (!COVERAGE.keys.has(sink)) COVERAGE.keys.set(sink, new Set());
  COVERAGE.keys.get(sink).add(key);
};

// ---- Sinks: every outbound body, captured. ----

function sinks(t) {
  const s = { posthog: [], sentry: [], ae: [], logs: [], other: [], page: [], mode: {} };
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const url = String(input?.url ?? input);
    const body = typeof init?.body === "string" ? init.body : "";
    if (url === "/api/events" || url.startsWith(SITE + "/api/")) {
      // What a page in the fake browser sends to the Worker.
      s.page.push({ url, init: { ...init } });
      return new Response(null, { status: 202 });
    }
    if (url.includes(".posthog.com")) {
      s.posthog.push(body);
      if (s.mode.posthog === "throw") throw new TypeError("connect failed for " + CANARY.long);
      if (s.mode.posthog === "500") return new Response(CANARY.sentence, { status: 500 });
    } else if (url.includes(".sentry.io")) {
      s.sentry.push(body);
    } else {
      // A tool's own lookup (a YouTube caption request), not telemetry.
      s.other.push(url);
      if (s.mode.other === "throw") throw new TypeError("Failed to fetch " + CANARY.url + " for " + CANARY.email);
    }
    return new Response("{}");
  });
  for (const level of ["log", "info", "warn", "error", "debug"])
    t.mock.method(console, level, (...args) => s.logs.push(args.map(String).join(" ")));
  s.usage = { writeDataPoint: (p) => s.ae.push(JSON.parse(JSON.stringify(p))) };
  return s;
}

const limiter = { limit: async () => ({ success: true }) };
function workerEnv(s, extra = {}) {
  return {
    APP_METRICS: "on", MCP_METRICS: "on", MCP_POSTHOG: "on", MCP_USAGE: s.usage, POSTHOG_PROJECT_TOKEN: "phc_synthetic",
    POSTHOG_REGION: "us", SENTRY_DSN: DSN, MCP_SESSION_KEY: KEY, RELEASE_SHA: RELEASE, EVENT_LIMIT: limiter,
    EVENT_IP_LIMIT: limiter, PANEL_ORIGINS: CARD_ORIGIN, ...extra,
  };
}

async function hit(env, path, init = {}) {
  const jobs = [];
  const res = await worker.fetch(new Request(SITE + path, init), env, { waitUntil: (p) => jobs.push(p) });
  await res.arrayBuffer().catch(() => {});
  await Promise.all(jobs);
  return res;
}

// A controllable clock, so per-minute summaries and throttles can flush.
function clock(t) {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  return { advance: (ms) => { now += ms; } };
}

// Content-bearing request headers a browser or client may send.
const noisyHeaders = (extra = {}) => ({
  "CF-Connecting-IP": IP, cookie: "td_note=" + encodeURIComponent(CANARY.sentence), referer: CANARY.url,
  "user-agent": CANARY.client, "x-forwarded-for": IP, ...extra,
});

// ---- Leak scan and the new-field guard. ----

// A value shaped exactly like a fixed label (one lowercase hyphenated word,
// like CANARY.rpc) passes the page's shape rule, so it can reach the Worker,
// which refuses it: the collector checks every enum, number and ID. Every
// other canary must not even leave the page.
const LABEL_SHAPED = new Set(["quindle", "zephyrine"]);
function assertClean(where, texts, { page = false } = {}) {
  for (const text of texts) {
    const lower = String(text).toLowerCase();
    if (page) {
      // The label-shaped canary may appear only whole, as a JSON string value.
      const rest = String(text).replaceAll('"' + CANARY.rpc + '"', '""');
      assert.ok(!rest.toLowerCase().includes("quindle"), `${where}: label-shaped canary leaked in another form`);
    }
    for (const f of FRAGMENTS) {
      if (page && LABEL_SHAPED.has(f)) continue;
      const i = lower.indexOf(f);
      assert.equal(i, -1, `${where}: canary fragment "${f}" leaked: …${String(text).slice(Math.max(0, i - 80), i + 80)}…`);
    }
    for (const c of CANARIES) assert.ok((page && c === CANARY.rpc) || !String(text).includes(c), `${where}: canary leaked`);
  }
}

// "unknown" is the tool name the Worker reports for a name it does not list.
const STATIC = new Set(["posthog_mcp_analytics", "unknown"]);
const BANDS = new Set(["0", "1-100", "101-1000", "1001-10000", ">10000"]);
const KINDS = schemaFields();
const VALUE = {
  label: (v) => typeof v === "string" && LABEL.test(v),
  number: (v) => typeof v === "number" && Number.isFinite(v),
  flag: (v) => typeof v === "boolean",
  numflag: (v) => typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v)),
  id: (v) => typeof v === "string" && (UUID.test(v) || /^[0-9a-f]{12,40}$/.test(v) || validQaRun(v) || v === "tooldrawer-worker"),
  release: (v) => typeof v === "string" && /^(?:local|[0-9a-f]{7,40}|audit-[0-9a-f]{7,40})$/.test(v),
  version: (v) => typeof v === "string" && /^(?:\d{1,4}(?:\.\d{1,4}){1,2}|\d{4}-\d{2}-\d{2}|other|none)$/.test(v),
  outcome: (v) => typeof v === "string" && (LABEL.test(v) || /^-\d{5}$/.test(v)),
  error_name: (v) => ERROR_NAMES.includes(v) || ["ProtocolError", "other", "none"].includes(v),
  band: (v) => BANDS.has(v),
  scrubbed: (v) => isScrubbedMessage(v),
  static: (v) => STATIC.has(v),
  static_list: (v) => Array.isArray(v) && v.every((x) => STATIC.has(x)),
  numstr: (v) => typeof v === "string" && /^\d{1,7}$/.test(v),
};

// Properties the Worker builds itself (no collector schema): $mcp_* events,
// td_server_error, td_collector_rejects, td_delivery_failures and
// tooldrawer_local_run, plus the envelope every PostHog event carries. A new
// property needs a class here or a pattern below, or the guard fails.
const WORKER_KEYS = {
  release: "release", audit_release: "release", schema: "number", distinct_id: "id", $process_person_profile: "flag",
  $geoip_disable: "flag", qa_run: "id", mcp_family: "label",
  route: "label", err_name: "error_name", err_code: "label", status: "number", repeats: "number", window_s: "number",
  $mcp_source: "label", $mcp_server_name: "static", $mcp_server_version: "version", $mcp_server_build: "release",
  $mcp_protocol_version: "version", $mcp_client_name: "label", client_evidence: "label", $session_id: "id",
  $mcp_session_id: "id", session_evidence: "label", edition: "label", batch: "flag", surface: "label",
  $mcp_http_client: "label", outcome: "outcome", http_status: "number", $mcp_tool_name: "static",
  $mcp_tool_description: "static", $mcp_is_error: "flag", $mcp_error_type: "label", $mcp_error_message: "label",
  $mcp_input_keys: "static_list", args_type: "label", outcome_category: "label", jsonrpc_code: "number",
  $mcp_tool_category: "label", tool: "label", input_kind: "label", top_match: "label", call_id: "id", intent: "label",
  intent_source: "label", missing_capability: "label", audio_tool: "label", audio_start: "label", ui_advertised: "flag",
  elicitation: "flag", requested_protocol: "version", client_info: "flag", $mcp_client_version: "version",
  $mcp_listed_tool_names: "static_list", $mcp_resource_name: "label",
  ok: "flag", version: "version", os: "label", agent: "label", return_band: "label", fallback_reason: "label",
  hits: "number", attempts: "number", bytes: "number", ms: "number",
  // Local package cohort labels: architecture, Node and OS majors, failed step and the per-process random ID.
  arch: "label", node_major: "number", os_major: "number", stage: "label", process: "id",
};
const WORKER_PATTERNS = [
  [/^arg_[a-z0-9_]+_type$/, "label"], [/^arg_[a-z0-9_]+_band$/, "band"], [/_ms$/, "number"], [/_count$/, "number"],
  [/^result_[a-z_]+$/, "numflag"], [/^cap_[a-z_]+$/, "flag"], [/^(?:web|panel)_[a-z]+$/, "number"],
  [/^(?:posthog|sentry)_[0-9a-z]+$/, "number"], [/^(?:dropped_events|msg_stripped|basic_stripped)$/, "number"],
];
const workerClass = (key) => WORKER_KEYS[key] ?? WORKER_PATTERNS.find(([re]) => re.test(key))?.[1];
// Collector events carry schema fields plus what the collector adds itself.
const COLLECTOR_ADDED = new Set(["release", "audit_release", "schema", "distinct_id", "$process_person_profile",
  "$geoip_disable", "mcp_family", "qa_run"]);
const SERVER_EVENTS = new Set(["td_server_error", "td_collector_rejects", "td_delivery_failures"]);
const SENTRY_TAGS = {
  stage: "label", tool: "label", surface: "label", err_name: "error_name", err_code: "label", err_site: "label", backend: "label",
  model_id: "label", host_app: "label", platform: "label", browser: "label", app_build: "id", status: "numstr",
  qa_run: "id", model: "label", client: "label", runtime: "label", route: "label", kind: "label", destination: "label",
  device_class: "label", os_major: "numstr", major: "numstr",
};
const SENTRY_ITEM = new Set(["event_id", "platform", "logger", "timestamp", "level", "environment", "release", "message",
  "fingerprint", "tags", "extra"]);

function schemaValueOk(key, v, ev) {
  const kind = KINDS[key];
  if (kind === "enum") return eventSchema.options[key].includes(v);
  if (kind === "number") return Number.isInteger(v) && v >= 0 && v <= eventSchema.numeric[key];
  if (kind === "flag") return typeof v === "boolean";
  if (kind === "id") return typeof v === "string" && (UUID.test(v) || /^[0-9a-f]{12}$/.test(v));
  if (kind === "scrubbed") return isScrubbedMessage(v);
  if (kind === "envelope") {
    if (key === "action") return eventSchema.actions[ev]?.includes(v) || (ev === "control" && CONTROLS.includes(v));
    if (key === "tool") return TOOL_IDS.has(v);
    if (key === "surface") return v === "web" || v === "panel";
    if (key === "edition") return v === "full" || v === "focused";
  }
  return false;
}

function checkPostHog(body, where) {
  const doc = JSON.parse(body);
  assert.deepEqual(Object.keys(doc).sort(), ["api_key", "batch"], where);
  assert.equal(doc.api_key, "phc_synthetic");
  for (const item of doc.batch) {
    for (const k of Object.keys(item)) assert.ok(["event", "uuid", "properties"].includes(k), `${where}: item key ${k}`);
    if (item.uuid !== undefined) assert.match(item.uuid, UUID);
    const ev = item.event;
    const props = item.properties;
    let family;
    if (typeof ev === "string" && ev.startsWith("$mcp_")) family = "posthog:$mcp_*";
    else if (SERVER_EVENTS.has(ev)) family = "posthog:" + ev;
    else if (ev === "tooldrawer_local_run") family = "posthog:tooldrawer_local_run";
    else if (typeof ev === "string" && ev.startsWith("td_") && eventSchema.actions[ev.slice(3)]) family = "posthog:td_*";
    assert.ok(family, `${where}: unknown event ${ev}`);
    for (const [key, v] of Object.entries(props)) {
      seen(family, key);
      if (family === "posthog:td_*" && !COLLECTOR_ADDED.has(key)) {
        assert.ok(KINDS[key], `${where}: ${ev} carries ${key}, which the collector schema does not define`);
        assert.ok(schemaValueOk(key, v, ev.slice(3)), `${where}: ${ev}.${key} = ${JSON.stringify(v)} is not a ${KINDS[key]}`);
        continue;
      }
      const cls = workerClass(key);
      assert.ok(cls, `${where}: unclassified property ${key} on ${ev}. Classify it in WORKER_KEYS (label, number, flag, enum or id) after checking it can never carry content.`);
      assert.ok(VALUE[cls](v), `${where}: ${ev}.${key} = ${JSON.stringify(v)} is not a ${cls}`);
    }
  }
}

function tokensOk(text) {
  return String(text).split(/ \/ | /).every((tok) => LABEL.test(tok) || VALUE.error_name(tok) || VALUE.numstr(tok));
}

function checkSentry(body, where) {
  const lines = body.split("\n").filter(Boolean);
  assert.equal(lines.length, 3, where);
  const head = JSON.parse(lines[0]);
  assert.deepEqual(Object.keys(head).sort(), ["dsn", "event_id"], where);
  assert.equal(head.dsn, DSN);
  assert.match(head.event_id, /^[0-9a-f]{32}$/);
  assert.deepEqual(JSON.parse(lines[1]), { type: "event" });
  const item = JSON.parse(lines[2]);
  for (const k of Object.keys(item)) {
    seen("sentry:item", k);
    assert.ok(SENTRY_ITEM.has(k), `${where}: unclassified Sentry field ${k}`);
  }
  assert.match(item.event_id, /^[0-9a-f]{32}$/);
  assert.ok(VALUE.release(item.release), item.release);
  for (const k of ["platform", "logger", "level", "environment"]) if (item[k] !== undefined) assert.ok(LABEL.test(item[k]), k);
  assert.ok(tokensOk(item.message), `${where}: Sentry message ${item.message}`);
  for (const f of item.fingerprint) assert.ok(tokensOk(f), `${where}: fingerprint ${f}`);
  for (const [k, v] of Object.entries(item.tags || {})) {
    seen("sentry:tags", k);
    assert.ok(SENTRY_TAGS[k], `${where}: unclassified Sentry tag ${k}`);
    assert.ok(VALUE[SENTRY_TAGS[k]](v), `${where}: tag ${k} = ${JSON.stringify(v)}`);
  }
  for (const [k, v] of Object.entries(item.extra || {})) {
    seen("sentry:extra", k);
    const cls = k === "err_msg" ? "scrubbed" : workerClass(k);
    assert.ok(cls, `${where}: unclassified Sentry extra ${k}`);
    assert.ok(VALUE[cls](v), `${where}: extra ${k} = ${JSON.stringify(v)}`);
  }
}

function checkAnalyticsEngine(point, where) {
  assert.deepEqual(Object.keys(point).filter((k) => !["indexes", "blobs", "doubles"].includes(k)), [], where);
  for (const v of point.indexes) assert.ok(LABEL.test(v), `${where}: index ${v}`);
  point.blobs.forEach((v, i) => {
    seen("analytics-engine:blobs", "blob" + (i + 1));
    assert.ok(typeof v === "string" && (/^(?:[a-z0-9][a-z0-9_/.-]{0,63}|-\d{5})$/.test(v) || VALUE.error_name(v)),
      `${where}: blob${i + 1} = ${JSON.stringify(v)}`);
  });
  point.doubles.forEach((v, i) => {
    seen("analytics-engine:doubles", "double" + (i + 1));
    assert.ok(typeof v === "number" && Number.isFinite(v), `${where}: double${i + 1} = ${v}`);
  });
}

// Scan everything a sink received, then run the guard on its shape.
function audit(s, where, { page = [] } = {}) {
  assertClean(where + " (page to Worker)", page, { page: true });
  assertClean(where + " (PostHog)", s.posthog);
  assertClean(where + " (Sentry)", s.sentry);
  assertClean(where + " (Analytics Engine)", s.ae.map((p) => JSON.stringify(p)));
  assertClean(where + " (Worker log)", s.logs);
  for (const b of s.posthog) checkPostHog(b, where);
  for (const b of s.sentry) checkSentry(b, where);
  for (const p of s.ae) checkAnalyticsEngine(p, where);
  for (const line of s.logs) assert.match(line, /^Telemetry delivery failed (?:posthog|sentry) (?:\d{3}|[a-z0-9]+)$/, where);
}

// ---- 1. The guard on the collector schema itself. ----

test("every field the collector accepts has a canary classification", (t) => {
  const kinds = Object.entries(KINDS);
  const allowed = new Set(["enum", "number", "flag", "id", "scrubbed", "envelope"]);
  for (const [key, kind] of kinds)
    assert.ok(allowed.has(kind), `collector field ${key} is ${kind}. Give it a rule of a known kind (bounded enum, number, flag or id) in src/worker/observability.js; free text is never a field.`);
  // Bounded enums hold fixed labels only. Error constructor names are the one capitalized list.
  for (const [key, list] of Object.entries(eventSchema.options))
    for (const v of list)
      assert.ok(/^[a-z0-9][a-z0-9_-]{0,39}$/.test(v) || (key === "err_name" && /^[A-Z][A-Za-z]{1,39}$/.test(v)),
        `enum ${key} allows ${JSON.stringify(v)}, which is not a fixed label`);
  for (const [key, max] of Object.entries(eventSchema.numeric)) assert.ok(Number.isInteger(max) && max > 0, key);
  assert.deepEqual(kinds.filter(([, k]) => k === "envelope").map(([key]) => key).sort(),
    ["action", "edition", "event", "id", "surface", "tool", "visit"]);
  assert.deepEqual(kinds.filter(([, k]) => k === "scrubbed").map(([key]) => key), ["err_msg"]);
  for (const key of BASIC_FIELD_SET) assert.ok(KINDS[key] && KINDS[key] !== "scrubbed", `basic field ${key}`);
  const by = {};
  for (const [, kind] of kinds) by[kind] = (by[kind] || 0) + 1;
  t.diagnostic(`collector schema: ${kinds.length} fields ${JSON.stringify(by)}`);
});

// ---- 2. Every schema field, every canary, both collectors, both levels. ----

function baseEvent(event, action, surface, basic) {
  const e = { event, action, tool: "voice", surface, edition: "full", visit: randomUUID(), id: randomUUID(),
    ...(surface === "panel" && { client: "claude" }), ...(basic && { basic: true }) };
  if (event.startsWith("run_") || ["voice_load", "feedback", "quality", "artifact"].includes(event)) e.run = randomUUID();
  if (event === "quality") Object.assign(e, { check: eventSchema.options.check[0], items: 3, issues: 1 });
  if (event === "audio_control") e.action = audioControls.voice[0];
  if (event === "host" && action === "linked") Object.assign(e, { surface: "panel", client: "claude", call_id: randomUUID(), run: randomUUID() });
  if (event === "error") Object.assign(e, { err_name: "TypeError", err_code: "fetch_failed" });
  return e;
}

function samples(event) {
  const actions = event === "control" ? CONTROLS.slice(0, 3) : eventSchema.actions[event];
  return actions.length ? actions : [];
}

async function post(env, surface, events, ticket) {
  const body = JSON.stringify(surface === "panel" ? { ticket, events } : events);
  return surface === "panel"
    ? hit(env, "/api/panel-events?ref=" + encodeURIComponent(CANARY.url), { method: "POST",
      headers: noisyHeaders({ origin: CARD_ORIGIN, "content-type": "text/plain;charset=UTF-8" }), body })
    : hit(env, "/api/events?q=" + encodeURIComponent(CANARY.sentence), { method: "POST",
      headers: noisyHeaders({ origin: SITE, "content-type": "application/json" }), body });
}

test("canaries in every schema field reach no sink, from either collector, at basic or detailed", async (t) => {
  const s = sinks(t);
  const env = workerEnv(s);
  const ticket = await issueTicket(KEY, Date.now(), "claude");
  const fields = Object.keys(KINDS);
  const freeText = [CANARY.sentence, CANARY.client];
  let accepted = 0;
  for (const surface of ["web", "panel"]) {
    for (const basic of [true, false]) {
      // The base event is valid on its own, so a rejection below is the canary's doing.
      const control = baseEvent("error", "model_fetch", surface, basic);
      assert.ok(validEvent({ ...control }), JSON.stringify(control));
      const events = [];
      for (const field of fields)
        for (const value of CANARIES) events.push({ ...baseEvent("error", "model_fetch", surface, basic), [field]: value });
      for (const value of CANARIES) events.push({ ...baseEvent("error", "model_fetch", surface, basic), [value]: 1 });
      for (let i = 0; i < events.length; i += 8) {
        const before = s.posthog.length;
        const res = await post(env, surface, events.slice(i, i + 8), ticket);
        accepted += Number(res.headers.get("x-accepted-events") || 0);
        // A detailed err_msg of unquoted free text keeps the shape of a developer
        // message, so the collector cannot tell it from one. That is the documented
        // limit (docs/telemetry.md#scrubbing-and-limits): it is checked below, apart.
        const sent = s.posthog.splice(before);
        for (const body of sent) {
          for (const row of JSON.parse(body).batch) {
            if (!basic && freeText.includes(row.properties.err_msg)) {
              assert.ok(isScrubbedMessage(row.properties.err_msg));
              assert.equal(row.event, "td_error");
              delete row.properties.err_msg;
            }
            s.posthog.push(JSON.stringify({ api_key: "phc_synthetic", batch: [row] }));
          }
        }
      }
      entry(`schema field injection (${surface}, ${basic ? "basic" : "detailed"})`, events.length);
    }
  }
  // Sentry gets the same err_msg only in `extra`; drop the documented case there too.
  s.sentry = s.sentry.map((b) => {
    const [h, ty, item] = b.split("\n");
    const it = JSON.parse(item);
    if (freeText.includes(it.extra?.err_msg)) delete it.extra.err_msg;
    return [h, ty, JSON.stringify(it), ""].join("\n");
  });
  // Each field with an allowed value, so the guard checks every field's forwarded form.
  const sample = (key) => {
    const kind = KINDS[key];
    if (kind === "enum") return eventSchema.options[key].at(-1);
    if (kind === "number") return eventSchema.numeric[key];
    if (kind === "flag") return true;
    if (kind === "id") return key === "app_build" ? "0123456789ab" : randomUUID();
    if (kind === "scrubbed") return scrubMessage(THROWN[0]);
  };
  let forwardedFields = 0;
  for (const field of fields.filter((k) => KINDS[k] !== "envelope")) {
    const before = s.posthog.length;
    await post(env, "web", [{ ...baseEvent("error", "model_fetch", "web", false), [field]: sample(field) }], ticket);
    if (s.posthog.slice(before).some((b) => JSON.parse(b).batch.some((r) => field in r.properties))) forwardedFields++;
  }
  t.diagnostic(`${fields.length} schema fields × ${CANARIES.length} canaries (+ canary keys) × 2 collectors × 2 levels; ${accepted} stripped events accepted; ${forwardedFields} fields forwarded with an allowed value and class-checked`);
  assert.ok(accepted > 0, "stripped basic events still go out");
  audit(s, "schema injection");
});

test("canary keys and values on every event type and action reach no sink", async (t) => {
  const s = sinks(t);
  const env = workerEnv(s);
  const ticket = await issueTicket(KEY, Date.now(), "claude");
  const junk = { text: CANARY.sentence, filename: CANARY.file, url: CANARY.url, email: CANARY.email, message: CANARY.long,
    query: CANARY.rpc, name: CANARY.client, label: CANARY.sentence, title: CANARY.file, value: CANARY.rpc,
    transcript: CANARY.long, [CANARY.file]: CANARY.email };
  let valid = 0, sentForward = 0;
  for (const surface of ["web", "panel"]) {
    for (const basic of [true, false]) {
      const plain = [], dirty = [];
      for (const event of Object.keys(eventSchema.actions)) {
        for (const action of samples(event)) {
          if (basic && (!basicEvent(event, action) || event === "control" || event === "audio_control")) continue;
          const e = baseEvent(event, action, surface, basic);
          if (event === "host" && action === "linked" && surface !== "panel") continue;
          assert.ok(validEvent({ ...e }), `base ${surface} ${basic ? "basic" : "detailed"} ${event}/${e.action}`);
          plain.push(e);
          dirty.push({ ...e, id: randomUUID(), ...junk });
        }
      }
      for (const list of [plain, dirty])
        for (let i = 0; i < list.length; i += 8) await post(env, surface, list.slice(i, i + 8), ticket);
      valid += plain.length;
      // The untrusted serializer gets only what the collector would accept.
      const kept = dirty.map((e) => stripUnsafeFields({ ...e })).filter(validEvent);
      if (kept.length) {
        sentForward += kept.length;
        await forward(env, kept, globalThis.fetch);
      }
      entry(`event type × action (${surface}, ${basic ? "basic" : "detailed"})`, dirty.length);
    }
  }
  t.diagnostic(`${valid} valid base events (every event type and action), each sent again with canary keys and values; ${sentForward} kept events through the untrusted serializer`);
  audit(s, "event types");
});

// ---- 3. The real client (src/ui/metrics.js), website and card, basic and detailed. ----

const storage = () => {
  const data = new Map();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)), removeItem: (k) => data.delete(k) };
};
function element(tag, created) {
  const el = {
    tag, children: [], style: { setProperty() {} }, dataset: {}, append(...n) { this.children.push(...n); },
    prepend(...n) { this.children.unshift(...n); }, addEventListener() {}, removeEventListener() {}, setAttribute() {},
    before() {}, after() {}, remove() {},
  };
  created?.push(el);
  return el;
}

let instance = 0;
async function page(t, s, { embedded = false, detailed = false, plain = false } = {}) {
  const posts = s.page;
  const created = [];
  const local = storage(), session = storage();
  if (detailed && !embedded) local.setItem("td-metrics-v1", "on");
  const window = new EventTarget();
  const globals = {
    self: { crossOriginIsolated: true, Worker() {} },
    window, innerWidth: 390, localStorage: local, sessionStorage: session,
    location: { search: "?q=" + encodeURIComponent(CANARY.sentence), origin: embedded ? CARD_ORIGIN : SITE, protocol: "https:" },
    navigator: { userAgent: UA, hardwareConcurrency: 6, deviceMemory: 4, maxTouchPoints: 5, onLine: true, gpu: {} },
  };
  if (embedded) globals.document = {
    createElement: (tag) => element(tag, created), getElementById: () => null, querySelectorAll: () => [],
    querySelector: () => null, body: element("body"), documentElement: element("html"),
  };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => (old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]));
  }
  const m = plain ? await import("../src/ui/metrics.js") : await import(`../src/ui/metrics.js?canary=${++instance}`);
  m.startMetrics(embedded ? "panel" : "app", embedded);
  const flush = () => window.dispatchEvent(new Event("pagehide"));
  return { m, posts, created, window, flush };
}

// A card that received a result with a signed ticket, optionally opted in to detailed.
async function card(t, s, opts = {}) {
  const p = await page(t, s, { ...opts, embedded: true });
  p.m.opened("voice", "route");
  p.m.connected(CANARY.client, { downloadFile: {} });
  p.m.opened("redact", "host");
  p.ticket = await issueTicket(KEY, Date.now(), "claude");
  p.m.acceptPanelTicket(p.ticket);
  if (opts.detailed) optIn(p);
  return p;
}
function optIn(p) {
  const settings = element("div");
  p.m.offerPanelMetrics(settings);
  const box = p.created.find((el) => el.className === "td-panel-metrics");
  assert.ok(box, "the card offers detailed reports");
  box.checked = true;
  box.onchange();
  assert.equal(p.m.diagnosticSummary().reporting, "detailed");
}

// Every content-ish key a caller might pass by mistake, every schema field,
// and keys made of content, all set to canaries.
function canaryData(i = 0) {
  const out = {};
  const names = ["text", "filename", "file", "name", "url", "href", "path", "query", "search", "message", "label", "title",
    "value", "script", "transcript", "voice", "prompt", "argument", ...Object.keys(KINDS)];
  names.forEach((k, j) => { out[k] = CANARIES[(i + j) % CANARIES.length]; });
  for (const c of CANARIES) out[c] = 1;
  return out;
}

function driveClient(m, id = "redact") {
  const data = canaryData();
  let n = 0;
  for (const [event, actions] of Object.entries(eventSchema.actions)) {
    m.metric(event, event === "control" ? CONTROLS[0] : actions[0], { ...data, run: randomUUID() });
    n++;
  }
  for (const action of BASIC_HOST_ACTIONS) m.metric("host", action, data);
  // Mistaken event, action and tool names.
  m.metric(CANARY.sentence, "ready", data);
  m.metric("run_finished", CANARY.file, data);
  m.metric("run_finished", "ready", { ...data, tool: CANARY.client });
  n += 3 + BASIC_HOST_ACTIONS.length;
  // Thrown errors whose message and name carry content, at many stages.
  THROWN.forEach((msg, i) => {
    m.reportError(ERROR_STAGES[i % ERROR_STAGES.length], new TypeError(msg), data);
    m.reportError(ERROR_STAGES[(i + 7) % ERROR_STAGES.length], Object.assign(new Error(msg), { name: CANARY.client, status: CANARY.rpc }), data);
    m.reportError("host", new Error(msg), data);
    // An error we threw ourselves, with a fixed code, whose message wrongly
    // holds content: the only kind whose scrubbed message may leave, detailed only.
    // A distinct stage each, since a repeat of stage, code and name is dropped.
    const stages = ERROR_STAGES.filter((stage) => stage !== "host");
    m.reportError(stages[(i + 3) % stages.length], Object.assign(new Error(msg), { code: "not_supported" }), data);
    n += 4;
  });
  m.reportError(CANARY.sentence, CANARY.long, data);
  const timer = m.modelTimer(CANARY.rpc, { ...data, backend: CANARY.sentence });
  timer.mark("fetch_start", data);
  timer.mark(CANARY.file, data);
  timer.fail(new Error(CANARY.long), "model_fetch", data);
  m.setBackend(CANARY.sentence, CANARY.client, id);
  if (CONTROLS[0]) m.control(CONTROLS[0], data);
  m.control(CANARY.file, data);
  m.panelEvent("mount", data);
  m.panelEvent(CANARY.url, data);
  m.inputGiven(id, CANARY.sentence);
  m.firstValue(id, CANARY.file, data);
  m.outcome("export", id)("browser_started", data);
  m.outcome(CANARY.email, CANARY.rpc)(CANARY.long, data);
  m.runStage(id, CANARY.sentence);
  m.bindCall(id, CANARY.rpc, false);
  const finish = m.begin(id, "paste", data);
  m.runStage(id, "infer");
  finish("failed", data, Object.assign(new Error(CANARY.long), { name: "QuotaExceededError" }));
  m.begin(CANARY.file, CANARY.url, data)(CANARY.sentence, data, new Error(CANARY.long));
  m.opened(CANARY.client, "route");
  m.metric("lifecycle", "hidden", data);
  m.opened(id, "route");
  return n + 20;
}

// Send what the page sent to the real Worker, exactly as it sent it.
async function replay(env, posts) {
  for (const { url, init } of [...posts]) {
    const target = url.startsWith("http") ? new URL(url).pathname : url;
    const headers = { ...noisyHeaders(), "content-type": init.headers["Content-Type"],
      origin: target === "/api/panel-events" ? CARD_ORIGIN : SITE };
    await hit(env, target, { method: "POST", headers, body: init.body });
  }
}

for (const surface of ["web", "card"]) {
  for (const level of ["basic", "detailed"]) {
    test(`client ${surface} ${level}: canaries passed by mistake or thrown never leave the page or reach a sink`, async (t) => {
      const s = sinks(t);
      const p = surface === "card" ? await card(t, s, { detailed: level === "detailed" }) : await page(t, s, { detailed: level === "detailed" });
      assert.equal(p.m.diagnosticSummary().reporting, level);
      if (surface === "web") p.m.opened("redact", "route");
      const calls = driveClient(p.m);
      p.flush();
      assert.ok(p.posts.length > 0, "the page still reports");
      const events = p.posts.flatMap(({ init }) => {
        const body = JSON.parse(init.body);
        return Array.isArray(body) ? body : body.events;
      });
      assert.ok(events.length > 10, "events still go out");
      // Detailed errors keep a scrubbed message, with the canary gone from it.
      const msgs = events.filter((e) => e.err_msg !== undefined).map((e) => e.err_msg);
      if (level === "detailed") assert.ok(msgs.length >= 4, "detailed errors carry their scrubbed message");
      else assert.deepEqual(msgs, []);
      for (const msg of msgs) assert.ok(isScrubbedMessage(msg), msg);
      for (const e of events) assert.ok(!e.err_msg || e.action !== "host", "host errors never send a message");
      const env = workerEnv(s);
      await replay(env, p.posts);
      assert.ok(s.posthog.length > 0, "the collector forwards the reports");
      entry(`client metric calls (${surface}, ${level})`, calls);
      audit(s, `client ${surface} ${level}`, { page: p.posts.map((x) => x.init.body) });
    });
  }
}

test("the detailed client still sends every schema field given an allowed value", async (t) => {
  const s = sinks(t);
  const p = await page(t, s, { detailed: true });
  const data = {};
  for (const [key, kind] of Object.entries(KINDS)) {
    if (kind === "envelope") continue;
    data[key] = kind === "enum" ? eventSchema.options[key][0] : kind === "number" ? 1 : kind === "flag" ? true
      : kind === "scrubbed" ? scrubMessage(THROWN[0]) : key === "app_build" ? "0123456789ab" : randomUUID();
  }
  p.m.metric("error", "model_fetch", data);
  // The message of an error we threw ourselves, with a fixed code.
  p.m.reportError("model_cache", Object.assign(new Error(THROWN[0]), { code: "not_supported" }));
  p.flush();
  const events = s.page.flatMap(({ init }) => JSON.parse(init.body));
  const sent = events.find((e) => e.event === "error" && e.action === "model_fetch");
  // The page sets these two itself and ignores a caller's value. err_msg comes
  // only from reportError's own scrubbed message, never from a caller's data:
  // a name without quotes can look scrubbed (docs/telemetry-reference.md).
  const dropped = Object.keys(data).filter((k) => !(k in sent) && !["debug", "missing_events", "err_msg"].includes(k));
  assert.deepEqual(dropped, [], "the shape rule keeps every field the collector accepts");
  assert.equal(sent.err_msg, undefined, "a caller's err_msg is never sent");
  const own = events.find((e) => e.event === "error" && e.action === "model_cache");
  assert.equal(own.err_msg, scrubMessage(THROWN[0]), "reportError still sends its scrubbed message");
});

// ---- 4. The card's host payloads, through src/ui/host-input.js. ----

test("chat host payloads with canaries reach no sink, before and after a detailed opt-in", async (t) => {
  const s = sinks(t);
  // host-input.js imports the plain metrics module, so this test drives that one instance.
  const p = await page(t, s, { embedded: true, plain: true });
  const { connectHost, reportHostError } = await import("../src/ui/host-input.js");
  const ticket = await issueTicket(KEY, Date.now(), "claude");
  const app = new EventTarget();
  let handshake;
  Object.assign(app, {
    connect: () => new Promise((resolve) => { handshake = resolve; }),
    getHostContext: () => ({ toolInfo: { tool: { name: CANARY.client } }, theme: CANARY.sentence }),
    getHostVersion: () => ({ name: CANARY.client, version: CANARY.rpc }),
    getHostCapabilities: () => ({ downloadFile: { note: CANARY.url }, openLinks: {} }),
    openLink: async () => { throw new Error(CANARY.long); },
  });
  const state = { connected: false, panelRevision: 0, activeTab: "home", drawerOpen: false, chosePanel: false,
    mountedTools: new Map([["redact", { applyInput: () => true, changes: 0 }], ["voice", { applyInput: () => true, changes: 0 }]]) };
  connectHost(app, { state, setActiveTab: (id) => { state.activeTab = id; }, closeDrawer() {}, stopActiveTool() {}, hostNotice() {},
    drawerBrowse: null });
  handshake();
  await new Promise((r) => setTimeout(r, 0));
  const payload = () => ({ tool_id: "redact", text: CANARY.long, voice: CANARY.client, youtube_url: CANARY.url,
    filename: CANARY.file, [CANARY.email]: CANARY.sentence });
  const deliver = (tool) => {
    app.ontoolinput({ arguments: { ...payload(), tool_id: tool } });
    app.ontoolresult({
      structuredContent: { ...payload(), tab: tool }, content: [{ type: "text", text: JSON.stringify(payload()) }],
      _meta: { "tooldrawer/call": randomUUID(), "tooldrawer/report": ticket, note: CANARY.sentence },
    });
    app.ontoolresult({ isError: true, content: [{ type: "text", text: CANARY.long }] });
    app.ontoolinput({ arguments: { tool_id: CANARY.file, text: CANARY.sentence } });
    app.ontoolresult({ structuredContent: { tab: CANARY.client, status: CANARY.rpc } });
    app.onhostcontextchanged({ theme: CANARY.url, toolInfo: { tool: { name: CANARY.sentence } } });
    reportHostError(new Error(CANARY.long));
    reportHostError({ code: -32001, message: "timed out waiting for " + CANARY.email });
    reportHostError(CANARY.sentence);
    app.dispatchEvent(new Event("toolcancelled"));
  };
  deliver("redact");
  assert.equal(p.m.diagnosticSummary().reporting, "basic");
  optIn(p);
  deliver("voice");
  p.flush();
  const events = p.posts.flatMap(({ init }) => JSON.parse(init.body).events);
  assert.ok(events.some((e) => e.event === "host" && e.action === "connected"), "the host connection is reported");
  assert.ok(events.some((e) => e.event === "host" && e.action === "result" && e.basic === undefined), "detailed host results are reported");
  assert.ok(!events.some((e) => e.err_msg && e.action === "host"));
  await replay(workerEnv(s), p.posts);
  entry("chat host payloads (input, result, error result, context, host errors, cancel, close)", 2 * 10);
  audit(s, "host payloads", { page: p.posts.map((x) => x.init.body) });
});

// ---- 5. MCP: initialize, every listed tool and argument key, headers and queries. ----

test("MCP calls with canaries in every argument, initialize, header and query reach no sink", async (t) => {
  const s = sinks(t);
  const env = workerEnv(s);
  const rpc = async (path, body, headers = {}) => {
    const res = await hit(env, path, { method: "POST", headers: noisyHeaders({ "content-type": "application/json", ...headers }),
      body: typeof body === "string" ? body : JSON.stringify(body) });
    return res;
  };
  const json = async (path, body, headers) => {
    const res = await worker.fetch(new Request(SITE + path, { method: "POST", headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body) }), env, { waitUntil() {} });
    return { res, body: await res.json() };
  };
  // What the Worker itself publishes is developer text, never content.
  const listed = {};
  for (const path of ["/mcp", "/mcp/claude"]) {
    const { body: init } = await json(path, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    STATIC.add(init.result.serverInfo.name);
    STATIC.add(init.result.serverInfo.version);
    const { body: list } = await json(path, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    listed[path] = list.result.tools;
    for (const tool of list.result.tools) {
      STATIC.add(tool.name);
      if (tool.description) { STATIC.add(tool.description); STATIC.add(tool.description.slice(0, 512)); }
      for (const k of Object.keys(tool.inputSchema?.properties || {})) STATIC.add(k);
    }
  }
  s.posthog.length = s.sentry.length = s.ae.length = 0;

  const init = (id = CANARY.rpc) => ({ jsonrpc: "2.0", id, method: "initialize", params: {
    protocolVersion: CANARY.rpc, clientInfo: { name: CANARY.client, version: "4.2.7 " + CANARY.sentence, title: CANARY.long },
    capabilities: { [CANARY.file]: { note: CANARY.email }, extensions: { [CANARY.url]: {} }, experimental: { note: CANARY.sentence } } } });
  const call = (id, name, args) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
  let calls = 0;
  for (const path of ["/mcp", "/mcp/claude"]) {
    const variants = [
      ["?q=" + encodeURIComponent(CANARY.sentence), {}],
      ["?td_probe=audit&td_qa_run=" + encodeURIComponent(CANARY.rpc), { "X-ToolDrawer-QA-Run": CANARY.file }],
      // A well-formed QA run on an audit connector, so its own column is checked too.
      ["?td_probe=audit&td_qa_run=a1b2c3d4e5&q=" + encodeURIComponent(CANARY.email), {}],
      ["", { "user-agent": "Claude-User " + CANARY.client, "mcp-session-id": "forged." + CANARY.rpc, "mcp-protocol-version": CANARY.rpc }],
    ];
    for (const [query, headers] of variants) {
      const first = await rpc(path + query, init(), headers);
      const session = first.headers.get("Mcp-Session-Id");
      const follow = session ? { ...headers, "mcp-session-id": session } : headers;
      const messages = [];
      for (const tool of listed[path]) {
        const keys = Object.keys(tool.inputSchema?.properties || {});
        messages.push(call(CANARY.rpc, tool.name, Object.fromEntries(keys.map((k, i) => [k, CANARIES[i % CANARIES.length]]))));
        messages.push(call(CANARY.sentence, tool.name, { ...Object.fromEntries(keys.map((k) => [k, [CANARY.file, { note: CANARY.email }]])),
          [CANARY.client]: CANARY.long }));
        messages.push(call(7, tool.name, CANARY.sentence));
      }
      messages.push(call(8, CANARY.client, { [CANARY.file]: CANARY.url }));
      messages.push(call(9, "find_tool", { query: CANARY.sentence }));
      messages.push(call(10, "open_tool", { tool_id: CANARY.file, text: CANARY.long }));
      messages.push({ jsonrpc: "2.0", id: 11, method: "resources/read", params: { uri: "ui://tooldrawer/" + CANARY.file } });
      messages.push({ jsonrpc: "2.0", id: 12, method: "resources/list", params: { cursor: CANARY.rpc } });
      messages.push({ jsonrpc: "2.0", id: 13, method: CANARY.rpc, params: { note: CANARY.sentence } });
      messages.push({ jsonrpc: "2.0", method: "notifications/initialized", params: { note: CANARY.sentence } });
      messages.push({ jsonrpc: "2.0", id: 14, method: "ping" });
      messages.push({ jsonrpc: "2.0", id: 15, method: "prompts/get", params: { name: CANARY.file, arguments: { note: CANARY.sentence } } });
      messages.push({ jsonrpc: "2.0", id: 16, method: "logging/setLevel", params: { level: CANARY.rpc } });
      for (const msg of messages) await rpc(path + query, msg, follow);
      await rpc(path + query, messages.slice(0, 20), follow);
      await rpc(path + query, "{" + CANARY.sentence, headers);
      await rpc(path + query, JSON.stringify(CANARY.sentence), headers);
      calls += messages.length + 4;
    }
  }
  entry("MCP requests (initialize, tools/call per listed tool and key, resources, unknown methods, batch, parse errors)", calls);
  assert.ok(s.ae.length > calls, "Analytics Engine sees every request");
  assert.ok(s.posthog.length > 0, "PostHog sees the MCP events");
  t.diagnostic(`${listed["/mcp"].length} + ${listed["/mcp/claude"].length} listed tools, ${calls} MCP requests`);
  audit(s, "MCP");
});

// ---- 6. Worker failures, delivery failures and collector rejections. ----

test("Worker failures, failed deliveries and refused reports carry no canary in any sink", async (t) => {
  const s = sinks(t);
  const time = clock(t);
  const fail = (status) => ({ fetch: async () => {
    if (!status) throw Object.assign(new Error(CANARY.long), { name: CANARY.client });
    return new Response(CANARY.sentence, { status });
  } });
  const step = () => time.advance(61000);
  // Thrown and returned failures on real routes, with content in the path, query and error.
  for (const [path, assets] of [
    ["/install?ref=" + encodeURIComponent(CANARY.email), fail()],
    ["/.well-known/agent-skills/" + CANARY.file + "?q=" + encodeURIComponent(CANARY.sentence), fail()],
    ["/.well-known/agent-skills/" + CANARY.file, fail(503)],
  ]) {
    step();
    await hit(workerEnv(s, { ASSETS: assets }), path, { headers: noisyHeaders() }).catch(() => {});
  }
  // A YouTube lookup whose upstream throws with content in its message.
  step();
  s.mode.other = "throw";
  // A well-formed video ID that is itself content (the ID of the person's link).
  await hit(workerEnv(s), "/api/youtube/Marisol7Qx1?q=" + encodeURIComponent(CANARY.sentence), { headers: noisyHeaders() });
  s.mode.other = undefined;
  assert.ok(s.other.length > 0, "the lookup reached its upstream");
  // Direct calls with content where labels belong.
  step();
  const jobs = [];
  observeServerError(workerEnv(s), { waitUntil: (p) => jobs.push(p) }, CANARY.sentence,
    Object.assign(new Error(CANARY.long), { name: CANARY.client, status: CANARY.rpc, code: CANARY.email }), CANARY.rpc, CANARY.file);
  observeServerError(workerEnv(s, { PROBE: "audit", PROBE_RUN: CANARY.rpc }), { waitUntil: (p) => jobs.push(p) }, "page",
    new TypeError(CANARY.url), 502);
  await Promise.all(jobs);

  // PostHog down: delivery failures are counted, then summarised a minute later.
  step();
  s.mode.posthog = "throw";
  const ticket = await issueTicket(KEY, Date.now(), "claude");
  await post(workerEnv(s), "web", [baseEvent("error", "model_fetch", "web", false)], ticket);
  s.mode.posthog = "500";
  await post(workerEnv(s), "web", [baseEvent("run_finished", "failed", "web", true)], ticket);
  s.mode.posthog = undefined;

  // Refused reports, each with content in the refused part.
  const env = workerEnv(s);
  const refusals = [
    ["/api/events", { method: "POST", headers: noisyHeaders({ origin: CANARY.url, "content-type": "application/json" }), body: "[]" }],
    ["/api/events", { method: "POST", headers: noisyHeaders({ origin: SITE, "content-type": CANARY.sentence }), body: CANARY.long }],
    ["/api/events", { method: "POST", headers: noisyHeaders({ origin: SITE, "content-type": "application/json" }), body: "[" + JSON.stringify(CANARY.long).repeat(1) + "]" }],
    ["/api/events", { method: "POST", headers: noisyHeaders({ origin: SITE, "content-type": "application/json" }), body: JSON.stringify([CANARY.long]).padEnd(9000, " ") }],
    ["/api/events", { method: "POST", headers: noisyHeaders({ origin: SITE, "content-type": "application/json", "X-ToolDrawer-QA-Run": CANARY.rpc }), body: JSON.stringify([baseEvent("error", "model_fetch", "web", false)]) }],
    ["/api/events", { method: "POST", headers: noisyHeaders({ origin: SITE, "content-type": "application/json" }), body: "{" + CANARY.sentence }],
    ["/api/panel-events", { method: "POST", headers: noisyHeaders({ origin: CARD_ORIGIN, "content-type": "text/plain" }), body: JSON.stringify({ ticket: CANARY.rpc, events: [] }) }],
    ["/api/panel-events", { method: "PUT", headers: noisyHeaders({ origin: CARD_ORIGIN }), body: CANARY.long }],
    ["/api/panel-events", { method: "POST", headers: noisyHeaders({ origin: CANARY.url, "content-type": "text/plain" }), body: "{}" }],
  ];
  for (const [path, init] of refusals) await hit(env, path, init);
  await hit(workerEnv(s, { EVENT_LIMIT: { limit: async () => ({ success: false }) } }), "/api/events",
    { method: "POST", headers: noisyHeaders({ origin: SITE, "content-type": "application/json" }), body: JSON.stringify([CANARY.sentence]) });
  // A minute on, any request flushes both summaries, and Sentry hears PostHog was down.
  step();
  await hit(workerEnv(s), "/health?q=" + encodeURIComponent(CANARY.sentence), { headers: noisyHeaders() });
  const names = s.posthog.flatMap((b) => JSON.parse(b).batch.map((i) => i.event));
  for (const ev of ["td_server_error", "td_delivery_failures", "td_collector_rejects"]) assert.ok(names.includes(ev), ev);
  const routes = s.posthog.flatMap((b) => JSON.parse(b).batch.filter((i) => i.event === "td_server_error").map((i) => i.properties.route));
  for (const r of ["youtube", "discovery", "other"]) assert.ok(routes.includes(r), "td_server_error from route " + r);
  assert.ok(s.sentry.some((b) => b.includes("td_delivery_failures")), "Sentry hears about the PostHog outage");
  assert.ok(s.ae.some((p) => p.blobs[0] === "server_error"), "Analytics Engine records the failures");
  assert.ok(s.logs.length > 0, "the Worker logged the failed deliveries");
  entry("Worker failures (thrown, returned, YouTube upstream, direct calls)", 6);
  entry("delivery failures and refused reports", 2 + refusals.length + 1);
  audit(s, "Worker failures");
});

// ---- 7. The CLI's local events. ----

test("CLI local events with canaries in every field reach no sink", async (t) => {
  const s = sinks(t);
  const env = workerEnv(s);
  const row = { ok: false, version: "0.6.0", tool: "speak", os: "darwin", surface: "cli", agent: "terminal", hits: 1,
    attempts: 1, bytes: 10, download_ms: 5, ms: 5, err_code: "fetch_failed", return_band: "first", fallback_reason: FALLBACK_REASONS[0],
    arch: "arm64", node_major: 22, os_major: 24, stage: "model_fetch", process: "0f8b2c4e-1d2a-4b3c-8d4e-5f6a7b8c9d0e" };
  const send = (body, headers = {}) => hit(env, "/api/local-events?q=" + encodeURIComponent(CANARY.sentence), { method: "POST",
    headers: noisyHeaders({ "content-type": "application/json", "content-length": String(new TextEncoder().encode(body).length), ...headers }), body });
  assert.equal((await send(JSON.stringify(row))).status, 204, "the plain row is accepted");
  let n = 1;
  for (const key of Object.keys(row))
    for (const value of CANARIES) {
      const body = JSON.stringify({ ...row, [key]: value });
      if (body.length <= LOCAL_EVENT_MAX_BYTES) { await send(body); n++; }
    }
  for (const value of CANARIES) { await send(JSON.stringify({ ...row, [value]: 1 }).slice(0, LOCAL_EVENT_MAX_BYTES)); n++; }
  await send(JSON.stringify(row), { "X-ToolDrawer-QA-Run": CANARY.rpc });
  await send(JSON.stringify(row), { "X-ToolDrawer-Probe": "audit", "X-ToolDrawer-QA-Run": CANARY.file });
  entry("CLI local events (every field, canary keys, QA headers)", n + 2);
  assert.ok(s.posthog.length >= 1);
  audit(s, "local events");
});

// ---- 8. The one documented limit, pinned so it cannot widen. ----

test("documented limit: unquoted free text in a thrown message survives only in a detailed, scrubbed err_msg", () => {
  // Basic reports never carry err_msg, so this concerns detailed opt-in only.
  const msg = scrubMessage("Could not open " + CANARY.sentence + " " + CANARY.file + " from " + CANARY.url);
  assert.ok(isScrubbedMessage(msg) && msg.length <= 160);
  for (const f of ["7f3a.pdf", "example.com"]) assert.ok(!msg.includes(f), msg);
  // The telemetry guide and its reference, where the scrubbing details live.
  const docs = ["../docs/telemetry.md", "../docs/telemetry-reference.md"]
    .map((f) => readFileSync(new URL(f, import.meta.url), "utf8")).join("\n");
  assert.ok(docs.includes("an unquoted name or sentence inside a message would survive"), "the telemetry docs state the limit");
  assert.ok(docs.includes("Never put user text in a thrown message"), "the telemetry docs state the rule");
});

// ---- Summary: what was covered, per sink and entry point. ----

test("canary coverage summary", (t) => {
  for (const [name, n] of COVERAGE.entry) t.diagnostic(`entry point: ${name}: ${n}`);
  for (const [sink, keys] of COVERAGE.keys)
    t.diagnostic(`sink ${sink}: ${keys.size} fields checked` + (keys.size <= 30 ? `: ${[...keys].sort().join(", ")}` : ""));
  for (const sink of ["posthog:td_*", "posthog:$mcp_*", "posthog:td_server_error", "posthog:td_collector_rejects",
    "posthog:td_delivery_failures", "posthog:tooldrawer_local_run", "sentry:item", "sentry:tags", "sentry:extra",
    "analytics-engine:blobs", "analytics-engine:doubles"])
    assert.ok(COVERAGE.keys.get(sink)?.size > 0, `no ${sink} output was checked`);
});
