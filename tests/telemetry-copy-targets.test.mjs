// Copy-target telemetry regression across ToolDrawer tools (F-EVT-1):
// - Every copyResult(...) call in src/tools/ must pass a schema-valid target
//   so /api/events never rejects copy events with HTTP 400.
// - Behavioral Find Video Moments Copy timestamps test (succeeded & failed)
//   drives real runFindMoments -> copyResult -> metrics.js -> collect() -> PostHog,
//   plus opt-out preservation.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DomElement, createStorage, settle } from "./fixtures/telemetry/identify-speakers-harness.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TOOLS_DIR = path.resolve(__dirname, "../src/tools");

const fmFake = (globalThis.findMomentsCopyFakes ??= {});

registerHooks({
  resolve(spec, context, next) {
    if (/\/find-moments\.js$/.test(context.parentURL) && spec === "./find-moments/media.js") {
      return {
        shortCircuit: true,
        format: "module",
        url:
          "data:text/javascript," +
          encodeURIComponent(`
            export const resolveOrigin = () => "https://tooldrawer.app";
            export const isAbortError = (err, sig) => Boolean(sig?.aborted || err?.name === "AbortError");
            export const createWorkerClient = () => ({
              call: async () => ({}),
              terminate() {},
            });
            export const loadVideoMetadata = async () => ({ duration: 20, width: 320, height: 180 });
            export const captureFramePng = async () => ({ blob: new Blob([new Uint8Array(8)], { type: "image/png" }), time: 1 });
            export const rasterReferenceImage = async () => ({ pixels: new Float32Array(3), preview: "" });
            export const trimMomentClip = async () => ({ blob: new Blob([new Uint8Array(8)], { type: "video/mp4" }), ext: "mp4" });
            export const fileSpan = null, findCut = async () => null, pictureSince = null, pictureAt = null, showAt = null, watchJumps = player => ({ get time() { return player.currentTime; }, async done() {} });
          `),
      };
    }
    if (/\/find-moments\.js$/.test(context.parentURL) && spec === "./find-moments/scan.js") {
      return {
        shortCircuit: true,
        format: "module",
        url:
          "data:text/javascript," +
          encodeURIComponent(`
            export const scanFrames = async (_file, _video, timestamps, _step, opts) => {
              opts?.onBatch?.();
              return globalThis.findMomentsCopyFakes.frames ?? timestamps.map((t, i) => ({
                t,
                embedding: Float32Array.from([i % 2 ? 1 : 0, i % 2 ? 0 : 1]),
                audioRms: 0.25,
                thumb: "data:image/jpeg;base64,AA==",
              }));
            };
          `),
      };
    }
    return next(spec, context);
  },
});

const { runFindMoments } = await import("../src/tools/find-moments.js");
const { validEvent } = await import("../src/worker/event-schema.js");
const { BASIC_OFF_KEY } = await import("../src/telemetry/basic.js");
const { collect } = await import("../src/worker/observability.js");
const { opened, startMetrics } = await import("../src/ui/metrics.js");

const SITE = "https://tooldrawer.app";
const win = new EventTarget();
const localStore = createStorage();
const sessionStore = createStorage();
const postedBatches = [];
let metricsBooted = false;

function bootMetrics(t, { mode = "detailed", gpc = false } = {}) {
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
    pathname: "/find-moments",
    search: "",
    hash: "",
  });
  setGlobal("history", { state: null, replaceState() {} });
  setGlobal("fetch", async (url, init) => {
    if (String(url).includes("/api/events")) postedBatches.push(JSON.parse(init.body));
    return new Response(null, { status: 202, headers: { "X-Accepted-Events": "8" } });
  });

  // Cycle metrics.js through off before enabling and during teardown so tests are order-independent.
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

  Object.defineProperty(globalThis.navigator, "globalPrivacyControl", {
    value: gpc,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis.navigator, "doNotTrack", {
    value: null,
    configurable: true,
    writable: true,
  });

  if (!metricsBooted) {
    metricsBooted = true;
    startMetrics("app", false);
  } else {
    win.dispatchEvent(new Event("storage"));
  }
  opened("find-moments", "route");

  return () => {
    win.dispatchEvent(new Event("pagehide"));
    return postedBatches.flatMap((batch) => batch);
  };
}

async function runThroughCollector(events) {
  const posthog = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("posthog")) posthog.push(...JSON.parse(init.body).batch);
    return new Response();
  };
  try {
    const env = {
      APP_METRICS: "on",
      POSTHOG_PROJECT_TOKEN: "synthetic",
      POSTHOG_REGION: "us",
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
      assert.equal(Number(res.headers.get("x-accepted-events")), batch.length);
    }
    await Promise.all(jobs);
    return posthog;
  } finally {
    globalThis.fetch = origFetch;
  }
}

function setupFindMomentsDom(t, clipboard) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const setGlobal = (name, value) => {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    t.after(() => (old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name]));
  };

  const body = new DomElement("body");
  const container = new DomElement("main");
  body.append(container);

  const createEl = (tag) => {
    const node = new DomElement(tag);
    if (tag === "canvas") {
      node.getContext = () => ({ drawImage() {} });
      node.toDataURL = () => "data:image/jpeg;base64,AA==";
    }
    return node;
  };

  setGlobal("document", {
    body,
    activeElement: null,
    visibilityState: "visible",
    referrer: "",
    hasFocus: () => false,
    addEventListener() {},
    removeEventListener() {},
    execCommand: () => false,
    createElement: createEl,
    createElementNS: (_ns, tag) => new DomElement(tag),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
  });
  setGlobal("navigator", {
    userAgent: "Mozilla/5.0 Chrome/134.0.0.0 Safari/537.36",
    platform: "MacIntel",
    maxTouchPoints: 0,
    onLine: true,
    clipboard,
  });
  setGlobal("requestAnimationFrame", () => 0);
  setGlobal("cancelAnimationFrame", () => {});
  t.mock.method(URL, "createObjectURL", () => "blob:find-moments-1");
  t.mock.method(URL, "revokeObjectURL", () => {});

  return { container };
}

function listJsFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listJsFiles(full));
    else if (entry.isFile() && entry.name.endsWith(".js")) out.push(full);
  }
  return out;
}

function extractCopyResultCalls(src) {
  const calls = [];
  for (const m of src.matchAll(/\bcopyResult\s*\(/g)) {
    // Skip the function declaration itself (`export async function copyResult(`).
    const prefix = src.slice(Math.max(0, m.index - 24), m.index);
    if (/\bfunction\s+$/.test(prefix)) continue;
    let i = m.index + m[0].length;
    let depth = 1;
    let quote = null;
    const args = [];
    let start = i;
    for (; i < src.length && depth > 0; i++) {
      const ch = src[i];
      if (quote) {
        if (ch === "\\") { i++; continue; }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") { quote = ch; continue; }
      if (ch === "(" || ch === "[" || ch === "{") depth++;
      else if (ch === ")" || ch === "]" || ch === "}") {
        depth--;
        if (depth === 0) { args.push(src.slice(start, i).trim()); break; }
      } else if (ch === "," && depth === 1) {
        args.push(src.slice(start, i).trim());
        start = i + 1;
      }
    }
    calls.push(args);
  }
  return calls;
}

test("source scan: every copyResult() call in src/tools/ (recursive) uses a schema-valid target", () => {
  const visit = crypto.randomUUID();
  const view_id = crypto.randomUUID();
  let explicitTargets = 0;
  let totalCalls = 0;

  for (const file of listJsFiles(TOOLS_DIR)) {
    const rel = path.relative(TOOLS_DIR, file);
    const src = readFileSync(file, "utf8");
    for (const args of extractCopyResultCalls(src)) {
      totalCalls++;
      if (args.length < 2) continue;
      const match = /^["']([^"']+)["']$/.exec(args[1]);
      assert.ok(match, `${rel} passes non-literal copyResult target expression: ${args[1]}`);
      const target = match[1];
      explicitTargets++;
      const event = {
        event: "action_taken",
        action: "copied",
        tool: "find-moments",
        target,
        client: "other",
        surface: "web",
        edition: "full",
        visit,
        view_id,
        seq: 1,
        elapsed_ms: 10,
        id: crypto.randomUUID(),
      };
      assert.equal(validEvent(structuredClone(event)), true, `${rel} passes invalid copyResult target "${target}"`);
    }
  }
  assert.ok(totalCalls >= 5, `expected at least 5 copyResult calls across src/tools, found ${totalCalls}`);
  assert.ok(explicitTargets >= 3, `expected at least 3 explicit copyResult targets, found ${explicitTargets}`);

  const fmSrc = readFileSync(path.join(TOOLS_DIR, "find-moments.js"), "utf8");
  assert.doesNotMatch(fmSrc, /copyResult\([^)]*"timestamps"/, 'find-moments must use schema-valid "result" target');
  assert.match(fmSrc, /copyResult\(chapters,\s*"result",\s*copyFocus\(copyBtn\),\s*isCurrent\)/);
});

test("find-moments Copy timestamps (succeeded and failed) emits schema-valid target='result' and delivers to PostHog", async (t) => {
  let failCopy = false;
  const copied = [];
  const { container } = setupFindMomentsDom(t, {
    writeText: async (text) => {
      if (failCopy) throw new DOMException("Clipboard denied", "NotAllowedError");
      copied.push(text);
    },
  });
  const flushEvents = bootMetrics(t, { mode: "detailed" });

  fmFake.frames = [
    { t: 1, embedding: Float32Array.from([1, 0, 0, 0]), audioRms: 0.4, thumb: "data:image/jpeg;base64,AA==" },
    { t: 6, embedding: Float32Array.from([0, 1, 0, 0]), audioRms: 0.6, thumb: "data:image/jpeg;base64,AA==" },
    { t: 12, embedding: Float32Array.from([0, 0, 1, 0]), audioRms: 0.5, thumb: "data:image/jpeg;base64,AA==" },
    { t: 17, embedding: Float32Array.from([0, 0, 0, 1]), audioRms: 0.3, thumb: "data:image/jpeg;base64,AA==" },
  ];

  const cleanups = [];
  const ac = new AbortController();
  const videoFile = new File([new Uint8Array(64)], "CanaryMomentsClip77.mp4", { type: "video/mp4" });
  try {
    await runFindMoments(
      {
        tool: { id: "find-moments" },
        signal: ac.signal,
        status() {},
        url: () => "blob:fm-video",
        cleanup: (fn) => cleanups.push(fn),
        show: (...nodes) => container.replaceChildren(...nodes),
        isStandalone: () => true,
        isConnected: () => false,
      },
      [videoFile],
    );

    const copyBtn = container.querySelectorAll("button").find((b) => b.textContent === "Copy timestamps");
    assert.ok(copyBtn, "Copy timestamps button must render");

    // 1. Successful Copy timestamps
    copyBtn.click();
    await settle();
    assert.equal(copyBtn.textContent, "Copied");
    assert.equal(copied.length, 1);
    assert.match(copied[0], /\d+:\d{2}/, "copied chapters should contain formatted timestamps");

    // 2. Failed Copy timestamps
    failCopy = true;
    copyBtn.click();
    await settle();
    assert.equal(copyBtn.textContent, "Copy failed");

    const sent = flushEvents();
    const actions = sent.filter((e) => e.event === "action_taken" && (e.action === "copied" || e.action === "copy_failed"));
    assert.deepEqual(actions.map((e) => [e.action, e.target]), [
      ["copied", "result"],
      ["copy_failed", "result"],
    ]);
    for (const e of sent) assert.ok(validEvent(structuredClone(e)), JSON.stringify(e));

    const posthog = await runThroughCollector(sent);
    const phCopy = posthog.filter(
      (row) => row.event === "td_action_taken" && (row.properties.action === "copied" || row.properties.action === "copy_failed"),
    );
    assert.deepEqual(
      phCopy.map((row) => [row.properties.action, row.properties.target]),
      [
        ["copied", "result"],
        ["copy_failed", "result"],
      ],
      "collector must deliver both find-moments copy events to PostHog",
    );
    assert.ok(!JSON.stringify({ sent, posthog }).includes("CanaryMomentsClip77"), "filename must not leak");
  } finally {
    ac.abort();
    for (const fn of cleanups) fn();
    delete fmFake.frames;
  }
});

test("find-moments Copy timestamps preserves GPC opt-out with zero outbound events", async (t) => {
  const copied = [];
  const { container } = setupFindMomentsDom(t, {
    writeText: async (text) => { copied.push(text); },
  });
  const flushEvents = bootMetrics(t, { mode: "basic", gpc: true });

  const cleanups = [];
  const ac = new AbortController();
  try {
    await runFindMoments(
      {
        tool: { id: "find-moments" },
        signal: ac.signal,
        status() {},
        url: () => "blob:fm-video-gpc",
        cleanup: (fn) => cleanups.push(fn),
        show: (...nodes) => container.replaceChildren(...nodes),
        isStandalone: () => true,
        isConnected: () => false,
      },
      [new File([new Uint8Array(64)], "optout-video.mp4", { type: "video/mp4" })],
    );

    const copyBtn = container.querySelectorAll("button").find((b) => b.textContent === "Copy timestamps");
    copyBtn.click();
    await settle();
    assert.equal(copyBtn.textContent, "Copied");
    assert.equal(copied.length, 1);
    assert.deepEqual(flushEvents(), [], "GPC opt-out must emit zero outbound events");
  } finally {
    ac.abort();
    for (const fn of cleanups) fn();
  }
});
