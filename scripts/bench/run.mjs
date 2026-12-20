// Network and real inference are opt-in. Each candidate gets a fresh browser and a hard deadline.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { cpus, platform, release } from "node:os";
import { mkdir, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { alignTokenTimes, trimPauses } from "../../src/tools/inference.js";
import { speechCuts } from "../../src/tools/transcribe-chunks.js";
import { compactScript } from "../../src/tools/compact-worker.js";
import { workflowModels } from "../../src/tools/workflow-models.js";
import { benchScores } from "./scores.mjs";
import { writeGateScores } from "../loop/gate-scores.mjs";
import { SHIPPED } from "./tool-metrics.mjs";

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
  upscale: ["espcn"],
  trace: ["teed"],
  "speaker-turns": ["pyannote"],
  "clean-contacts": ["rules"],
  "find-screenshot": ["bge-micro"],
  "depth-pop": ["depth-anything-v2-small"],
  "split-song": ["htdemucs-fp16"],
};
// Tasks with no model to download: zero cold bytes is a complete count, not a lost one.
const OFFLINE = new Set(["clean-contacts"]);
// --shipped measures only the adapter each tool ships (plus Moonshine when it grades voice), so
// a hill-climb target (scripts/loop/targets.mjs) skips the candidates.
// --guard scores each task's guard set (scripts/bench/guards.mjs) with the shipped adapter: check
// guard.bench.<task>, results in dist/guard-<port>, never next to the tuning results a fixer reads.
const argv = process.argv.slice(2);
const guard = argv.includes("--guard");
const shippedOnly = guard || argv.includes("--shipped");
const [flag, ...tasks] = argv.filter(a => a !== "--shipped" && a !== "--guard");
const { GUARD_TASKS } = guard ? await import("./guards.mjs") : {};
if (flag !== "--run" || !tasks.length || tasks.some(t => !Object.hasOwn(groups, t) && t !== "all")
  || (guard && tasks.some(t => !GUARD_TASKS.includes(t)))) {
  console.log("npm run bench:models -- --run [--shipped | --guard] all | " + Object.keys(groups).join(" | "));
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
    if (["delivery.js", "kitten.js", "model-files.json", "formats.js", "face-tiles.js", "photo-detail.js", "contact-match.js",
      "passage-search.js", "speaker-labels.js", "voice-mix.js"].includes(path)) return route.fulfill({ path: "src/tools/" + path });
    if (["browser", "metrics", "fixtures", "models", "quality", "references", "tool-fixtures", "guards"].some(n => path === n + ".mjs")) {
      return route.fulfill({ path: "scripts/bench/" + path, contentType: "text/javascript" });
    }
    return route.abort();
  });
  await page.goto(origin);
  // The app's word-time and chunking functions are self-contained (they run in workers), so
  // the page gets the same code the app ships.
  await page.evaluate(fns => {
    window.appSpeech = Object.fromEntries(Object.entries(fns).map(([k, src]) => [k, (0, eval)("(" + src + ")")]));
  }, { alignTokenTimes: alignTokenTimes.toString(), trimPauses: trimPauses.toString(), speechCuts: speechCuts.toString() });
  // The app's own worker programs, built as infer() builds them.
  await page.evaluate(src => { window.appWorkers = src; }, {
    ...Object.fromEntries(["upscale", "trace", "cluster"].map(type => [type, compactScript(type, null)])),
    "speaker-turns": "(" + workflowModels.toString() + ")()",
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
const scored = [];
const selected = task => (tasks.includes("all") && (!guard || GUARD_TASKS.includes(task))) || tasks.includes(task);
for (const [task, ids] of Object.entries(groups)) {
  for (const id of ids) {
    const grading = id === "moonshine" && voice.length;
    if (!selected(task) && !grading) continue;
    if (shippedOnly && SHIPPED[task] !== id && !grading) continue;
    const row = { task, id, ...(guard && { guard: true }) };
    report.results.push(row);
    console.log("Running", id);
    const browser = await chromium.launch({ channel: "chrome", args: ["--mute-audio"] });
    let timer;
    try {
      await Promise.race([
        measure(browser, row, voice),
        new Promise((_, reject) => { timer = setTimeout(() => reject(Error("180s deadline")), 180000); }),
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
// A row that failed or could not be measured records skip, never pass.
const records = scored.flatMap(row => benchScores(row));
const file = writeGateScores("bench", records).files[0];
if (file) console.log(records.length + " scores appended to " + file);
console.log(dir + "/results.json");
