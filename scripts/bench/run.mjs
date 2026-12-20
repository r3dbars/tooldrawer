// Network and real inference are opt-in. Each candidate gets a fresh browser and a hard deadline.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { cpus, platform, release } from "node:os";
import { mkdir, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { alignTokenTimes, joinWindow, trimPauses, speechWindows, chunkWords, pipelineScript, workflowScript } from "../../src/tools/inference.js";
import { speechCuts } from "../../src/tools/transcribe-chunks.js";
import { DEMUCS_CFG, stemWorker } from "../../src/tools/split-song.js";
import { compactScript } from "../../src/tools/compact-worker.js";
import { engineScript } from "../../src/tools/engine-runtime.js";
import { workflowModels } from "../../src/tools/workflow-models.js";
import { visualWorker, sources } from "../../src/tools/visual-model.js";
import modelFiles from "../../src/tools/model-files.json" with { type: "json" };
import { benchScores } from "./scores.mjs";
import { writeGateScores } from "../loop/gate-scores.mjs";
import { SHIPPED } from "./tool-metrics.mjs";
import { AUDIO_DEADLINES } from "./tasks/audio-refs.mjs";
import { fixtureCache, clearFixtureCache } from "./fixture-cache.mjs";

const groups = {
  voice: ["kokoro", "kitten", "kitten08"],
  transcribe: ["moonshine", "whisper"],
  ocr: ["best-int", "fast"],
  cutout: ["ormbg", "modnet"],
  cleanup: ["rnnoise", "jitsi"],
  // Tool quality tasks (scripts/bench/tool-metrics.mjs) and harder held-out tiers.
  caption: ["whisper-words"],
  spreadsheet: ["best-int", "fast"],
  "missing-receipts": ["best-int", "fast"],
  "blur-faces": ["blazeface"],
  "translate-subtitles": ["opus-mt"],
  "transcribe-hard": ["moonshine", "whisper"],
  "cutout-hard": ["ormbg", "modnet"],
  upscale: ["realesrgan", "espcn"],
  trace: ["teed"],
  "speaker-turns": ["pyannote"],
  "clean-contacts": ["rules"],
  "find-screenshot": ["bge-micro"],
  "depth-pop": ["depth-anything-v2-small"],
  "split-song": ["htdemucs-fp16"],
  // Text tools (scripts/bench/text-bench.mjs).
  compare: ["minilm"],
  "client-check": ["ettin"],
  "private-copy": ["ettin"],
  "fit-thread": ["granite"],
  cluster: ["bge-micro"],
  feedback: ["bge-micro"],
  "find-source": ["bge-micro"],
  // Image tools (scripts/bench/image-tasks.mjs).
  erase: ["migan"],
  dumpling: ["face-landmarker"],
  "product-photos": ["ormbg-square"],
  attention: ["unisal"],
  grab: ["edgetam"],
  whiteboard: ["mlsd"],
  takes: ["take-rules"],
  "takes-camera": ["gesture"],
  // Document, OCR and data tools (scripts/bench/tasks/docs.mjs, tasks/youtube.mjs).
  "searchable-pdf": ["tesseract-pdf"],
  "support-ticket": ["tesseract-ticket"],
  "compare-estimates": ["tesseract-bids"],
  handwriting: ["trocr"],
  "fill-forms": ["pdf-lib"],
  charts: ["doclayout"],
  redact: ["tesseract-redact"],
  youtube: ["parsers"],
  // Audio tools (scripts/bench/tasks/audio.mjs).
  clip: ["whisper-words"],
  "clip-proof": ["whisper-words"],
  bleep: ["whisper-words"],
  "edit-audio": ["whisper-words"],
  "find-sound": ["yamnet"],
  audiobook: ["kokoro"],
  "listening-queue": ["kokoro"],
};
// Tasks with no model to download: zero cold bytes is a complete count, not a lost one.
// Fill Forms loads pdf-lib while building its fixture, before the count starts.
const OFFLINE = new Set(["clean-contacts", "takes", "fill-forms"]);
// Tasks with no model and no browser API run in Node and fill the same row fields.
const NODE = { youtube: "./tasks/youtube.mjs" };
// --repeat N runs the selected tasks N times in a row at one commit, each candidate in a fresh
// browser, so every key gets N repeated score records for `npm run score -- noise build`.
// --shipped runs only each task's shipped adapter (scripts/bench/tool-metrics.mjs SHIPPED).
// --candidates runs only the other adapters, for their repeats.
const argv = process.argv.slice(2);
const takeOpt = name => { const i = argv.indexOf(name); if (i < 0) return null; const v = argv[i + 1]; argv.splice(i, 2); return v ?? ""; };
const repeatArg = takeOpt("--repeat");
const guard = argv.includes("--guard") && argv.splice(argv.indexOf("--guard"), 1).length > 0;
const { GUARD_TASKS } = guard ? await import("./guards.mjs") : {};
const shippedOnly = argv.includes("--shipped") && argv.splice(argv.indexOf("--shipped"), 1).length > 0;
const candidatesOnly = argv.includes("--candidates") && argv.splice(argv.indexOf("--candidates"), 1).length > 0;
const repeats = repeatArg === null ? 1 : Number(repeatArg);
const [flag, ...tasks] = argv;
if ((guard && (candidatesOnly || tasks.some(t => t !== "all" && !GUARD_TASKS.includes(t)))) || flag !== "--run" || !tasks.length || tasks.some(t => !Object.hasOwn(groups, t) && t !== "all") || !(Number.isInteger(repeats) && repeats >= 1 && repeats <= 20)) {
  console.log("npm run bench:models -- --run all | " + Object.keys(groups).join(" | ") + " [--repeat N] [--shipped | --candidates | --guard]");
  console.log("Voice includes a Moonshine grading pass. Chrome required. No downloads without --run.");
  console.log("--shipped skips candidate adapters and runs only what each tool ships.");
  console.log("--guard scores the guard set of a hill-climb target's task instead: " + (GUARD_TASKS ?? []).join(" | "));
  process.exit(flag && flag !== "--help" ? 1 : 0);
}
const port = Number(process.env.QA_PORT || 8978);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error("Invalid QA_PORT");
const origin = "http://127.0.0.1:" + port;
const dir = (guard ? "dist/guard-" : "dist/bench-") + port;
await mkdir(dir, { recursive: true });
await clearFixtureCache(dir);
const run = promisify(execFile);
const report = {
  utc: new Date().toISOString(), head: (await run("git", ["rev-parse", "HEAD"])).stdout.trim(),
  os: platform() + " " + release(), cpu: cpus()[0]?.model, node: process.version,
  origin, battery: null, physicalMobile: null, fixtureHashes: {}, results: [],
  dirty: Boolean((await run("git", ["status", "--porcelain"])).stdout),
};

// Sampling the owned renderer(s) includes native WASM allocations that JS heap metrics omit.
async function sample(cdp) {
  try {
    const { processInfo } = await cdp.send("SystemInfo.getProcessInfo");
    const pids = processInfo.filter(p => p.type === "renderer").map(p => p.id);
    if (!pids.length || platform() === "win32") return null;
    const { stdout } = await run("ps", ["-o", "rss=", "-p", pids.join(",")]);
    return stdout.trim().split(/\s+/).reduce((sum, v) => sum + Number(v), 0) / 1024;
  } catch { return null; }
}

async function measure(browser, row, voice) {
  report.chrome = browser.version();
  const context = await browser.newContext({
    serviceWorkers: "block", viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true,
  });
  await context.addInitScript(() => Object.defineProperty(navigator, "gpu", { value: undefined }));
  const page = await context.newPage();
  // A virtual loopback origin supplies only the benchmark and synthetic fixture. No listener.
  await page.route(origin + "/**", route => {
    const path = new URL(route.request().url()).pathname.slice(1);
    if (!path) return route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Local model bench</title>" });
    if (path === "story.mp4") return route.fulfill({ path: "public/examples/story.mp4" });
    if (/^examples\/speech\/v1\/[a-z_]+-[a-z]+\.mp3$/.test(path)) return route.fulfill({ path: "public/" + path });
    if (/^references\/[a-z0-9-]+\.json$/.test(path)) return route.fulfill({ path: "scripts/bench/" + path });
    if (/^tasks\/[a-z0-9-]+\.mjs$/.test(path)) return route.fulfill({ path: "scripts/bench/" + path, contentType: "text/javascript" });
    if (/^fixture-cache\/[a-z0-9-]+\.bin$/.test(path)) return fixtureCache(route, dir, path);
    if (["delivery.js", "kitten.js", "model-files.json", "formats.js", "face-tiles.js", "photo-detail.js", "depth-map.js", "contact-match.js",
      "passage-search.js", "speaker-labels.js", "voice-mix.js", "review-rules.js", "note-groups.js", "csv-rows.js",
      "private-names.js", "erase-mask.js", "product-layout.js", "board-geometry.js", "visual-post.js", "visual-model.js",
      "sticker-face.js", "searchable-pdf.js", "ticket-report.js", "estimate-compare.js", "form-fill.js", "figure-crops.js",
      "redact-masks.js", "quote-search.js", "word-edit.js", "book-chapters.js", "sound-labels.js", "voice-sentences.js",
      "voice-boundary.js", "verified-import.js", "ocr-settings.js", "ocr-setup.js", "kokoro-voices.js", "subtitle-cues.js"].includes(path)) return route.fulfill({ path: "src/tools/" + path });
    if (["browser", "guards", "metrics", "fixtures", "models", "quality", "references", "tool-fixtures", "text-bench", "text-references",
      "text-quality", "image-tasks", "image-metrics", "quality-docs", "references-docs", "tasks/docs",
      "references-legacy", "tasks/legacy"].some(n => path === n + ".mjs")) {
      return route.fulfill({ path: "scripts/bench/" + path, contentType: "text/javascript" });
    }
    return route.abort();
  });
  await page.goto(origin);
  // The app's word-time and chunking functions are self-contained (they run in workers), so
  // the page gets the same code the app ships.
  await page.evaluate(fns => {
    window.appSpeech = Object.fromEntries(Object.entries(fns).map(([k, src]) => [k, (0, eval)("(" + src + ")")]));
  }, { alignTokenTimes: alignTokenTimes.toString(), joinWindow: joinWindow.toString(), trimPauses: trimPauses.toString(),
    speechWindows: speechWindows.toString(), chunkWords: chunkWords.toString(), speechCuts: speechCuts.toString() });
  // The app's own worker programs, built as infer() builds them.
  await page.evaluate(src => { window.appWorkers = src; }, {
    ...Object.fromEntries(["upscale", "trace", "cluster", "compare", "fit-thread", "client-check", "private-copy"]
      .map(type => [type, compactScript(type, null)])),
    "split-song": { source: "(" + stemWorker.toString() + ")()", cfg: DEMUCS_CFG },
    "speaker-turns": "(" + workflowModels.toString() + ")()",
    // Erase and Product Photos load through verified delivery, as the app's infer() does.
    erase: compactScript("erase", modelFiles), cutout: pipelineScript("cutout", modelFiles),
    handwriting: workflowScript("handwriting", modelFiles),
    // Text to Speech and Transcribe: the engine worker program engine.js starts, with its
    // verified and compact model delivery. Translate Subtitles: the translation worker.
    engine: engineScript(null), "translate-subtitles": workflowScript("translate-subtitles", modelFiles),
    charts: { code: "(" + visualWorker.toString() + ")()", source: sources.charts },
  });
  report.profile = await page.evaluate(() => ({
    width: screen.width, touch: navigator.maxTouchPoints, gpu: Boolean(navigator.gpu),
    isolated: self.crossOriginIsolated, userAgent: navigator.userAgent,
  }));
  const hashes = await page.evaluate(async ([task, id, guard]) => {
    window.bench = await (await import("/browser.mjs")).prepare(task, id, { guard });
    return window.bench.hashes;
  }, [row.task, row.id, guard]);
  report.fixtureHashes[row.task] ??= hashes;
  assert.deepEqual(hashes, report.fixtureHashes[row.task], "Mismatched input fixtures");
  const cdp = await browser.newBrowserCDPSession();
  const pending = new Set();
  const bodies = [];
  const startRequest = req => {
    const url = new URL(req.url());
    if (url.protocol === "https:") pending.add(req);
  };
  context.on("request", startRequest);
  context.on("requestfinished", req => {
    if (!pending.has(req)) return;
    pending.delete(req);
    bodies.push(req.sizes().then(s => s.responseBodySize).catch(() => null));
  });
  context.on("requestfailed", req => {
    if (pending.delete(req)) bodies.push(Promise.resolve(null));
  });
  row.baseMiB = await sample(cdp);
  row.peakMiB = row.baseMiB;
  let active = true;
  const monitor = (async () => {
    while (active) {
      const rss = await sample(cdp);
      if (rss) row.peakMiB = Math.max(row.peakMiB || 0, rss);
      await delay(125);
    }
  })();
  try {
    Object.assign(row, await page.evaluate(() => window.bench.first()));
    context.off("request", startRequest);
    for (let i = 0; pending.size && i < 20; i++) await delay(50);
    const sizes = await Promise.all(bodies);
    row.coldBytes = !pending.size && (sizes.length || OFFLINE.has(row.task)) && sizes.every(n => Number.isFinite(n) && n >= 0)
      ? sizes.reduce((a, b) => a + b, 0) : null;
    row.requests = sizes.length + pending.size;
    if (row.coldBytes > 120e6) throw Error("Unexpected cold transfer over 120 MB");
    Object.assign(row, await page.evaluate(() => window.bench.repeat()));
  } finally {
    active = false;
    await monitor;
    row.deltaMiB = row.baseMiB && row.peakMiB ? row.peakMiB - row.baseMiB : null;
  }
  const { scores, clips } = await page.evaluate(() => window.bench.score());
  row.scores = scores;
  if (clips.length) voice.push({ row, clips });
  if (row.id === "moonshine") {
    for (const item of voice) {
      const graded = await page.evaluate(clips => window.bench.grade(clips), item.clips);
      graded.forEach((wer, i) => item.row.scores[i].wer = wer);
    }
    // Grade each voice clip once, even when Moonshine runs again for another task.
    voice.length = 0;
  }
}

const voice = [];
const selected = task => (tasks.includes("all") && (!guard || GUARD_TASKS.includes(task))) || tasks.includes(task);
const wanted = (task, id) => (guard || shippedOnly) ? SHIPPED[task] === id : candidatesOnly ? SHIPPED[task] !== id : true;
let total = 0, file = null;
for (let rep = 1; rep <= repeats; rep++) {
  if (repeats > 1) console.log(`Repeat ${rep} of ${repeats}`);
  const scored = [];
  for (const [task, ids] of Object.entries(groups)) {
    for (const id of ids) {
      if (!(selected(task) && wanted(task, id)) && !(id === "moonshine" && voice.length)) continue;
      const row = { task, id, ...(guard && { guard: true }), ...(repeats > 1 && { repeat: rep }) };
      report.results.push(row);
      console.log("Running", id);
      if (NODE[task]) {
        try { Object.assign(row, await (await import(NODE[task])).run(report)); }
        catch (err) { row.error = err.message.slice(0, 600); process.exitCode = 1; }
        console.log(JSON.stringify(row));
        await writeFile(dir + "/results.json", JSON.stringify(report, null, 2) + "\n");
        scored.push(row);
        continue;
      }
      const browser = await chromium.launch({ channel: "chrome", args: ["--mute-audio"] });
      let timer;
      try {
        await Promise.race([
          measure(browser, row, voice),
          // Text to Speech reads about three minutes of seeded passages on one CPU thread.
          new Promise((_, reject) => { const ms = AUDIO_DEADLINES[task] ?? (task === "voice" ? 480000 : 180000); timer = setTimeout(() => reject(Error(ms / 1000 + "s deadline")), ms); }),
        ]);
        if (row.coldBytes === null) throw Error("Incomplete transfer accounting");
      } catch (err) {
        row.error = err.message.replace(/\?[^\s]+/g, "?…").slice(0, 600);
        process.exitCode = 1;
      } finally {
        clearTimeout(timer);
        await browser.close();
      }
      console.log(JSON.stringify(row));
      await writeFile(dir + "/results.json", JSON.stringify(report, null, 2) + "\n");
      scored.push(row);
    }
  }
  // Score records (docs/agent-loop.md) for every finished row, after Moonshine graded the voices.
  // A row that failed or could not be measured records skip, never pass. Each repeat appends its
  // own records as soon as it ends, so an interrupted run keeps the repeats it finished.
  const records = scored.flatMap(row => benchScores(row));
  file = writeGateScores("bench", records).files[0] ?? file;
  total += records.length;
}
if (file) console.log(total + " scores appended to " + file + (repeats > 1 ? ` (${repeats} repeats)` : ""));
console.log(dir + "/results.json");
