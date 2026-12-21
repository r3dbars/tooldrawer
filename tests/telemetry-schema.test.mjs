import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { collect, eventSchema, forward, stripUnsafeFields, validEvent } from "../src/worker/observability.js";
import { issueTicket } from "../src/worker/panel-ticket.js";
import { CONTROLS, CONTROL_SET, INVALID_CONTROLS, CONTROL_AREAS } from "../src/telemetry/controls/index.js";
import {
  ERROR_NAMES, ERROR_CODES, ERROR_STAGES, MODEL_STAGES, MODEL_IDS, PANEL_ACTIONS, PANEL_MODES, HOST_APPS,
  GPU_VENDORS, VOICE_IDS, errorFields,
} from "../src/telemetry/vocab.js";

const SITE = "https://tooldrawer.app";
const SENTRY_DSN = "https://" + "a".repeat(32) + "@o42.ingest.us.sentry.io/101";
const base = () => ({ tool: "voice", surface: "web", edition: "full", visit: randomUUID(), id: randomUUID() });
const errorEvent = (extra = {}) => ({
  ...base(), event: "error", action: "model_fetch", err_name: "TypeError", err_code: "fetch_failed",
  model_id: "kokoro", backend: "webgpu", attempt: 1, fallback: false, online: true, run: randomUUID(), ...extra,
});

function post(events, env, jobs) {
  const req = new Request(SITE + "/api/events", {
    method: "POST", headers: { origin: SITE, "content-type": "application/json" }, body: JSON.stringify(events),
  });
  return collect(req, env, { waitUntil: (p) => jobs?.push(p) });
}

function mockFetch(t) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url, body: init.body });
    return new Response();
  });
  return calls;
}

test("control labels are well formed and every area loads", () => {
  assert.deepEqual(INVALID_CONTROLS, []);
  assert.ok(CONTROL_AREAS.length >= 12);
  for (const id of CONTROLS) {
    assert.match(id, /^[a-z][a-z0-9_]*\.[a-z0-9_.]{1,60}$/);
    assert.ok(id.length <= 63);
    assert.ok(CONTROL_AREAS.includes(id.split(".")[0]), id);
  }
  assert.equal(CONTROL_SET.size, CONTROLS.length);
  assert.deepEqual(eventSchema.actions.control, CONTROLS);
});

test("every schema string is safe to write into JSON without escaping", () => {
  const safe = /^[\x20-\x21\x23-\x5b\x5d-\x7e]+$/;
  for (const [ev, list] of Object.entries(eventSchema.actions)) {
    assert.match(ev, safe);
    for (const a of list) assert.match(a, safe, ev);
  }
  for (const [key, list] of Object.entries(eventSchema.options)) for (const v of list) assert.match(v, safe, key);
});

test("new events accept each vocabulary action and nothing else", () => {
  const cases = { error: ERROR_STAGES, model_load: MODEL_STAGES, panel: PANEL_ACTIONS, control: CONTROLS };
  for (const [event, actions] of Object.entries(cases)) {
    assert.deepEqual(eventSchema.actions[event], actions);
    for (const action of actions) assert.ok(validEvent({ ...base(), event, action }), event + " " + action);
    assert.equal(validEvent({ ...base(), event, action: "unexpected" }), false);
    assert.equal(validEvent({ ...base(), event, action: "voice.not_a_listed_control" }), false);
  }
});

test("new fields enforce enums, bounds and types", () => {
  const ev = { ...base(), event: "model_load", action: "ready" };
  const enums = { err_name: ERROR_NAMES, err_code: ERROR_CODES, model_id: MODEL_IDS, mode: PANEL_MODES,
    host_app: HOST_APPS, gpu_vendor: GPU_VENDORS, voice_id: VOICE_IDS };
  for (const [key, list] of Object.entries(enums)) {
    assert.deepEqual(eventSchema.options[key], list);
    for (const v of list) assert.ok(validEvent({ ...ev, [key]: v }), key + "=" + v);
    for (const v of ["unexpected", "", 1, null, ["kokoro"]]) assert.equal(validEvent({ ...ev, [key]: v }), false, key);
  }
  // A system voice name is never a label.
  assert.equal(validEvent({ ...ev, voice_id: "Samantha" }), false);
  const numeric = { fetch_ms: 86400000, session_ms: 86400000, first_infer_ms: 86400000, handshake_ms: 86400000,
    drag_ms: 86400000, attempt: 10, os_major: 99, index: 100000, count: 1000000, chars: 1000000,
    chars_added: 1000000, chars_removed: 1000000 };
  for (const [key, max] of Object.entries(numeric)) {
    assert.equal(eventSchema.numeric[key], max, key);
    for (const v of [0, max]) assert.ok(validEvent({ ...ev, [key]: v }), key);
    for (const v of [-1, max + 1, 1.5, "1", NaN]) assert.equal(validEvent({ ...ev, [key]: v }), false, key + "=" + v);
  }
  for (const key of ["on", "drag", "online", "webview", "debug"]) {
    assert.ok(eventSchema.binary.has(key));
    for (const v of [true, false]) assert.ok(validEvent({ ...ev, [key]: v }));
    for (const v of [1, "true", null]) assert.equal(validEvent({ ...ev, [key]: v }), false);
  }
  // Reused fields keep their existing rules.
  assert.ok(validEvent({ ...ev, status: 599, backend: "wasm", cache: true, bytes_mb: 82, load_ms: 1, verify_ms: 1, decode_ms: 1 }));
  assert.equal(validEvent({ ...ev, status: 600 }), false);
});

// Area lists can be empty early on. Borrow one synthetic label for a test and
// remove it again so the real vocabulary is unchanged.
function withControl(fn) {
  const id = "voice.schema_test_only";
  const had = CONTROL_SET.has(id);
  CONTROL_SET.add(id);
  return Promise.resolve().then(() => fn(id)).finally(() => { if (!had) CONTROL_SET.delete(id); });
}

test("a full control event validates and basic reports never carry controls", () => withControl((id) => {
  const control = { ...base(), event: "control", action: id, on: true, rate_pct: 125,
    position_s: 42, jump_s: 5, direction: "forward", drag: true, drag_ms: 900, voice_id: "af_heart",
    requested: "auto", model: "small", chars: 120, chars_added: 10, chars_removed: 2, index: 3, count: 9 };
  assert.ok(validEvent(control));
  assert.ok(validEvent({ ...control, basic: false }));
  assert.equal(validEvent({ ...control, basic: true }), false);
  assert.equal(validEvent({ ...control, text: "hello" }), false);
  assert.equal(validEvent({ ...control, label: "Play" }), false);
  assert.equal(validEvent({ ...control, voice_id: "Samantha" }), false);
}));

test("err_msg is accepted only scrubbed, only on detailed error events", () => {
  const ok = errorEvent({ err_msg: "Fetch <url> failed" });
  assert.ok(validEvent(ok));
  for (const bad of [
    "Fetch https://cdn.example.com/kokoro.onnx failed", "mail robin@example.com", 'said "hi"', "C:\\Users\\Robin",
    "Request 0123abcdef9876 failed", "caf\u00e9", "x".repeat(161), "", 7, " padded", "a://b",
  ]) assert.equal(validEvent({ ...ok, err_msg: bad }), false, JSON.stringify(bad));
  assert.equal(validEvent({ ...ok, basic: true }), false);
  assert.equal(validEvent({ ...ok, event: "model_load", action: "failed" }), false);
  assert.equal(validEvent({ ...ok, event: "run_finished", action: "failed" }), false);
  // Without err_msg the same events are fine, including basic ones.
  const { err_msg, ...plain } = ok;
  assert.ok(validEvent({ ...plain, basic: true }));
  // errorFields output is always accepted.
  const fields = errorFields(new TypeError("Fetch https://example.com/x failed for robin@example.com"), { detail: true });
  assert.ok(validEvent(errorEvent(fields)));
});

test("stripUnsafeFields drops a bad err_msg but keeps the event", () => {
  const raw = errorEvent({ err_msg: "Open /Users/robin/Desktop/plan.txt" });
  assert.equal(validEvent(raw), false);
  stripUnsafeFields(raw);
  assert.equal("err_msg" in raw, false);
  assert.ok(validEvent(raw));
  const basic = stripUnsafeFields(errorEvent({ basic: true, err_msg: "Failed to fetch" }));
  assert.equal("err_msg" in basic, false);
  const good = stripUnsafeFields(errorEvent({ err_msg: "Failed to fetch" }));
  assert.equal(good.err_msg, "Failed to fetch");
  assert.equal(stripUnsafeFields(null), null);
});

test("collector forwards new events, strips unsafe err_msg and sends errors to Sentry", async (t) => {
  const calls = mockFetch(t);
  const env = { APP_METRICS: "on", POSTHOG_PROJECT_TOKEN: "synthetic", POSTHOG_REGION: "us", SENTRY_DSN, RELEASE_SHA: "abc", EVENT_LIMIT: { limit: async () => ({ success: true }) } };
  const err = errorEvent({ err_msg: "Out of memory: Cannot allocate Wasm memory for new instance", err_code: "wasm_memory",
    err_name: "RangeError", status: 503, host_app: "claude_ios", platform: "ios", browser: "safari", app_build: "0123456789ab",
    webview: true, os_major: 18, major: 0, device_class: "iphone", gpu_vendor: "apple" });
  const leaky = errorEvent({ action: "model_session", err_msg: "Failed at https://example.com/robin" });
  const load = { ...base(), event: "model_load", action: "failed", model_id: "kokoro", backend: "wasm", ms: 1200,
    fetch_ms: 800, err_name: "RangeError", err_code: "wasm_memory", attempt: 2, run: randomUUID() };
  const panel = { ...base(), event: "panel", action: "handshake_ok", mode: "restricted", host_app: "claude_desktop", handshake_ms: 140 };
  const ran = { ...base(), event: "run_finished", action: "failed", run: randomUUID(), stage: "load" };
  const jobs = [];
  const res = await post([err, leaky, load, panel, ran], env, jobs);
  await Promise.all(jobs);
  assert.equal(res.status, 202);
  assert.equal(res.headers.get("x-accepted-events"), "5");
  const ph = calls.find((c) => c.url.includes("posthog"));
  const rows = JSON.parse(ph.body).batch;
  assert.deepEqual(rows.map((r) => r.event), ["td_error", "td_error", "td_model_load", "td_panel", "td_run_finished"]);
  assert.equal(rows[0].properties.err_msg, "Out of memory: Cannot allocate Wasm memory for new instance");
  assert.equal("err_msg" in rows[1].properties, false);
  assert.ok(!ph.body.includes("robin"));
  assert.equal(rows[3].properties.mode, "restricted");

  // Sentry: two error events and the failed run. The model_load failure is
  // reported once, through its paired error event.
  const sentry = calls.filter((c) => c.url.includes("sentry"));
  assert.equal(sentry.length, 3);
  const items = sentry.map((c) => JSON.parse(c.body.split("\n")[2]));
  const first = items.find((i) => i.message === "td_error model_fetch wasm_memory");
  assert.ok(first);
  assert.deepEqual(first.fingerprint, ["voice", "model_fetch", "wasm_memory"]);
  assert.deepEqual(first.tags, { stage: "model_fetch", tool: "voice", surface: "web", err_name: "RangeError",
    err_code: "wasm_memory", backend: "webgpu", model_id: "kokoro", host_app: "claude_ios", platform: "ios",
    browser: "safari", device_class: "iphone", os_major: "18", major: "0", app_build: "0123456789ab", status: "503" });
  assert.deepEqual(first.extra, { err_msg: "Out of memory: Cannot allocate Wasm memory for new instance" });
  assert.equal(first.release, "abc");
  assert.equal(first.environment, "production");
  const second = items.find((i) => i.message === "td_error model_session fetch_failed");
  assert.equal(second.extra, undefined);
  for (const c of sentry) for (const id of [err.visit, err.run, leaky.visit, ran.run]) assert.ok(!c.body.includes(id));
  assert.ok(items.some((i) => i.message.includes("run_finished")));
});

test("untrusted forward JSON-escapes err_msg and builds the same Sentry error", async () => {
  const calls = [];
  const send = async (url, init) => { calls.push({ url, body: init.body }); return new Response(); };
  const odd = errorEvent({ err_msg: 'quote " back \\ line\n' });
  await forward({ POSTHOG_PROJECT_TOKEN: "t", POSTHOG_REGION: "eu", SENTRY_DSN }, [odd], send);
  assert.equal(calls.length, 2);
  assert.equal(JSON.parse(calls[0].body).batch[0].properties.err_msg, 'quote " back \\ line\n');
  const item = JSON.parse(calls[1].body.split("\n")[2]);
  assert.equal(item.message, "td_error model_fetch fetch_failed");
  assert.equal(item.extra.err_msg, 'quote " back \\ line\n');
  assert.equal(item.environment, "development");
});

test("basic panel diagnostics allow error, model_load and panel but never controls or err_msg", async (t) => {
  const calls = mockFetch(t);
  const key = randomUUID();
  const ticket = await issueTicket(key);
  const env = { APP_METRICS: "on", MCP_SESSION_KEY: key, POSTHOG_PROJECT_TOKEN: "synthetic", POSTHOG_REGION: "us" };
  const card = (extra) => ({ ...base(), surface: "panel", client: "claude", basic: true, ...extra });
  async function submit(events) {
    const jobs = [];
    const req = new Request(SITE + "/api/panel-events", { method: "POST",
      headers: { origin: "null", "content-type": "text/plain;charset=UTF-8" }, body: JSON.stringify({ ticket, events }) });
    const res = await collect(req, env, { waitUntil: (p) => jobs.push(p) }, true);
    await Promise.all(jobs);
    return res;
  }
  const accepted = [
    card({ event: "error", action: "model_fetch", err_name: "TypeError", err_code: "fetch_failed", model_id: "kokoro", host_app: "claude_ios" }),
    card({ event: "model_load", action: "fetch_done", model_id: "kokoro", fetch_ms: 900, backend: "wasm" }),
    card({ event: "panel", action: "mount", mode: "restricted", host_app: "claude_ios", webview: true }),
    card({ event: "error", action: "panel", err_name: "Error", err_code: "unknown", err_msg: "Failed to fetch" }),
  ];
  const res = await submit(accepted);
  assert.equal(res.status, 202);
  assert.equal(res.headers.get("x-accepted-events"), "4");
  const rows = JSON.parse(calls.at(-1).body).batch;
  assert.equal("err_msg" in rows[3].properties, false);
  await withControl(async (id) => {
    const r = await submit([card({ event: "control", action: id })]);
    assert.equal(r.status, 400);
    const detailed = await submit([card({ event: "control", action: id, basic: false })]);
    assert.equal(detailed.status, 202);
  });
});

test("collector caps still hold for the larger error events", async () => {
  const env = { APP_METRICS: "on" };
  const longMsg = ("Fetch <url> failed while loading the local model in a worker ").repeat(3).slice(0, 159) + "~";
  const full = () => errorEvent({ err_msg: longMsg, status: 503, host_app: "chatgpt_android", platform: "android",
    browser: "chrome", app_build: "0123456789ab", os_major: 15, gpu_vendor: "qualcomm", webview: true, debug: false,
    device_class: "android", cores: 8, ram: 8, session_ms: 1000, first_infer_ms: 500, fetch_ms: 2000 });
  const eight = Array.from({ length: 8 }, full);
  assert.ok(eight.every(validEvent));
  assert.ok(JSON.stringify(eight).length < 8192, "eight full error events fit in 8 KiB");
  assert.equal((await post(eight, env)).status, 202);
  assert.equal((await post(Array.from({ length: 9 }, full), env)).status, 400);
  assert.equal((await post([full(), { ...full(), pad: "x".repeat(8200) }], env)).status, 413);
  const limited = { ...env, EVENT_LIMIT: { limit: async () => ({ success: false }) } };
  assert.equal((await post([full()], limited)).status, 429);
});

test("asset, transfer and the webgl backend are bounded labels in basic and detailed reports", () => {
  for (const extra of [{}, { basic: true }]) {
    assert.ok(validEvent(errorEvent({ ...extra, asset: "weights", transfer: "stream", backend: "webgl", format: "audio", bytes_mb: 92 })));
    assert.ok(validEvent({ ...base(), ...extra, event: "model_load", action: "fetch_done", model_id: "yamnet",
      asset: "tokenizer", transfer: "cache", elapsed_ms: 1200 }));
    assert.ok(validEvent({ ...base(), ...extra, event: "panel", action: "ticket", on: false }));
  }
  assert.ok(!validEvent(errorEvent({ asset: "my-voice.bin" })));
  assert.ok(!validEvent(errorEvent({ transfer: "https" })));
  assert.ok(!validEvent(errorEvent({ backend: "webgl2" })));
  for (const code of ["webgl_unavailable", "webgl_context_lost", "seek_failed", "lookup_blocked", "video_unavailable"])
    assert.ok(validEvent(errorEvent({ err_code: code })), code);
  for (const name of ["FrameDenied", "VoiceHandshakeError", "VoiceSynthesisError"]) assert.ok(validEvent(errorEvent({ err_name: name })), name);
});
