// Network and real inference are opt-in. Each candidate gets a fresh browser and a hard deadline.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { cpus, platform, release } from "node:os";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { pipelineScript } from "../../src/tools/inference.js";
import { speechCuts } from "../../src/tools/transcribe-chunks.js";
import { compactScript } from "../../src/tools/compact-worker.js";
import { engineScript } from "../../src/tools/engine-runtime.js";
import modelFiles from "../../src/tools/model-files.json" with { type: "json" };
import { checkTransferBudget, trackTransfers } from "./transfers.mjs";
import { benchScores } from "./scores.mjs";
import { writeGateScores } from "../loop/gate-scores.mjs";
import { SHIPPED } from "./tool-metrics.mjs";
import { AUDIO_DEADLINES } from "./tasks/audio-refs.mjs";
import { fixtureCache, clearFixtureCache } from "./fixture-cache.mjs";

const groups = {
  voice: ["kokoro", "kitten", "kitten08"],
  transcribe: ["moonshine", "whisper"],
  cutout: ["ormbg", "modnet"],
  cleanup: ["rnnoise", "jitsi"],
  "transcribe-hard": ["moonshine", "whisper"],
  "cutout-hard": ["ormbg", "modnet"],
  upscale: ["espcn"],
  "add-captions": ["cohere-words"],
  "edit-video": ["cohere-nano"],
  "reframe-video": ["framing-planner"],
  "find-moments": ["tinyclip-40m-32"],
  "identify-speakers": ["nemotron-3-diarization"],
  "remove-music": ["scnet"],
};
// Tasks that download far more than the rest. `all` leaves them out: name one to run it.
const BY_NAME = { "add-captions": "downloads about 547 MB of speech models for each repeat", "edit-video": "downloads about 600 MB of speech models for each repeat" };
const BUDGET_BYTES = { "add-captions": 600e6, "edit-video": 640e6 };
// The panel's own modules, each bundled with whatever it imports, by the address the page uses.
const PANEL_MODULES = {
  "edit-video/analyze.js": "src/tools/edit-video/analyze.js",
  "edit-video/cuts.js": "src/tools/edit-video/cuts.js",
  "edit-video/edits.js": "src/tools/edit-video/edits.js",
  "reframe-video/planner.js": "src/tools/reframe-video/planner.js",
};
async function bundlePanel() {
  const { build } = await import("esbuild");
  return Object.fromEntries(await Promise.all(Object.entries(PANEL_MODULES).map(async ([path, entry]) => {
    const { outputFiles } = await build({ entryPoints: [entry], bundle: true, write: false, format: "esm", platform: "browser", target: "es2022", logLevel: "error" });
    return [path, outputFiles[0].text];
  })));
}
// The website serves tool pages cross-origin isolated (src/worker/index.js), which lets this tool
// use several threads. The other tasks keep the plain page their stored timings were measured on.
const ISOLATED = { "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" };
const RUNTIME = "public/edit-video-runtime/";
const LAUNCH = { channel: "chrome", args: ["--mute-audio"] };
const CONTEXT = { serviceWorkers: "block", viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
// A private context cannot save this tool's 423 MB encoder, so every warm run would download it
// again. These tasks get a new, empty profile on disk for each repeat. Playwright makes it in the
// system's temporary folder and deletes it on close. The other tasks keep a private context.
const OWN_PROFILE = new Set(["edit-video", "add-captions"]);
// Text to Speech reads about three minutes of seeded passages on one CPU thread. Edit Video starts
// its models again for each recording, as the panel does for each video.
const DEADLINES = { ...AUDIO_DEADLINES, voice: 480000, "edit-video": 1800000 };
// Reframe Video measures its planner on made-up boxes and scores, so it downloads nothing.
const OFFLINE = new Set(["reframe-video"]);
const NODE = {};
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
  for (const [task, why] of Object.entries(BY_NAME)) console.log(`${task} ${why}, so --run all skips it. Use --run ${task}.`);
  console.log("--shipped skips candidate adapters and runs only what each tool ships.");
  console.log("--guard scores the guard set of a hill-climb target's task instead: " + (GUARD_TASKS ?? []).join(" | "));
  process.exit(flag && flag !== "--help" ? 1 : 0);
}
if (tasks.some(t => OWN_PROFILE.has(t)) && !existsSync(RUNTIME + "worker.js")) {
  console.error("Edit Video's analysis worker is not built. Run npm run build:ui first.");
  process.exit(1);
}
const panelModules = tasks.some(t => OWN_PROFILE.has(t) || t === "all" || t === "reframe-video") ? await bundlePanel() : {};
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

async function measure(browser, row, voice, profile) {
  report.chrome = browser.version();
  const context = profile ?? await browser.newContext(CONTEXT);
  await context.addInitScript(() => Object.defineProperty(navigator, "gpu", { value: undefined }));
  // The panel's modules carry its reporting. A benchmark never reports to the website.
  await context.route(/\/api\/(?:panel-)?events/, route => route.abort());
  // A profile opens with one blank tab. Using it keeps a second renderer out of the memory samples.
  const page = context.pages()[0] ?? await context.newPage();
  // A virtual loopback origin supplies only the benchmark and synthetic fixture. No listener.
  await page.route(origin + "/**", route => {
    const path = new URL(route.request().url()).pathname.slice(1);
    const headers = OWN_PROFILE.has(row.task) ? ISOLATED : {};
    if (!path) return route.fulfill({ headers, contentType: "text/html", body: "<!doctype html><title>Local model bench</title>" });
    // /verified-import.js imports this shared, side-effect-free reason mapper.
    if (path === "telemetry/fallback.js") return route.fulfill({ path: "src/telemetry/fallback.js" });
    if (Object.hasOwn(panelModules, path)) return route.fulfill({ body: panelModules[path], contentType: "text/javascript" });
    // The analysis worker and its libraries, as the build wrote them. Its models come from their public hosts.
    if (/^edit-video-runtime\/[a-z0-9.-]+\.(?:m?js|wasm)$/.test(path)) return route.fulfill({ headers, path: RUNTIME + path.split("/")[1],
      contentType: path.endsWith(".wasm") ? "application/wasm" : "text/javascript" });
    if (path === "podcast.mp3") return route.fulfill({ path: "public/examples/podcast.mp3" });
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
  }, { speechCuts: speechCuts.toString() });
  // The app's own worker programs, built as infer() builds them.
  await page.evaluate(src => { window.appWorkers = src; }, {
    upscale: compactScript(),
    cutout: pipelineScript("cutout", modelFiles),
    engine: engineScript(null),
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
  const transfers = trackTransfers(context);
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
    Object.assign(row, await transfers.read(OFFLINE.has(row.task)));
    checkTransferBudget(row, BUDGET_BYTES[row.task]);
    Object.assign(row, await page.evaluate(() => window.bench.repeat()));
  } finally {
    transfers.detach();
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
const selected = task => (tasks.includes("all") && !Object.hasOwn(BY_NAME, task) && (!guard || GUARD_TASKS.includes(task))) || tasks.includes(task);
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
      const profile = OWN_PROFILE.has(task) ? await chromium.launchPersistentContext("", { ...LAUNCH, ...CONTEXT }) : null;
      const browser = profile ? profile.browser() : await chromium.launch(LAUNCH);
      let timer;
      try {
        await Promise.race([
          measure(browser, row, voice, profile),
          new Promise((_, reject) => { const ms = DEADLINES[task] ?? 180000; timer = setTimeout(() => reject(Error(ms / 1000 + "s deadline")), ms); }),
        ]);
        if (row.coldBytes === null) throw Error("Incomplete transfer accounting");
      } catch (err) {
        row.error = err.message.replace(/\?[^\s]+/g, "?…").slice(0, 600);
        process.exitCode = 1;
      } finally {
        clearTimeout(timer);
        await (profile ?? browser).close();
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
