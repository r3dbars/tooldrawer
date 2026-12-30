// Identify Speakers telemetry & event integration:
// - Schema-valid copyResult target ("result"), basic & detailed reporting
// - Failure, cancellation, recovery (in-visit Retry), save, and playback signals
// - Strict opt-out preservation (GPC, DNT, website off switch)
// - Zero content/filename/worker-message leakage across all telemetry sinks
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deferredClipboard } from "./deferred-clipboard.mjs";
import {
  audioClip,
  createStorage,
  createWorkerLoadDiarizer,
  fake,
  installHost,
  installIdentifySpeakersHooks,
  openHarness,
  settle,
  until,
} from "./fixtures/telemetry/identify-speakers-harness.mjs";

installIdentifySpeakersHooks();

const { validEvent } = await import("../src/worker/event-schema.js");
const { BASIC_FIELD_SET, BASIC_OFF_KEY, basicEvent } = await import("../src/telemetry/basic.js");
const { CONTROL_SET } = await import("../src/telemetry/controls/index.js");
const { collect } = await import("../src/worker/observability.js");
const { opened, startMetrics } = await import("../src/ui/metrics.js");

const SITE = "https://tooldrawer.app";
const source = readFileSync(new URL("../src/tools/identify-speakers.js", import.meta.url), "utf8");

// Persistent fake window + storage initialized once so the shared metrics.js
// instance can be switched cleanly between basic, detailed, and opted-out modes
// via `storage` events without restarting the module.
const win = new EventTarget();
const localStore = createStorage();
const sessionStore = createStorage();
const postedBatches = [];
let metricsBooted = false;

function bootWebsiteMetrics(t, { mode = "basic", gpc = false, dnt = null } = {}) {
  localStore.clear();
  sessionStore.clear();
  postedBatches.length = 0;

  const savedGlobals = [];
  const setGlobal = (name, value) => {
    savedGlobals.push([name, Object.getOwnPropertyDescriptor(globalThis, name)]);
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  };

  setGlobal("window", win);
  setGlobal("self", { crossOriginIsolated: true, Worker() {} });
  setGlobal("innerWidth", 1280);
  setGlobal("localStorage", localStore);
  setGlobal("sessionStorage", sessionStore);
  setGlobal("location", {
    origin: SITE,
    hostname: "tooldrawer.app",
    protocol: "https:",
    pathname: "/identify-speakers",
    search: "",
    hash: "",
  });
  setGlobal("history", { state: null, replaceState() {} });
  setGlobal("fetch", async (url, init) => {
    if (String(url).includes("/api/events")) {
      const parsed = JSON.parse(init.body);
      postedBatches.push(parsed);
    }
    return new Response(null, { status: 202, headers: { "X-Accepted-Events": "8" } });
  });

  // Always cycle metrics.js through off first so consecutive basic tests get a
  // fresh visit, seq, queue, spent budget, and 2-second error-dedupe table.
  const disableMetrics = () => {
    localStore.clear();
    sessionStore.clear();
    localStore.setItem(BASIC_OFF_KEY, "off");
    if (metricsBooted) win.dispatchEvent(new Event("storage"));
  };
  disableMetrics();
  localStore.clear();
  sessionStore.clear();
  postedBatches.length = 0;

  // Single teardown callback ensures metrics.js is disabled BEFORE globals restore.
  t.after(() => {
    disableMetrics();
    for (const [name, old] of savedGlobals.reverse()) {
      if (old) Object.defineProperty(globalThis, name, old);
      else delete globalThis[name];
    }
  });

  if (mode === "detailed") {
    localStore.setItem("td-metrics-v1", "on");
    localStore.setItem("td-metrics-v1-epoch", "ep-" + Math.random().toString(16).slice(2, 10));
  } else if (mode === "off") {
    localStore.setItem(BASIC_OFF_KEY, "off");
  }

  // Update privacy flags on current navigator before syncing metrics.
  Object.defineProperty(globalThis.navigator, "globalPrivacyControl", {
    value: gpc,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis.navigator, "doNotTrack", {
    value: dnt,
    configurable: true,
    writable: true,
  });

  if (!metricsBooted) {
    metricsBooted = true;
    startMetrics("app", false);
  } else {
    win.dispatchEvent(new Event("storage"));
  }
  opened("identify-speakers", "route");

  const flushEvents = () => {
    win.dispatchEvent(new Event("pagehide"));
    return postedBatches.flatMap((batch) => batch);
  };
  return { flushEvents };
}

async function runThroughCollector(events) {
  const forwarded = { posthog: [], sentry: [] };
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("posthog")) forwarded.posthog.push(...JSON.parse(init.body).batch);
    if (String(url).includes("sentry")) forwarded.sentry.push(init.body);
    return new Response();
  };
  try {
    const SENTRY_DSN = "https://" + "a".repeat(32) + "@o42.ingest.us.sentry.io/101";
    const env = {
      APP_METRICS: "on",
      POSTHOG_PROJECT_TOKEN: "synthetic",
      POSTHOG_REGION: "us",
      SENTRY_DSN,
      RELEASE_SHA: "abc12345",
      EVENT_LIMIT: { limit: async () => ({ success: true }) },
    };
    const jobs = [];
    for (let i = 0; i < events.length; i += 8) {
      const batch = JSON.parse(JSON.stringify(events.slice(i, i + 8)));
      const req = new Request(SITE + "/api/events", {
        method: "POST",
        headers: { origin: SITE, "content-type": "application/json" },
        body: JSON.stringify(batch),
      });
      const res = await collect(req, env, { waitUntil: (p) => jobs.push(p) });
      assert.equal(res.status, 202, `collector rejected batch: ${JSON.stringify(batch)}`);
      assert.equal(Number(res.headers.get("x-accepted-events")), batch.length, "every event in batch must be accepted");
    }
    await Promise.all(jobs);
    return forwarded;
  } finally {
    globalThis.fetch = origFetch;
  }
}

test("source scan: identify-speakers.js uses valid control IDs, valid copy target, and never passes content to telemetry", () => {
  assert.doesNotMatch(source, /copyResult\([^)]*"speakers"/, 'copyResult must use schema-valid "result" target');
  assert.match(source, /copyResult\(text,\s*"result",\s*copyFocus\(copyBtn\),\s*isCurrent\)/);

  for (const [, id] of source.matchAll(/\bcontrol\(\s*"([^"]+)"/g)) {
    assert.ok(CONTROL_SET.has(id), `invalid control id: ${id}`);
  }

  for (const m of source.matchAll(/\breportError\(([^;]*?)\);/gs)) {
    const args = m[1];
    assert.doesNotMatch(args, /mediaFile\.name|picked\.name|transcriptFile\.name|nameInput\.value|formatSpeakers/, args);
  }
});

test("a cancelled Copy cannot report an output error on the next tool", async t => {
  const h = await openHarness(t);
  const { flushEvents } = bootWebsiteMetrics(t, { mode: "detailed" });
  await h.load();
  const { writes, fallbacks } = deferredClipboard({ allowFallback: true });
  const pending = h.findBtn("Copy").onclick();
  h.drawer.onDeactivate();
  opened("voice", "switch");
  writes[0].reject(new DOMException("Blocked", "NotAllowedError"));
  await pending;
  const events = flushEvents();
  assert.ok(events.some(e => e.event === "tool_opened" && e.tool === "voice"));
  assert.deepEqual(fallbacks, []);
  assert.ok(!events.some(e => e.event === "error" && e.action === "output"));
  assert.ok(!events.some(e => e.action === "copy_failed"));
});

test("detailed telemetry: Copy (succeeded and failed) emits schema-valid target='result' and zero content", async (t) => {
  let failCopy = false;
  const h = await openHarness(t, {
    standalone: true,
    clipboard: {
      writeText: async (text) => {
        if (failCopy) throw new DOMException("Clipboard denied", "NotAllowedError");
        h.copied.push(text);
      },
    },
  });
  const { flushEvents } = bootWebsiteMetrics(t, { mode: "detailed" });
  fake.runDiarizationInWorker = createWorkerLoadDiarizer({ cached: true });

  await h.load("canary-copy-clip.wav");
  h.renameFirst("CanaryCopySpeaker88");

  // 1. Successful Copy
  h.findBtn("Copy").click();
  await settle();
  assert.equal(h.findBtn("Copy") ?? h.findBtn("Copied"), h.container.querySelectorAll("button").find((b) => b.textContent === "Copied"));
  assert.ok(h.copied[0].includes("CanaryCopySpeaker88"), "copied text should contain the renamed speaker locally");

  // 2. Failed Copy
  failCopy = true;
  h.container.querySelectorAll("button").find((b) => b.textContent === "Copied").click();
  await settle();
  assert.ok(h.container.querySelectorAll("button").find((b) => b.textContent === "Copy failed"));

  const sent = flushEvents();
  assert.ok(sent.some(e => e.event === "error" && e.action === "output" && e.tool === "identify-speakers"));
  const actions = sent.filter((e) => e.event === "action_taken" && (e.action === "copied" || e.action === "copy_failed"));
  assert.deepEqual(actions.map((e) => [e.action, e.target]), [
    ["copied", "result"],
    ["copy_failed", "result"],
  ]);
  for (const e of sent) {
    assert.ok(validEvent(structuredClone(e)), `collector rejected event: ${JSON.stringify(e)}`);
  }
  const forwarded = await runThroughCollector(sent);
  const phCopy = forwarded.posthog.filter(
    (row) => row.event === "td_action_taken" && (row.properties.action === "copied" || row.properties.action === "copy_failed"),
  );
  assert.deepEqual(
    phCopy.map((row) => [row.properties.action, row.properties.target]),
    [
      ["copied", "result"],
      ["copy_failed", "result"],
    ],
    "collector must deliver both copy events to PostHog",
  );
  const blob = JSON.stringify({ sent, forwarded });
  assert.ok(!blob.includes("CanaryCopySpeaker88"), "speaker name leaked");
  assert.ok(!blob.includes("canary-copy-clip"), "filename leaked");
});

test("basic telemetry: post-ready model_infer failure reports model_infer once without worker message leak or duplicate error:run", async (t) => {
  const h = await openHarness(t, { standalone: true });
  const { flushEvents } = bootWebsiteMetrics(t, { mode: "basic" });
  fake.runDiarizationInWorker = createWorkerLoadDiarizer({
    cached: true,
    failAt: "model_infer",
    failError: Object.assign(new Error("ORT failure on /Users/secret/CanaryWorkerClip.wav"), {
      code: "inference_failed",
      stage: "model_infer",
    }),
  });

  h.drawer.acceptFiles([audioClip("CanaryWorkerClip.wav")]);
  await until(() => h.entries.some((e) => e.event === "run_finished" && e.action === "failed"), "failed run");

  const sent = flushEvents();
  for (const e of sent) {
    assert.equal(e.basic, true, `non-basic event emitted in basic mode: ${JSON.stringify(e)}`);
    assert.ok(basicEvent(e.event, e.action), `disallowed basic event: ${e.event}/${e.action}`);
    for (const k of Object.keys(e)) assert.ok(BASIC_FIELD_SET.has(k), `disallowed basic field ${k}`);
    assert.ok(validEvent(structuredClone(e)), `invalid event: ${JSON.stringify(e)}`);
  }

  const errors = sent.filter((e) => e.event === "error");
  assert.equal(errors.length, 1, `expected exactly one td_error, got ${JSON.stringify(errors)}`);
  assert.equal(errors[0].action, "model_infer");
  assert.equal(errors[0].model_id, "nemotron_diarize");
  assert.equal(errors[0].backend, "wasm");
  assert.equal(errors[0].err_code, "inference_failed");
  assert.equal("err_msg" in errors[0], false, "basic error must never carry err_msg");

  const finished = sent.find((e) => e.event === "run_finished");
  assert.equal(finished.action, "failed");
  assert.equal(finished.err_code, "inference_failed");

  const forwarded = await runThroughCollector(sent);
  assert.ok(!JSON.stringify({ sent, forwarded }).includes("CanaryWorkerClip"));
});

test("detailed telemetry: post-ready worker failure never forwards raw worker error message in err_msg", async (t) => {
  const h = await openHarness(t, { standalone: true });
  const { flushEvents } = bootWebsiteMetrics(t, { mode: "detailed" });
  fake.runDiarizationInWorker = createWorkerLoadDiarizer({
    cached: true,
    failAt: "worker_post_ready",
    failError: Object.assign(new Error("Crash processing CanarySecretPath-9912"), {
      code: "worker_failed",
      stage: "worker",
    }),
  });

  h.drawer.acceptFiles([audioClip("CanarySecretPath-9912.wav")]);
  await until(() => h.entries.some((e) => e.event === "run_finished" && e.action === "failed"), "worker failure");

  assert.match(h.notice().textContent, /stopped.*again.*same file/);
  assert.doesNotMatch(JSON.stringify([h.notice().textContent, h.entries]), /CanarySecretPath/);
  const sent = flushEvents();
  const errors = sent.filter((e) => e.event === "error");
  assert.equal(errors.length, 1);
  assert.equal(errors[0].action, "worker");
  assert.equal(errors[0].err_code, "worker_failed");
  assert.equal("err_msg" in errors[0], false, "raw worker error message must never be sent even in detailed mode");

  const forwarded = await runThroughCollector(sent);
  assert.ok(!JSON.stringify({ sent, forwarded }).includes("CanarySecretPath"));
});

test("detailed telemetry: non-coded post-ready worker RangeError classifies to out_of_memory without leaking message", async (t) => {
  const h = await openHarness(t, { standalone: true });
  const { flushEvents } = bootWebsiteMetrics(t, { mode: "detailed" });
  fake.runDiarizationInWorker = createWorkerLoadDiarizer({
    cached: true,
    failAt: "model_infer",
    failError: Object.assign(new RangeError("Array buffer allocation failed for CanaryOomClip88.wav"), {
      stage: "model_infer",
    }),
  });

  h.drawer.acceptFiles([audioClip("CanaryOomClip88.wav")]);
  await until(() => h.entries.some((e) => e.event === "run_finished" && e.action === "failed"), "oom worker failure");

  const sent = flushEvents();
  const errors = sent.filter((e) => e.event === "error");
  assert.equal(errors.length, 1);
  assert.equal(errors[0].action, "model_infer");
  assert.equal(errors[0].err_name, "RangeError");
  assert.equal(errors[0].err_code, "out_of_memory");
  assert.equal("err_msg" in errors[0], false, "worker message must never be forwarded");

  const finished = sent.find((e) => e.event === "run_finished");
  assert.equal(finished.action, "failed");
  assert.equal(finished.err_code, "out_of_memory");

  const forwarded = await runThroughCollector(sent);
  assert.ok(!JSON.stringify({ sent, forwarded }).includes("CanaryOomClip88"));
});

test("telemetry: failure -> in-visit Retry recovery -> browser save covers failure, recovery, and save signals cleanly", async (t) => {
  const h = await openHarness(t, { standalone: true });
  const { flushEvents } = bootWebsiteMetrics(t, { mode: "detailed" });

  // Attempt 1: pre-ready model_fetch failure (reported once by workerLoad).
  fake.runDiarizationInWorker = createWorkerLoadDiarizer({ cached: false, failAt: "model_fetch" });
  h.drawer.acceptFiles([audioClip("retry-clip.wav")]);
  await until(() => h.entries.some((e) => e.event === "run_finished" && e.action === "failed"), "first run failed");

  // Attempt 2: Retry succeeds and user saves JSON.
  fake.runDiarizationInWorker = createWorkerLoadDiarizer({ cached: true });
  h.findBtn("Download again").click();
  await until(() => h.container.querySelector(".is-root") && !h.container.querySelector(".output").inert, "retry succeeded");

  h.findBtn("Save JSON").click();
  await settle();

  const sent = flushEvents();
  const starts = sent.filter((e) => e.event === "run_started");
  const finishes = sent.filter((e) => e.event === "run_finished");
  const fetchErrors = sent.filter((e) => e.event === "error" && e.action === "model_fetch");
  const runErrors = sent.filter((e) => e.event === "error" && e.action === "run");
  const exports = sent.filter((e) => e.event === "export");
  const ttfvs = sent.filter((e) => e.event === "ttfv");

  assert.equal(starts.length, 2, "two runs (initial + Retry)");
  assert.equal(starts[1].retry, true);
  assert.equal(starts[1].retry_of, starts[0].run, "Retry links back to failed run ID in detailed mode");
  assert.deepEqual(finishes.map((e) => e.action), ["failed", "step_complete"]);
  assert.equal(fetchErrors.length, 1, "model_fetch reported once");
  assert.equal(runErrors.length, 0, "no duplicate error:run after workerLoad.fail");
  assert.equal(ttfvs.length, 1);
  assert.equal(ttfvs[0].action, "first_result");
  assert.deepEqual(exports.map((e) => e.action), ["requested", "browser_started"]);
  assert.equal(exports[0].format, "application");

  for (const e of sent) assert.ok(validEvent(structuredClone(e)), JSON.stringify(e));
  await runThroughCollector(sent);
});

test("telemetry: pre-ready and post-ready user cancellations emit expected cancelled signals with zero td_error", async (t) => {
  // 1. Pre-ready cancellation during model fetch emits model_load:cancelled + run_finished:cancelled + 0 td_error.
  await t.test("pre-ready fetch cancellation", async (t) => {
    const h = await openHarness(t, { standalone: true });
    const { flushEvents } = bootWebsiteMetrics(t, { mode: "basic" });

    let holdStarted;
    const started = new Promise((r) => { holdStarted = r; });
    fake.runDiarizationInWorker = createWorkerLoadDiarizer({
      cached: false,
      holdAt: "fetch",
      hold: (signal) =>
        new Promise((_, reject) => {
          holdStarted();
          signal.addEventListener("abort", () => reject(Object.assign(new Error("Cancelled"), { name: "AbortError" })), { once: true });
        }),
    });

    h.drawer.acceptFiles([audioClip("cancel-fetch.wav")]);
    await started;
    h.findBtn("Cancel").click();
    await settle();

    const sent = flushEvents();
    const loads = sent.filter((e) => e.event === "model_load");
    const finishes = sent.filter((e) => e.event === "run_finished");
    const errors = sent.filter((e) => e.event === "error");
    assert.ok(loads.some((e) => e.action === "cancelled"), `expected model_load:cancelled, got ${JSON.stringify(loads)}`);
    assert.deepEqual(finishes.map((e) => e.action), ["cancelled"]);
    assert.equal(errors.length, 0, "user cancellation must not emit td_error");
    for (const e of sent) assert.ok(validEvent(structuredClone(e)), JSON.stringify(e));
    await runThroughCollector(sent);
  });

  // 2. Post-ready cancellation during inference emits run_finished:cancelled without model_load:cancelled or td_error.
  await t.test("post-ready inference cancellation", async (t) => {
    const h = await openHarness(t, { standalone: true });
    const { flushEvents } = bootWebsiteMetrics(t, { mode: "basic" });

    let holdStarted;
    const started = new Promise((r) => { holdStarted = r; });
    fake.runDiarizationInWorker = createWorkerLoadDiarizer({
      cached: true,
      holdAt: "infer",
      hold: (signal) =>
        new Promise((_, reject) => {
          holdStarted();
          signal.addEventListener("abort", () => reject(Object.assign(new Error("Cancelled"), { name: "AbortError" })), { once: true });
        }),
    });

    h.drawer.acceptFiles([audioClip("cancel-infer.wav")]);
    await started;
    h.findBtn("Cancel").click();
    await settle();

    const sent = flushEvents();
    const loads = sent.filter((e) => e.event === "model_load");
    const finishes = sent.filter((e) => e.event === "run_finished");
    const errors = sent.filter((e) => e.event === "error");
    assert.ok(loads.some((e) => e.action === "ready"), "model reached ready before cancel");
    assert.equal(loads.some((e) => e.action === "cancelled"), false, "ready load must not emit model_load:cancelled");
    assert.deepEqual(finishes.map((e) => e.action), ["cancelled"]);
    assert.equal(errors.length, 0, "user cancellation must not emit td_error");
    for (const e of sent) assert.ok(validEvent(structuredClone(e)), JSON.stringify(e));
    await runThroughCollector(sent);
  });
});

test("telemetry: initial-drop transcript read and parse failures report input_read/input_decode once without leaking content", async (t) => {
  const h = await openHarness(t, { standalone: true });
  const { flushEvents } = bootWebsiteMetrics(t, { mode: "detailed" });
  fake.runDiarizationInWorker = createWorkerLoadDiarizer({ cached: true });

  // 1. Initial drop with unreadable transcript file -> input_read once, no duplicate error:run.
  const unreadableInitial = {
    name: "CanaryInitialReadFail.srt",
    size: 64,
    type: "application/x-subrip",
    arrayBuffer: () => Promise.reject(new DOMException("Permission denied on CanaryInitialReadFail.srt", "NotReadableError")),
  };
  h.drawer.acceptFiles([audioClip("meeting.wav"), unreadableInitial]);
  await until(() => h.entries.some((e) => e.event === "run_finished" && e.action === "failed"), "initial read failure");

  // 2. Initial drop with broken JSON containing canary text -> input_decode once, run_finished.err_code=bad_format.
  const badInitialTx = new File(
    ['{"chunks": [CanaryTranscriptSecret4411'],
    "CanaryTranscriptFile.json",
    { type: "application/json" },
  );
  h.drawer.acceptFiles([audioClip("meeting2.wav"), badInitialTx]);
  await until(
    () => h.entries.filter((e) => e.event === "run_finished" && e.action === "failed").length === 2,
    "initial parse failure",
  );
  assert.match(h.notice().textContent, /JSON.*SRT.*VTT.*recording alone/);
  assert.equal(h.findBtn("Identify again").hidden, true);
  assert.doesNotMatch(JSON.stringify([h.notice().textContent, h.entries]), /Canary/);

  const sent = flushEvents();
  const readErrors = sent.filter((e) => e.event === "error" && e.action === "input_read");
  const decodeErrors = sent.filter((e) => e.event === "error" && e.action === "input_decode");
  const runErrors = sent.filter((e) => e.event === "error" && e.action === "run");
  const finishes = sent.filter((e) => e.event === "run_finished" && e.action === "failed");
  assert.equal(readErrors.length, 1, "initial unreadable transcript reports error:input_read once");
  assert.equal(readErrors[0].err_name, "NotReadableError");
  assert.equal(decodeErrors.length, 1, "initial parse failure reports error:input_decode once");
  assert.equal(decodeErrors[0].err_code, "bad_format");
  assert.equal(runErrors.length, 0, "initial transcript failures must not duplicate error:run");
  assert.equal(finishes[1].err_code, "bad_format", "run_finished inherits bad_format from initial parse error");

  const forwarded = await runThroughCollector(sent);
  const dump = JSON.stringify({ sent, forwarded });
  for (const secret of ["CanaryInitialReadFail", "CanaryTranscriptSecret4411", "CanaryTranscriptFile"]) {
    assert.ok(!dump.includes(secret), `leaked ${secret}`);
  }
});

test("telemetry: post-load attachTranscriptFile read and parse failures report input_decode/input_read without leaking content", async (t) => {
  const h = await openHarness(t, { standalone: true });
  const { flushEvents } = bootWebsiteMetrics(t, { mode: "detailed" });
  fake.runDiarizationInWorker = createWorkerLoadDiarizer({ cached: true });

  await h.load("meeting.wav");

  // 1. Attach broken JSON transcript -> reports input_decode once (not suppressed by 2s dedupe).
  const txInput = h.container.querySelector(".is-toolbar-actions input");
  txInput.files = [new File(['{"segments": [CanaryAttachSecret5522'], "CanaryAttachFile.json", { type: "application/json" })];
  await txInput.onchange();
  assert.equal(h.inlineNote().hidden, false);
  assert.match(h.inlineNote().textContent, /JSON.*SRT.*VTT.*timestamps/);
  assert.doesNotMatch(h.inlineNote().textContent, /Canary|SyntaxError|Invalid transcript JSON/);

  // 2. Attach unreadable transcript -> reports input_read once.
  const unreadableTx = {
    name: "CanaryUnreadable.srt",
    arrayBuffer: () => Promise.reject(new DOMException("Permission denied on CanaryUnreadable.srt", "NotReadableError")),
  };
  const txInput2 = h.container.querySelector(".is-toolbar-actions input");
  txInput2.files = [unreadableTx];
  await txInput2.onchange();
  assert.equal(h.inlineNote().hidden, false);
  assert.doesNotMatch(JSON.stringify([h.inlineNote().textContent, h.entries]), /Canary/);

  const sent = flushEvents();
  const decodeErrors = sent.filter((e) => e.event === "error" && e.action === "input_decode");
  const readErrors = sent.filter((e) => e.event === "error" && e.action === "input_read");
  assert.equal(decodeErrors.length, 1, "attachTranscriptFile parse failure must emit error:input_decode");
  assert.equal(decodeErrors[0].err_code, "bad_format");
  assert.equal(readErrors.length, 1, "attachTranscriptFile read failure must emit error:input_read");
  assert.equal(readErrors[0].err_name, "NotReadableError");

  const forwarded = await runThroughCollector(sent);
  const dump = JSON.stringify({ sent, forwarded });
  for (const secret of ["CanaryAttachSecret5522", "CanaryAttachFile", "CanaryUnreadable"]) {
    assert.ok(!dump.includes(secret), `leaked ${secret}`);
  }
});

test("telemetry: CSP blob: media error recovered by PCM fallback stops transport playback error; unrecoverable error still reports", async (t) => {
  const h = await openHarness(t, { standalone: true });
  const { flushEvents } = bootWebsiteMetrics(t, { mode: "basic" });
  fake.runDiarizationInWorker = createWorkerLoadDiarizer({ cached: true });

  // 1. PCM fallback succeeds without removing src -> proves stopImmediatePropagation() blocks transport.js,
  //    both on activation and on a subsequent error while usingPcmFallback is active.
  let fallbackCalls = 0;
  fake.installPcmFallbackPlayer = () => {
    fallbackCalls++;
    return true;
  };
  await h.load("csp-clip.wav");
  const audio1 = h.container.querySelector("audio");
  audio1.error = { code: 4 };
  audio1.dispatchEvent(new Event("error"));
  audio1.dispatchEvent(new Event("error"));
  await settle();
  assert.equal(fallbackCalls, 1, "PCM fallback activates once");
  assert.equal(h.entries.filter((e) => e.event === "error" && e.action === "playback").length, 0);

  // 2. PCM fallback unavailable -> genuine playback error propagates to transport.js and reports error:playback.
  h.findBtn("Start over").click();
  fake.installPcmFallbackPlayer = () => false;
  await h.load("broken-playback.wav");
  const audio2 = h.container.querySelector("audio");
  audio2.error = { code: 3 };
  audio2.dispatchEvent(new Event("error"));
  await settle();

  const sent = flushEvents();
  const pbErrors = sent.filter((e) => e.event === "error" && e.action === "playback");
  assert.equal(pbErrors.length, 1);
  assert.equal(pbErrors[0].err_name, "MediaError");
  assert.equal(pbErrors[0].err_code, "decode_failed");
  for (const e of sent) assert.ok(validEvent(structuredClone(e)), JSON.stringify(e));
  await runThroughCollector(sent);
});

test("opt-out preservation: GPC, DNT, and website off switch emit zero outbound events while preserving all user flows", async (t) => {
  for (const [label, opts] of [
    ["GPC", { mode: "basic", gpc: true }],
    ["DNT", { mode: "basic", dnt: "1" }],
    ["off-switch", { mode: "off" }],
  ]) {
    await t.test(label, async (t) => {
      const h = await openHarness(t, { standalone: true });
      const { flushEvents } = bootWebsiteMetrics(t, opts);
      fake.runDiarizationInWorker = createWorkerLoadDiarizer({ cached: true });

      await h.load("optout-clip.wav");
      h.renameFirst("OptOutHost");
      h.assertProtected(`unsaved guard works with ${label}`);
      h.findBtn("Copy").click();
      await settle();
      assert.ok(h.copied.some((c) => c.includes("OptOutHost")), `copy works with ${label}`);

      // Host decline still preserves edits under opt-out.
      const host = installHost(t, { handler: (c) => c.resolve({ isError: false }) });
      h.findBtn("Save JSON").click();
      await settle();
      h.dialogBtn("Cancel", h.hostSaveDialog()).click();
      await settle();
      h.assertProtected(`host decline keeps edits under ${label}`);

      // Host confirmation clears edits under opt-out.
      h.findBtn("Save JSON").click();
      await settle();
      h.dialogBtn("Save", h.hostSaveDialog()).click();
      await until(() => host.calls.length === 1, "host downloadFile under opt-out");
      await settle();
      h.assertNotProtected(`host confirm clears edits under ${label}`);

      const sent = flushEvents();
      assert.deepEqual(sent, [], `expected zero outbound events under ${label}, got ${JSON.stringify(sent)}`);
    });
  }
});
