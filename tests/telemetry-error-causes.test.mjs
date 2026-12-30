// Every error names a specific cause, every run names where it ran and a failed
// run names the code of the error that ended it. Each case here used to arrive
// as err_code "unknown", with no backend, or with a run that could not be
// joined to its error without a query by run ID.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { validEvent } from "../src/worker/event-schema.js";
import { BACKENDS, ERROR_CODES, ERROR_SITES, ERROR_SITE_CODES, classifyError, errorFields, mediaErrorCode } from "../src/telemetry/vocab.js";
import { newQaRun } from "../src/telemetry/qa-run.js";
import { BASIC_DATA } from "../src/telemetry/basic.js";

// A media element's error: the browser's MediaError has only a number and an
// often empty message.
class MediaError {
  constructor(code, message = "") { this.code = code; this.message = message; }
}

let instance = 0;
const storage = () => {
  const data = new Map();
  return { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)), removeItem: k => data.delete(k) };
};
// A fake website page around a fresh copy of the real metrics module. Basic by
// default (the level most production reports come from); detailed on request.
async function page(t, { detailed = false, clock, search = "" } = {}) {
  const posts = [];
  const local = storage();
  if (detailed) local.setItem("td-metrics-v1", "on");
  const window = new EventTarget();
  const globals = {
    self: { crossOriginIsolated: false },
    window,
    innerWidth: 420,
    localStorage: local,
    sessionStorage: storage(),
    location: { search, origin: "https://tooldrawer.app", protocol: "https:" },
    navigator: { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      hardwareConcurrency: 8, maxTouchPoints: 0, onLine: true },
    fetch: async (url, init) => {
      const body = JSON.parse(init.body);
      posts.push(...(Array.isArray(body) ? body : body.events));
      return new Response(null, { status: 202 });
    },
  };
  if (clock) globals.performance = { now: () => clock.now };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => (old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]));
  }
  const m = await import(`../src/ui/metrics.js?causes=${++instance}`);
  m.startMetrics("app", false);
  const events = () => { window.dispatchEvent(new Event("pagehide")); return posts; };
  t.after(() => window.dispatchEvent(new Event("pagehide")));
  return { m, window, events };
}

for (const detailed of [false, true]) test("direct errors discard unrecognized stages and context, detailed = " + detailed, async t => {
  const { m, events } = await page(t, { detailed, search: "?td_probe=audit&td_qa_run=" + newQaRun() });
  m.opened("voice", "route");
  m.metric("error", "examplecanary", { err_code: "unknown" });
  m.metric("error", "model_fetch", { breadcrumbs: "examplecanary", context: "examplecanary",
    stack: "examplecanary", err_name: "TypeError", err_code: "fetch_failed", status: 503 });
  const sent = events();
  const direct = sent.find(e => e.event === "error" && e.action === "model_fetch");
  assert.equal(direct?.err_code, "fetch_failed");
  assert.equal(direct.status, 503);
  assert.doesNotMatch(JSON.stringify(sent), /examplecanary/);
});

test("a media element's MediaError classifies by its number, never as unknown", () => {
  const want = { 1: "aborted", 2: "fetch_failed", 3: "decode_failed", 4: "unsupported_format", 0: "media_failed", 7: "media_failed" };
  for (const [code, expected] of Object.entries(want)) {
    const fields = errorFields(new MediaError(Number(code), "PIPELINE_ERROR: blob:https://example.test/x"));
    assert.equal(fields.err_name, "MediaError");
    assert.equal(fields.err_code, expected, `MediaError ${code}`);
    assert.equal(mediaErrorCode(Number(code)), expected);
  }
  // A fixed code we set still wins over the number.
  assert.equal(classifyError({ name: "MediaError", code: "autoplay_blocked" }), "autoplay_blocked");
});

test("every catch site has a fixed id and a fallback code from the error vocabulary", () => {
  assert.ok(ERROR_SITES.length >= 10);
  for (const site of ERROR_SITES) {
    assert.match(site, /^[a-z][a-z0-9_]{0,39}$/, site);
    assert.ok(ERROR_CODES.includes(ERROR_SITE_CODES[site]), site);
    assert.notEqual(ERROR_SITE_CODES[site], "unknown", site);
  }
  assert.ok(BASIC_DATA.includes("err_site"), "err_site is a basic field");
});

// The production shapes behind err_code "unknown", one per former site.
test("each former unknown site now reports a specific code and its site, at basic level", async t => {
  const clock = { now: 0 };
  const { m, events } = await page(t, { clock });
  const cases = [
    // Speech to Text playback in a chat card: the element's raw MediaError.
    ["playback", new MediaError(3), { err_site: "review_player" }, "decode_failed"],
    ["playback", new MediaError(4), { err_site: "review_player" }, "unsupported_format"],
    // A player whose element has no MediaError.
    ["playback", new Error("Sample audio failed"), { tool: "voice", err_site: "review_player" }, "media_failed"],
    ["playback", new MediaError(2), { tool: "voice", err_site: "review_player" }, "fetch_failed"],
    // A storage API missing in a webview: a bare TypeError with no useful wording.
    ["storage", new TypeError("Cannot read properties of undefined (reading 'estimate')"), { err_site: "storage_estimate" }, "storage_blocked"],
    ["storage", new TypeError("undefined is not an object"), { err_site: "recent_tools" }, "storage_blocked"],
    ["storage", new TypeError("x is not a function"), { err_site: "voice_sample_cache" }, "cache_unavailable"],
    // A chunk that failed with wording no rule knows.
    ["network", new Error("Unable to preload CSS for /assets/a.css"), { err_site: "lazy_chunk" }, "module_load_failed"],
  ];
  for (const [stage, err, data] of cases) {
    clock.now += 3000;
    m.reportError(stage, err, data);
  }
  const errors = events().filter(e => e.event === "error");
  assert.equal(errors.length, cases.length);
  for (const [i, [stage, , data, code]] of cases.entries()) {
    assert.equal(errors[i].action, stage);
    assert.equal(errors[i].err_code, code, data.err_site);
    assert.equal(errors[i].err_site, data.err_site);
    assert.equal(errors[i].basic, true);
    assert.ok(validEvent(structuredClone(errors[i])), data.err_site);
  }
  assert.ok(!errors.some(e => e.err_code === "unknown"));
  assert.doesNotMatch(JSON.stringify(errors), /preload CSS|reading 'estimate'|blob:/, "no message at basic level");
  // The collector takes only listed sites.
  assert.equal(validEvent({ ...structuredClone(errors[0]), err_site: "Avery Quill's file" }), false);
  assert.equal(validEvent({ ...structuredClone(errors[0]), err_site: "not_a_site" }), false);
  // A code the error itself gives wins over the site's fallback.
  clock.now += 3000;
  m.reportError("storage", Object.assign(new Error("full"), { name: "QuotaExceededError" }), { err_site: "recent_tools" });
  assert.equal(events().filter(e => e.event === "error").at(-1).err_code, "quota_exceeded");
});

test("uncaught errors with no thrown value get a fixed code; the ResizeObserver notice is set apart", async t => {
  const clock = { now: 0 };
  const { m, window, events } = await page(t, { detailed: true, clock });
  const fire = (type, shape) => { clock.now += 3000; window.dispatchEvent(Object.assign(new Event(type), shape)); };
  const own = "https://tooldrawer.app/assets/app.js";
  for (let i = 0; i < 3; i++) fire("error", { error: null, filename: own, message: "ResizeObserver loop completed with undelivered notifications." });
  fire("error", { error: null, filename: own, message: "Uncaught exception from Avery Quill" });
  fire("unhandledrejection", { reason: undefined });
  fire("error", { error: null, filename: own, message: "Out of memory" });
  const sent = events();
  const errors = sent.filter(e => e.event === "error");
  assert.deepEqual(errors.map(e => [e.action, e.err_code, e.err_name]), [
    ["script", "resize_loop", "ErrorEvent"],
    ["script", "script_no_value", "ErrorEvent"],
    ["promise", "promise_no_value", "ErrorEvent"],
    ["script", "out_of_memory", "ErrorEvent"],
  ]);
  assert.equal(sent.filter(e => e.event === "issue").length, 3, "the benign notice sends no issue and leaves the three for real errors");
  assert.doesNotMatch(JSON.stringify(sent), /Avery|ResizeObserver/, "the browser's message stays on the page, even in detailed");
  assert.equal(m.uncaughtValue("error", { error: "thrown text" }), "thrown text", "a thrown value is kept as is");
});

test("a failed run names the code its error carried; a finished run does not", async t => {
  const clock = { now: 0 };
  const { m, events } = await page(t, { clock });
  // A drawer job whose error was reported, then the run ended with it.
  let finish = m.begin("upscale", "step");
  const err = Object.assign(new Error("Could not allocate memory"), { name: "RangeError" });
  m.reportError("run", err, { tool: "upscale" });
  finish("failed", { stage: "work" }, err);
  // A run that ended without an error object still names its reported cause.
  clock.now += 3000;
  finish = m.begin("cutout", "step");
  m.reportError("input_decode", new MediaError(3), { tool: "cutout" });
  finish("failed", { stage: "load" });
  // An earlier, unrelated report does not stand in for the error that ended the run.
  clock.now += 3000;
  finish = m.begin("transcribe", "sample");
  m.reportError("storage", new TypeError("x is not a function"), { tool: "transcribe", err_site: "sample_cache" });
  finish("failed", {}, Object.assign(new Error("Unable to decode audio data"), { name: "EncodingError" }));
  // The engine reports the original error and rejects with a worded one it marks reported.
  clock.now += 3000;
  finish = m.begin("voice", "script");
  m.reportError("model_fetch", Object.assign(new Error("Forbidden"), { status: 403 }), { tool: "voice" });
  const worded = Object.defineProperty(new Error("This voice could not load."), Symbol.for("td.reported"), { value: true });
  finish("failed", {}, worded);
  // A fallback that still worked is not the cause of a later success.
  clock.now += 3000;
  finish = m.begin("voice", "script");
  m.reportError("model_session", new Error("WebGPU device was lost"), { tool: "voice", fallback: true });
  finish("ready");
  const sent = events();
  const ends = sent.filter(e => e.event === "run_finished");
  const errors = sent.filter(e => e.event === "error");
  const codeOf = run => errors.find(e => e.run === run)?.err_code;
  assert.equal(ends[0].action, "failed");
  assert.equal(ends[0].err_code, "wasm_memory");
  assert.equal(ends[0].err_code, codeOf(ends[0].run), "joins its td_error by code");
  assert.equal(ends[1].err_code, "decode_failed");
  assert.equal(ends[1].err_code, codeOf(ends[1].run));
  assert.equal(ends[2].err_code, "decode_failed", "the ending error, not the earlier cache failure");
  assert.equal(ends[3].err_code, "http_403", "a worded stand-in joins the original's report");
  assert.equal(ends[3].err_code, codeOf(ends[3].run));
  assert.equal(ends[4].action, "ready");
  assert.equal(ends[4].err_code, undefined);
  for (const e of ends) assert.ok(validEvent(structuredClone(e)));
});

test("a run's last stage is readable for its failure ending", async t => {
  const { m } = await page(t);
  const finish = m.begin("upscale", "step");
  assert.equal(m.runReached("upscale"), "work");
  const timer = m.modelTimer("upscale", { backend: "wasm" });
  timer.mark("start", { tool: "upscale" });
  assert.equal(m.runReached("upscale"), "load");
  timer.done({ tool: "upscale" });
  assert.equal(m.runReached("upscale"), "infer");
  finish("failed", { stage: m.runReached("upscale") });
  assert.equal(m.runReached("upscale"), undefined);
});

test("a run that computed nothing says none, apart from an unknown backend", async t => {
  assert.ok(BACKENDS.includes("none"));
  const { m, events } = await page(t);
  const finish = m.begin("voice", "script");
  finish("ready", { backend: "none" });
  // A drawer opening its sample: no model load, no backend yet for the tool.
  m.begin("cutout", "sample")("step_complete");
  // The next run loads a model on Wasm and says so.
  let step = m.begin("cutout", "step");
  m.modelTimer("segment", { backend: "wasm" }).mark("start", { tool: "cutout" });
  step("step_complete");
  // A run that loaded a model without naming a backend stays unnamed, so coverage sees the bug.
  step = m.begin("upscale", "step");
  m.modelTimer("upscale").mark("start", { tool: "upscale" });
  step("step_complete");
  const ends = events().filter(e => e.event === "run_finished");
  assert.deepEqual(ends.map(e => [e.tool, e.backend]), [["voice", "none"], ["cutout", "none"], ["cutout", "wasm"], ["upscale", undefined]]);
  for (const end of ends) assert.ok(validEvent(structuredClone(end)));
  const voice = readFileSync(new URL("../src/tools/voice.js", import.meta.url), "utf8");
  assert.match(voice, /backend:!compute \? "none"/);
});

test("Audio Enhancer and claimed workers name their backend for every run", () => {
  const read = p => readFileSync(new URL(p, import.meta.url), "utf8");
  assert.match(read("../src/tools/sound.js"), /setBackend\("wasm", undefined, CLEAN\);/);
  assert.match(read("../src/tools/inference.js"), /let main = claim\(slotOf\(type\)\);[\s\S]{0,400}setBackend\(backendOf\(type\), undefined, ctx\?\.tool\?\.id\);/);
});

// Source scan: a storage, network or media-element failure must say which
// catch site reported it, and every listed site must be used.
const walk = dir => readdirSync(dir).flatMap(name => {
  const p = join(dir, name);
  return statSync(p).isDirectory() ? walk(p) : p.endsWith(".js") ? [p] : [];
});
const files = [...walk("src/ui"), ...walk("src/tools")];
test("every storage, network and media-element report passes a listed err_site", () => {
  const used = new Set();
  const missing = [];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/err_site:\s*"([a-z0-9_]+)"/g)) used.add(m[1]);
    for (const m of text.matchAll(/report\("storage", error, "([a-z0-9_]+)"\)/g)) used.add(m[1]);
    for (const line of text.split("\n")) {
      const direct = /reportError\(\s*"(storage|network)"/.test(line);
      const media = /reportError\(\s*"playback",[^)]*\b(audio|video|media)\.error\b/.test(line) && !/mediaError\(/.test(line);
      if ((direct || media) && !/err_site/.test(line)) missing.push(file + ": " + line.trim().slice(0, 90));
    }
  }
  assert.deepEqual(missing, [], "add a fixed err_site from ERROR_SITES to each report");
  for (const site of used) assert.ok(ERROR_SITES.includes(site), `${site} is not in ERROR_SITES`);
  assert.deepEqual(ERROR_SITES.filter(s => !used.has(s)), [], "every listed site is used");
});

for (const detailed of [false, true]) test("browser envelopes reject coercible labels at " + (detailed ? "detailed" : "basic"), async t => {
  const run = newQaRun();
  const { m, events } = await page(t, { detailed, search: "?td_probe=audit&td_qa_run=" + run });
  const label = value => ({ toString: () => value, content: [{ text: "private.example" }] });
  let entries = 0;
  m.metric("page_viewed", "home", { get ref_cat() { return ++entries === 1 ? "direct" : label("direct"); } });
  m.metric(label("page_viewed"), "home");
  m.metric("page_viewed", label("home"));
  m.opened(label("voice"), "route");
  m.opened("voice", "route");
  const sent = events();
  assert.doesNotMatch(JSON.stringify(sent), /private\.example/);
  assert.ok(sent.some(e => e.event === "tool_opened" && e.tool === "voice"));
  for (const e of sent) {
    assert.equal(e.probe, "audit");
    assert.equal(e.qa_run, run);
    for (const key of ["event", "action", "tool"]) assert.equal(typeof e[key], "string");
  }
});

for (const detailed of [false, true]) test("only fixed error labels leave the page at " + (detailed ? "detailed" : "basic"), async t => {
  const { m, events } = await page(t, { detailed, search: "?td_probe=audit&td_qa_run=" + newQaRun() });
  m.opened("voice", "route");
  const message = "file:///tmp/Avery%20Quill.wav";
  m.reportError("export", Object.assign(new TypeError(message), { code: "permission_denied" }));
  m.metric("error", "run", { err_name: "avery", err_code: "quill", err_site: "avery", err_msg: message });
  const sent = events();
  assert.ok(sent.some(e => e.event === "error" && e.err_name === "TypeError" && e.err_code === "permission_denied"));
  assert.doesNotMatch(JSON.stringify(sent), /avery|quill|file:\/\/|err_msg/i);
});
