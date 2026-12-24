// The download retry, on the paired physical iPhone in Safari. This checkout's site code is
// built and loaded into the released https://tooldrawer.app/voice page (the phone cannot reach
// a local server). The first inference worker's model requests are held until the tap on Save
// WAV, then sent to an address that refuses connections, so the load the person is waiting on
// fails with WebKit's own network error. scripts/qa-iphone-retry.mjs drives the phone and
// measures; this file judges: one tap, no failure shown, the error named, exactly one retry of
// the same files on the same backend, and a WAV the local transcriber reads back as the script.
//
// Needs: QA_IPHONE_UDID for the paired, unlocked iPhone (Web Inspector and Remote Automation on),
// packages/tooldrawer's dependencies for the transcription, and Bun for npm run build:ui. A
// dedicated safaridriver starts on port 51965 unless QA_SAFARIDRIVER_URL names one.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { check } from "../contract.mjs";
import { VOICE_TEXT, wer } from "../../qa-iphone-six.mjs";

const ENGINE = "src/tools/engine.js";

function run(cmd, args, { cwd, env, timeoutMs }) {
  return new Promise((done, fail) => {
    const child = spawn(cmd, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    child.stdout.on("data", d => { out += d; });
    child.stderr.on("data", d => { err += d; });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.on("error", fail);
    child.on("close", code => { clearTimeout(timer); done({ code, out, err }); });
  });
}

const within = (v, lo, hi) => typeof v === "number" && v >= lo && v <= hi;
const weights = f => /^mirror:[0-9a-f]{64}\.bin(?:\.gz)?$/.test(f.file);

// The model file a mirror request is for. The mirror serves one model file in up to three
// forms, each named by its own SHA-256: the compact copy, the gzip copy (.bin.gz) and the
// original (.bin). A worker whose compact download fails falls through to the others, so the
// first worker can ask for forms a successful retry never needs. Judge by model file.
function modelFileOf(root) {
  const files = JSON.parse(readFileSync(join(root, "src/tools/model-files.json"), "utf8"));
  const byHash = new Map();
  for (const [model, { files: entries = {} }] of Object.entries(files))
    for (const [name, entry] of Object.entries(entries))
      for (const hash of [entry?.sha256, entry?.compact?.sha256]) if (hash) byHash.set(hash, model + "/" + name);
  return f => { const hash = f.file.slice("mirror:".length, "mirror:".length + 64); return byHash.get(hash) || hash; };
}

export const proof = {
  id: "ios-retry-device",
  title: "On a physical iPhone, a cold voice download the network drops at the tap is retried once and the WAV still saves",
  needs: ["iphone", "production", "network"],
  mutations: [
    {
      id: "no-retry",
      describe: "The engine never retries a dropped cold download (the released behavior)",
      patch: [{ file: ENGINE, find: "if (!retriesDownload(original, 1, cold && failedCold)) throw e;", replace: "throw e;" }],
    },
    {
      id: "fetch-failed-not-retried",
      describe: "A download that failed with fetch_failed, WebKit's \"Load failed\", is not worth a retry",
      patch: [{ file: ENGINE, find: `const RETRY_DOWNLOAD = new Set(["fetch_failed", "connection_reset", "truncated"]);`,
        replace: `const RETRY_DOWNLOAD = new Set(["connection_reset", "truncated"]);` }],
    },
  ],
  async run(ctx) {
    if (!ctx.env.QA_IPHONE_UDID) throw Error("Set QA_IPHONE_UDID for the paired, unlocked iPhone");
    const cli = join(ctx.root, "packages/tooldrawer/bin/tooldrawer.mjs");
    if (!existsSync(join(ctx.root, "packages/tooldrawer/node_modules/onnxruntime-node")))
      throw Error("packages/tooldrawer has no dependencies: run npm ci --prefix packages/tooldrawer");
    const outDir = resolve(ctx.outDir);

    let JS_VERSION = ctx.candidate?.js;
    let r;
    if (ctx.candidate) r = await ctx.measure();
    else {
      ctx.log("building the site code" + (ctx.mutation ? " with mutation " + ctx.mutation.id : ""));
      const built = await run("npm", ["run", "build:ui"], { cwd: ctx.root, env: ctx.env, timeoutMs: 10 * 60000 });
      if (built.code !== 0) throw Error("npm run build:ui failed: " + (built.err.trim().split("\n").at(-1) || "exit " + built.code));
      ({ JS_VERSION } = await import(pathToFileURL(join(ctx.root, "src/worker/html.generated.js")).href + "?t=" + Date.now()));

      ctx.log("driving the iPhone");
      const env = { ...ctx.env, IPHONE_RETRY_CODE: "branch", IPHONE_RETRY_WHEN: "tap", IPHONE_RETRY_OUT: outDir };
      delete env.IPHONE_RETRY_SECOND_TAP;
      const res = await run("node", ["scripts/qa-iphone-retry.mjs"], { cwd: ctx.root, env, timeoutMs: 20 * 60000 });
      if (res.code !== 0) throw Error("phone run failed: " + (res.err.trim().split("\n").at(-1) || "exit " + res.code));
      r = JSON.parse(res.out);
    }
    writeFileSync(join(outDir, "receipt.json"), JSON.stringify(r, null, 2) + "\n");

    const inference = (r.constructed || []).filter(w => w.inference);
    const forced = (r.fetches || []).filter(f => f.forced);
    const armed = (r.workers || []).findIndex(w => w.forced);
    const next = armed >= 0 ? (r.fetches || []).filter(f => f.worker > armed && !f.forced) : [];
    const modelFile = modelFileOf(ctx.root);
    const droppedFiles = [...new Set(forced.filter(weights).map(modelFile))];
    const retriedFiles = new Set(next.filter(f => weights(f) && f.status === 200).map(modelFile));
    const fetchError = (r.events || []).find(e => e.event === "error" && e.action === "model_fetch" && e.after_tap);
    const loads = (r.events || []).filter(e => e.event === "model_load" && e.after_tap);
    const backends = [...new Set(loads.map(e => e.backend))];
    const marked = r.audit?.marked && r.reports?.unmarked === 0;

    let heard = { wer: null, error: "no WAV" };
    if (r.file) {
      const t = await run("node", [cli, "transcribe", r.file, "--json", "--quiet"], { cwd: ctx.root, env: ctx.env, timeoutMs: 5 * 60000 });
      try { heard = { wer: wer(VOICE_TEXT, JSON.parse(t.out).text) }; } catch { heard = { wer: null, error: "transcription failed" }; }
    }
    const w = r.wav;
    const checks = [
      { ...check("physical iPhone Safari", r.device?.physical && r.device?.kind === "iPhone" && r.audit?.iphone === true,
        "physical iPhone", r.device && `${r.device.physical ? "physical" : "simulator"} ${r.device.kind} iOS ${r.device.ios}`), infra: true },
      { ...check(ctx.candidate ? "private candidate unchanged" : "production release unchanged during the run", r.release_before === r.release_after,
        r.release_before?.slice(0, 12), r.release_after?.slice(0, 12)), infra: true },
      { ...check("reports marked as an audit probe", marked === true,
        "td_probe=audit with this run id, 0 unmarked", `marked ${!!r.audit?.marked}, unmarked ${r.reports?.unmarked}, accepted ${r.reports?.accepted}`), infra: true },
      { ...check("this checkout's site code ran in the page", r.injected?.hooks_kept === true && (ctx.candidate
        ? r.code === "candidate" && !r.page?.branch_marker && r.injected?.released_js === JS_VERSION && r.page?.production_code_requests?.length === 0
        : r.page?.branch_marker === JS_VERSION),
        "tools.js " + JS_VERSION, (r.page?.branch_marker || "none") + " (released " + r.injected?.released_js + ")"), infra: true },
      { ...check("the network dropped the first load at the tap, with WebKit's own error",
        forced.length > 0 && forced.every(f => f.error === "TypeError") && r.dropped === true && r.tap_at >= 0,
        "forced requests rejected with TypeError", forced.length ? `${forced.length} rejected: ${[...new Set(forced.map(f => f.error + " " + JSON.stringify(f.message)))].join(", ")}` : "no forced request"), infra: true },
      check("one tap saved the WAV", r.taps === 1 && r.final?.saved >= 1, "1 tap, 1 saved file", `${r.taps} tap(s), ${r.final?.saved ?? 0} saved`),
      check("no failure shown to the person", r.first?.error_shown === false && r.final?.error_shown === false,
        "#v-err hidden", r.first?.error_text || r.final?.error_text || "hidden"),
      check("the dropped download is named in reports", fetchError?.err_code === "fetch_failed",
        "error model_fetch err_code fetch_failed", fetchError ? `${fetchError.err_code} (${fetchError.err_name}, asset ${fetchError.asset})` : "no model_fetch error report"),
      check("exactly one retry, in a fresh worker", inference.length === 2,
        "2 inference workers", inference.length + " inference workers"),
      check("the retry downloaded the same weight files", droppedFiles.length > 0 && droppedFiles.every(f => retriedFiles.has(f)),
        droppedFiles.length + " of " + droppedFiles.length + " dropped model files fetched again with 200, in any form", `${droppedFiles.filter(f => retriedFiles.has(f)).length} of ${droppedFiles.length}`),
      check("the retry is reported as attempt 2 and loads", loads.some(e => e.action === "fallback" && e.attempt === 2 && e.fallback_reason) &&
        loads.some(e => e.action === "ready" && e.attempt === 2),
        "model_load fallback and ready at attempt 2", loads.map(e => e.action + "@" + e.attempt).join(" ") || "no load reports"),
      check("backend unchanged by the retry", backends.length === 1 && backends[0] === "wasm" && r.backend === "WASM",
        "wasm on every attempt, panel WASM", `${backends.join("+") || "none"}, panel ${r.backend}`),
      check("WAV header", !!w && !w.problems.length && w.format === 1 && w.bits === 16 && w.channels === 1 && w.sample_rate === 24000,
        "16-bit PCM mono 24000 Hz", w && [w.problems.join("+") || "ok", w.bits + "-bit", w.channels + " ch", w.sample_rate + " Hz"].join(" ")),
      check("duration fits the script", within(w?.duration_s, 0.15 * r.words, 0.8 * r.words),
        r.words ? `${(0.15 * r.words).toFixed(1)}-${(0.8 * r.words).toFixed(1)} s for ${r.words} words` : "a WAV", w?.duration_s),
      check("audible, not silent", w?.rms_dbfs > -35 && w?.peak_dbfs > -15 && w?.nonzero_fraction >= 0.5,
        "rms > -35 dBFS, peak > -15 dBFS, >= 50% nonzero samples", w && `rms ${w.rms_dbfs}, peak ${w.peak_dbfs}, nonzero ${w.nonzero_fraction}`),
      check("speaks the script (local transcription WER)", heard.wer !== null && heard.wer <= 0.2, "<= 0.2", heard.wer ?? heard.error),
    ];
    const evidence = {
      receipt: join(outDir, "receipt.json"), wav: r.file || null, release: r.release_before, ios: r.device?.ios, safari: r.device?.safari,
      qa_run: r.qa_run, built_js: JS_VERSION, released_js: r.injected?.released_js, webkit_error: forced[0] ? forced[0].error + ": " + forced[0].message : null,
      inference_workers: inference.length, forced_requests: forced.length, ms_to_wav: r.ms_to_wav ?? null, wer: heard.wer,
      shown: r.first?.error_text || null,
    };
    return { checks, evidence };
  },
};
