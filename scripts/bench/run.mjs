// Network and real inference are opt-in. Each candidate gets a fresh browser and a hard deadline.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { cpus, platform, release } from "node:os";
import { delimiter } from "node:path";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { pipelineScript } from "../../src/tools/inference.js";
import { speechCuts } from "../../src/tools/transcribe-chunks.js";
import { compactScript } from "../../src/tools/compact-worker.js";
import { engineScript } from "../../src/tools/engine-runtime.js";
import modelFiles from "../../src/tools/model-files.json" with { type: "json" };
import { guardArgs, refuse } from "../args.mjs";
import { checkTransferBudget, trackTransfers } from "./transfers.mjs";
import { benchScores } from "./scores.mjs";
import { writeGateScores } from "../loop/gate-scores.mjs";
import { GROUPS, SHIPPED } from "./tool-metrics.mjs";
import { GUARD_TASKS } from "./guards.mjs";
import { fixtureCache, clearFixtureCache } from "./fixture-cache.mjs";
import { resolveLocalBenchMedia } from "./local-media.mjs";
import { formatMissingFixtures } from "./tasks/media-tools-refs.mjs";

// Tasks that download far more than the rest. `all` leaves them out: name one to run it.
const BY_NAME = { "add-captions": "downloads about 547 MB of speech models for each repeat", "edit-video": "downloads about 580 MB of speech models for each repeat" };
const BUDGET_BYTES = { "add-captions": 600e6, "edit-video": 640e6 };
// The panel's own modules, each bundled with whatever it imports, by the address the page uses.
const PANEL_MODULES = {
  "edit-video/analyze.js": "src/tools/edit-video/analyze.js",
  "edit-video/cuts.js": "src/tools/edit-video/cuts.js",
  "edit-video/edits.js": "src/tools/edit-video/edits.js",
  "reframe-video/planner.js": "src/tools/reframe-video/planner.js",
  "find-moments/core.js": "src/tools/find-moments/core.js",
  "identify-speakers/core.js": "src/tools/identify-speakers/core.js",
  "remove-music/core.js": "src/tools/remove-music/core.js",
};
const PANEL_TASKS = new Set(["edit-video", "add-captions", "reframe-video", "find-moments", "identify-speakers", "remove-music"]);
const RUNTIME_WORKERS = {
  "edit-video": "worker.js",
  "add-captions": "worker.js",
  "find-moments": "moments-worker.js",
  "identify-speakers": "speakers-worker.js",
  "remove-music": "music-worker.js",
};
const ISOLATED_TASKS = new Set(["edit-video", "add-captions", "find-moments", "identify-speakers", "remove-music"]);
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
const DEADLINES = { voice: 480000, "edit-video": 1800000, "find-moments": 300000, "identify-speakers": 300000, "remove-music": 300000 };
// Reframe Video measures its planner on made-up boxes and scores, so it downloads nothing.
const OFFLINE = new Set(["reframe-video"]);
// --repeat N runs the selected tasks N times in a row at one commit, each candidate in a fresh
// browser, so every key gets N repeated score records for `npm run score -- noise build`.
// --shipped runs only each task's shipped adapter (scripts/bench/tool-metrics.mjs SHIPPED).
// --candidates runs only the other adapters, for their repeats.
const USAGE = `Usage: npm run bench:models -- --run all | ${Object.keys(GROUPS).join(" | ")} [--repeat N] [--shipped | --candidates | --guard]
Voice includes a Moonshine grading pass. Chrome required. No downloads without --run.
For find-moments and remove-music, set TOOLDRAWER_BENCH_MEDIA_DIR to the pinned fixture directories separated by "${delimiter}".
${Object.entries(BY_NAME).map(([task, why]) => `${task} ${why}, so --run all skips it. Use --run ${task}.`).join("\n")}
--shipped skips candidate adapters and runs only what each tool ships.
--guard scores the guard set of a hill-climb target's task instead: ${GUARD_TASKS.join(" | ")}`;
guardArgs("bench:models", USAGE);
const argv = process.argv.slice(2);
const takeOpt = name => { const i = argv.indexOf(name); if (i < 0) return null; const v = argv[i + 1]; argv.splice(i, 2); return v ?? ""; };
const repeatArg = takeOpt("--repeat");
const guard = argv.includes("--guard") && argv.splice(argv.indexOf("--guard"), 1).length > 0;
const shippedOnly = argv.includes("--shipped") && argv.splice(argv.indexOf("--shipped"), 1).length > 0;
const candidatesOnly = argv.includes("--candidates") && argv.splice(argv.indexOf("--candidates"), 1).length > 0;
const repeats = repeatArg === null ? 1 : Number(repeatArg);
const [flag, ...tasks] = argv;
if (!process.argv[2]) {
  console.log(USAGE);
  process.exit(0);
}
if (flag !== "--run" || !tasks.length) refuse("Name the tasks after --run.", USAGE);
const known = guard ? GUARD_TASKS : Object.keys(GROUPS), unknown = tasks.filter(t => t !== "all" && !known.includes(t));
if (unknown.length) refuse(`${unknown.join(", ")}: no such ${guard ? "guard set" : "task"}.`, USAGE);
if (guard && candidatesOnly) refuse("Pick --guard or --candidates.", USAGE);
if (!(Number.isInteger(repeats) && repeats >= 1 && repeats <= 20)) refuse("--repeat takes a whole number from 1 to 20.", USAGE);
const selected = task => (tasks.includes("all") && !Object.hasOwn(BY_NAME, task) && (!guard || GUARD_TASKS.includes(task))) || tasks.includes(task);
const wanted = (task, id) => (guard || shippedOnly) ? SHIPPED[task] === id : candidatesOnly ? SHIPPED[task] !== id : true;
// Check the entire selection before touching the previous report or starting any model.
const mediaByTask = new Map();
const blockers = [];
for (const [task, ids] of Object.entries(GROUPS)) {
  if (!selected(task) || !ids.some(id => wanted(task, id))) continue;
  const media = resolveLocalBenchMedia(task);
  mediaByTask.set(task, media);
  const missing = Object.entries(media.statusByCase)
    .filter(([, state]) => !state.ready)
    .map(([name, state]) => ({ name, blocker: state.error }));
  if (missing.length) blockers.push(formatMissingFixtures(task, missing));
}
if (blockers.length) {
  console.error(blockers.join("\n"));
  console.error(`Set TOOLDRAWER_BENCH_MEDIA_DIR to the pinned fixture directories separated by "${delimiter}" (see docs/model-benchmarks.md). No scores written.`);
  process.exit(1);
}
for (const [task, workerFile] of Object.entries(RUNTIME_WORKERS)) {
  if (mediaByTask.has(task) && !existsSync(RUNTIME + workerFile)) {
    console.error(`${task}'s worker (${workerFile}) is not built. Run npm run build:ui first.`);
    process.exit(1);
  }
}
const panelModules = tasks.some(t => PANEL_TASKS.has(t) || t === "all") ? await bundlePanel() : {};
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
  // Voice can add a Moonshine grading pass outside the selected tasks.
  const localMedia = mediaByTask.get(row.task);
  const context = profile ?? await browser.newContext(CONTEXT);
  await context.addInitScript(() => Object.defineProperty(navigator, "gpu", { value: undefined }));
  // The panel's modules carry its reporting. A benchmark never reports to the website.
  await context.route(/\/api\/(?:panel-)?events/, route => route.abort());
  // A profile opens with one blank tab. Using it keeps a second renderer out of the memory samples.
  const page = context.pages()[0] ?? await context.newPage();
  // A virtual loopback origin supplies only the benchmark and synthetic fixture. No listener.
  await page.route(origin + "/**", route => {
    const path = new URL(route.request().url()).pathname.slice(1);
    const headers = ISOLATED_TASKS.has(row.task) ? ISOLATED : {};
    if (!path) return route.fulfill({ headers, contentType: "text/html", body: "<!doctype html><title>Local model bench</title>" });
    if (Object.hasOwn(panelModules, path)) return route.fulfill({ body: panelModules[path], contentType: "text/javascript" });
    // The analysis worker and its libraries, as the build wrote them. Its models come from their public hosts.
    if (/^edit-video-runtime\/[a-z0-9.-]+\.(?:m?js|wasm)$/.test(path)) return route.fulfill({ headers, path: RUNTIME + path.split("/")[1],
      contentType: path.endsWith(".wasm") ? "application/wasm" : "text/javascript" });
    if (path === "podcast.mp3") return route.fulfill({ path: "public/examples/podcast.mp3" });
    if (path === "story.mp4") return route.fulfill({ path: "public/examples/story.mp4" });
    if (/^examples\/[a-z0-9-]+\.(?:png|webp)$/.test(path) && existsSync("public/" + path)) return route.fulfill({ path: "public/" + path });
    if (/^examples\/speech\/v1\/[a-z_]+-[a-z]+\.mp3$/.test(path)) return route.fulfill({ path: "public/" + path });
    if (/^references\/[a-z0-9-]+\.json$/.test(path)) return route.fulfill({ path: "scripts/bench/" + path });
    if (path.startsWith("local-bench-media/")) {
      const fileName = path.slice("local-bench-media/".length);
      const verified = localMedia?.verifiedFiles.get(fileName);
      if (verified) return route.fulfill({ body: verified.body, contentType: verified.contentType });
      return route.abort();
    }
    if (/^fixture-cache\/[a-z0-9-]+\.bin$/.test(path)) return fixtureCache(route, dir, path);
    // The bench's own modules end in .mjs, the app's in .js.
    const file = (path.endsWith(".mjs") ? "scripts/bench/" : "src/tools/") + path;
    if (/^(?:tasks\/)?[a-z0-9-]+\.(?:m?js|json)$/.test(path) && existsSync(file)) return route.fulfill({ path: file });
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
  const { hashes, missingFixtures } = await page.evaluate(async ([task, id, guard, mediaStatus]) => {
    window.benchLocalMedia = mediaStatus;
    window.bench = await (await import("/browser.mjs")).prepare(task, id, { guard });
    return { hashes: window.bench.hashes, missingFixtures: window.bench.missingFixtures || [] };
  }, [row.task, row.id, guard, localMedia?.statusByCase]);
  if (missingFixtures.length) {
    row.missingFixtures = missingFixtures;
    throw Error(formatMissingFixtures(row.task, missingFixtures));
  }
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
let total = 0, file = null;
for (let rep = 1; rep <= repeats; rep++) {
  if (repeats > 1) console.log(`Repeat ${rep} of ${repeats}`);
  const scored = [];
  for (const [task, ids] of Object.entries(GROUPS)) {
    for (const id of ids) {
      if (!(selected(task) && wanted(task, id)) && !(id === "moonshine" && voice.length)) continue;
      const row = { task, id, ...(guard && { guard: true }), ...(repeats > 1 && { repeat: rep }) };
      report.results.push(row);
      console.log("Running", id);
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
        if (row.missingFixtures) throw err;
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
