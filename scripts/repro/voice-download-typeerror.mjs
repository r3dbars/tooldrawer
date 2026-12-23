// Reproduce a field failure: on iPhone the first Kokoro weights download can fail with a
// TypeError whose wording the classifier does not know, so it is reported as `unknown`. It was
// seen in Safari, the ChatGPT app and the Claude app. A second load in the same visit worked.
//
// The Fetch spec rejects every network failure with a TypeError. Chrome words it "Failed to
// fetch". WebKit words it after the iOS network error ("cancelled", "Could not connect to the
// server.", ...). This replays that shape through the real engine (src/tools/engine.js) with a
// fake worker, the way tests/engine.test.mjs does, and measures what the person gets.
//
//   node scripts/repro/voice-download-typeerror.mjs [--json] [--scores]
//
// Exit 0 when every case passes, 1 when any fails. --scores appends `repro.voice-download`
// records at HEAD for `npm run score -- compare`. Labels and counts only.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readArgs } from "../args.mjs";
import { appendScores, score } from "../loop/contracts.mjs";

// --case is how this script starts itself for one case.
const args = readArgs(null, import.meta, { json: { type: "boolean" }, scores: { type: "boolean" }, case: { type: "string" } });
const { createEngine, modelError } = await import("../../src/tools/engine.js");
const { onDiagnostic } = await import("../../src/ui/metrics.js");

// Wordings WebKit uses for network failures that the classifier does not name.
// The real field message was not captured, so the fix must not depend on any one of them.
const WEBKIT_NETWORK = ["cancelled", "Could not connect to the server.", "The operation couldn’t be completed."];
const failure = (message, name = "TypeError") => ({ error: message, errorName: name, errorStage: "model_fetch", errorAsset: "weights" });
const voice = { text: "Hello.", voice: "af_heart" };

function install({ gpu, onLine, respond }) {
  const workers = [], requests = [];
  const adapter = { features: new Set(["shader-f16"]), info: {} };
  const nav = { userAgent: "iPhone", maxTouchPoints: 5, ...(gpu && { gpu: { requestAdapter: async () => adapter } }), ...(onLine === false && { onLine: false }) };
  class Worker {
    constructor() { workers.push(this); queueMicrotask(() => this.reply({ started: true })); }
    reply(data) { this.onmessage({ data }); }
    postMessage(data) { requests.push(data); respond(this, workers.length, data); }
    terminate() { this.stopped = true; }
  }
  const saved = {};
  for (const [name, value] of Object.entries({ navigator: nav, Worker })) {
    saved[name] = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
  }
  const restore = () => { for (const [n, d] of Object.entries(saved)) d ? Object.defineProperty(globalThis, n, d) : delete globalThis[n]; };
  return { workers, requests, restore };
}

// One cold load: the first worker fails with `first`, later workers load and speak,
// unless `always` makes every worker fail the same way.
async function runCase({ message, name = "TypeError", gpu = false, always = false, onLine }) {
  const entries = [];
  const stop = onDiagnostic(e => entries.push(e));
  const env = install({ gpu, onLine, respond(w, n) {
    if (n === 1 || always) return w.reply(failure(message, name));
    w.reply({ progress: { phase: "ready", load_ms: 40 } });
    w.reply({ result: "ok" });
  } });
  let result, error;
  try {
    const engine = createEngine("voice", { allowIPhoneGPU: gpu });
    result = await engine.run(voice).catch(e => { error = e; });
    return {
      recovered: result === "ok",
      downloads: env.requests.length,
      gpu_kept: env.requests.every(r => r.gpu === gpu),
      // td_error and the failed load record both carry the code.
      codes: entries.filter(e => (e.event === "error" && e.action === "model_fetch") || (e.event === "model_load" && e.action === "failed"))
        .map(e => e.fields?.err_code),
      advice: error ? /Check your connection/.test(modelError(error)) : null,
    };
  } finally {
    stop();
    env.restore();
  }
}

// The page sends at most a few error reports per view, so each case runs in its own process.
if (args.case) {
  console.log(JSON.stringify(await runCase(JSON.parse(args.case))));
  process.exit(0);
}
const one = spec => {
  const out = spawnSync(process.execPath, [fileURLToPath(import.meta.url), "--case", JSON.stringify(spec)], { encoding: "utf8" });
  if (out.status !== 0) throw Error("Case failed to run: " + out.stderr.slice(-400));
  return JSON.parse(out.stdout.trim().split("\n").at(-1));
};
const cases = [];
for (const message of WEBKIT_NETWORK) {
  for (const gpu of [false, true]) cases.push({ label: "transient:" + (gpu ? "webgpu" : "wasm"), message, gpu, ...one({ message, gpu }) });
  cases.push({ label: "persistent:wasm", message, always: true, ...one({ message, always: true }) });
}
// Guards: a bug in our own code is not a network failure, and offline is not worth a retry.
const bug = one({ message: "undefined is not an object (evaluating 'a.b')", always: true });
const offline = one({ message: "cancelled", always: true, onLine: false });

const transient = cases.filter(c => c.label.startsWith("transient"));
const persistent = cases.filter(c => c.label.startsWith("persistent"));
const all = [...cases];
const metrics = {
  // Every transient failure ends in a loaded voice.
  recovered_rate: transient.filter(c => c.recovered).length / transient.length,
  // The voice stays on the backend it chose: no CPU switch for a dropped download.
  backend_kept_rate: transient.filter(c => c.gpu_kept).length / transient.length,
  // Reports that name the failure instead of `unknown`.
  unknown_codes: all.reduce((n, c) => n + c.codes.filter(code => code === "unknown").length, 0),
  // A download that fails twice tells the person to check their connection.
  connection_advice_rate: persistent.filter(c => c.advice).length / persistent.length,
  // At most one retry of the same file.
  max_downloads: Math.max(...all.map(c => c.downloads)),
  // No retry for a code bug or while offline.
  guard_extra_downloads: (bug.downloads - 1) + (offline.downloads - 1),
};
const LIMITS = {
  recovered_rate: [">=", 1, "ratio", "higher"], backend_kept_rate: [">=", 1, "ratio", "higher"],
  unknown_codes: ["<=", 0, "count", "lower"], connection_advice_rate: [">=", 1, "ratio", "higher"],
  max_downloads: ["<=", 2, "count", "lower"], guard_extra_downloads: ["<=", 0, "count", "lower"],
};
const pass = (v, [op, t]) => op === ">=" ? v >= t : v <= t;
const failed = Object.entries(metrics).filter(([k, v]) => !pass(v, LIMITS[k])).map(([k]) => k);

if (args.scores) {
  const file = appendScores(Object.entries(metrics).map(([metric, value]) => {
    const [op, t, unit, better] = LIMITS[metric];
    return score({ check: "repro.voice-download", tool: "voice", metric, value, unit, better, threshold: { op, value: t }, n: all.length });
  }));
  if (!args.json) console.log("scores -> " + file);
}
if (args.json) console.log(JSON.stringify({ metrics, failed, cases: all.map(({ message, ...c }) => c), bug, offline }, null, 1));
else {
  for (const [k, v] of Object.entries(metrics)) console.log((failed.includes(k) ? "FAIL " : "ok   ") + k.padEnd(24) + " " + Math.round(v * 1000) / 1000);
}
process.exit(failed.length ? 1 : 0);
