// What a person waits for in the website's tools for speech, sound and photos, measured in the
// real app with desktop Chrome and its real GPU: page load, the first result with nothing saved,
// the first result on a later visit, a repeat in the same tab, and how long the page's own
// thread is blocked meanwhile.
//
//   npm run dev -- --port 8961            (another terminal)
//   node scripts/bench/web-latency.mjs --base http://127.0.0.1:8961 --label before
//   node scripts/bench/web-latency.mjs --tools cutout,voice --repeats 5 --visits 3 --cold
//
// --cold also measures the first visit, which downloads every model over the real network.
// --think ms is the pause between opening a tool and starting (default 2500), like a person
// finding a file. --pause ms is the pause between writing a script and pressing Play (default 0).
// --input cutout=photo.jpg opens your own file in place of the sample (repeats per tool;
// use synthetic files). --choose ms presses Choose and takes that long to pick the --input file;
// the wait is timed from the pick. --off webgpu hides the GPU. Results go to dist/web-latency/<label>.json.
// --resources adds per-job renderer RSS and HTTPS body sizes on a local HTTP server.
// Use --cold --resources to include the initial download. Even without --cold the first
// run populates a new profile and can download large models. --headed shows Chrome.
// Timings are medians. Compare labels from the same machine and the same hour only.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { guardArgs, isMain } from "../args.mjs";
import { trackTransfers } from "./transfers.mjs";
import { monitorRenderer, rendererMiB } from "./renderer-memory.mjs";

export const TOOLS = ["voice", "transcribe", "cutout", "clean-audio", "upscale"];
export const median = list => {
  const s = list.filter(Number.isFinite).sort((a, b) => a - b);
  return s.length ? s[(s.length - 1) >> 1] : null;
};
// Round observed values only. Math.round(null) would turn an absent paint into instant paint.
export function startup(visits) {
  function timing(key) {
    const value = median(visits.map(v => v[key]));
    return value === null ? null : Math.round(value);
  }
  return { ready: timing("ready"), fcp: timing("fcp"), lcp: timing("lcp") };
}

// Spoken only here, so no recorded sample or earlier take can answer for the model.
const SCRIPTS = [
  "The ferry leaves at nine, and the last bus meets it by the old lighthouse. Bring a warm coat.",
  "Please water the tomatoes tonight. The hose is behind the shed, next to the blue watering can.",
  "Our train was late again, so we walked along the canal and counted the painted boats.",
  "Turn left after the bakery and keep going until the road meets the river. We will wait there.",
  "The recipe needs two lemons, a cup of rice and more patience than you would expect.",
  "She folded the map, checked the weather once more and set off across the quiet valley.",
];

export function options(argv) {
  const out = { base: "http://127.0.0.1:8961", tools: TOOLS, repeats: 3, visits: 3, think: 2500, pause: 0, choose: 0, label: "run", cold: false, resources: false, off: [], headed: false, inputs: {} };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--cold" || flag === "--headed" || flag === "--resources") out[flag.slice(2)] = true;
    else if (flag === "--tools" || flag === "--off") out[flag.slice(2)] = argv[++i].split(",");
    else if (flag === "--input") { const [id, path] = argv[++i].split("="); out.inputs[id] = path; }
    else if (["--repeats", "--visits", "--think", "--pause", "--choose"].includes(flag)) out[flag.slice(2)] = Number(argv[++i]);
    else if (["--base", "--label"].includes(flag)) out[flag.slice(2)] = argv[++i];
    else throw Error("Unknown option " + flag);
  }
  for (const id of out.tools) if (!TOOLS.includes(id)) throw Error("Unknown tool " + id);
  for (const key of ["visits", "repeats", "think", "pause", "choose"]) {
    if (!Number.isSafeInteger(out[key]) || out[key] < (key === "visits" ? 1 : 0)) throw Error("Invalid --" + key);
  }
  if (out.resources && !/^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(out.base)) {
    throw Error("--resources needs a loopback HTTP origin to separate HTTPS downloads from site assets");
  }
  return out;
}

// Runs in the page before its own code.
function instrument(hideGPU) {
  if (hideGPU) Object.defineProperty(Navigator.prototype, "gpu", { configurable: true, get: () => undefined });
  const lat = window.__lat = { long: [], shift: 0, sounds: [], marks: {} };
  const observe = (type, f) => { try { new PerformanceObserver(l => l.getEntries().forEach(f)).observe({ type, buffered: true }); } catch {} };
  observe("longtask", e => lat.long.push([e.startTime, e.duration]));
  observe("layout-shift", e => { if (!e.hadRecentInput) lat.shift += e.value; });
  observe("largest-contentful-paint", e => { lat.lcp = e.startTime; });
  // Observe playback calls. This does not measure acoustic onset.
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...args) {
    // Speech plays at 24 kHz. The panel's own key sounds use the device rate.
    const result = start.apply(this, args);
    if (this.buffer?.sampleRate === 24000 && this.buffer.length > 2400) lat.sounds.push(performance.now());
    return result;
  };
  // The panel unlocks playback with a silent clip shorter than this.
  const heard = e => { if (e.target.duration > 0.2) lat.sounds.push(performance.now()); };
  addEventListener("playing", heard, true);
  const NativeAudio = window.Audio;
  window.Audio = class extends NativeAudio {
    constructor(...a) { super(...a); this.addEventListener("playing", heard); }
  };
  addEventListener("click", e => { if (e.target.closest?.("button")) lat.clicked = performance.now(); }, true);
  addEventListener("change", e => { if (e.target.type === "file") lat.clicked = performance.now(); }, true);
}

const blocked = (page, from, to) => page.evaluate(([from, to]) => {
  let total = 0, longest = 0;
  for (const [start, ms] of window.__lat.long) {
    if (start + ms < from || start > to) continue;
    total += Math.max(0, ms - 50);
    longest = Math.max(longest, ms);
  }
  return { blocked_ms: Math.round(total), longest_ms: Math.round(longest) };
}, [from, to ?? 1e12]);

// Give a tool its file: straight to its input, or through Choose and a while in the picker.
async function open(page, input, button, file, choose) {
  if (!choose) return input.setInputFiles(file);
  const picker = page.waitForEvent("filechooser");
  await button.click();
  const chooser = await picker;
  await page.waitForTimeout(choose);
  await chooser.setFiles(file);
}

// When each tool can take input, and how one job is started and seen to finish.
const flows = {
  voice: {
    ready: page => page.locator("#v-playBtn").waitFor(),
    async job(page, n, file, { pause }) {
      const edit = page.locator("#v-editBtn");
      await edit.click();
      await page.locator("#v-editor").fill(SCRIPTS[n % SCRIPTS.length]);
      await edit.click();
      await page.waitForTimeout(pause);
      await page.evaluate(() => { window.__lat.sounds = []; });
      await page.locator("#v-playBtn").click();
      const result = await waitForOutput(page, "voice");
      const backend = await page.locator("[data-backend]").first().getAttribute("data-backend");
      if (await page.locator("#v-playBtn").getAttribute("aria-label") === "Pause") await page.locator("#v-playBtn").click();
      return { ...result, backend };
    },
  },
  transcribe: {
    ready: page => page.locator("#tx-sampleBtn").waitFor(),
    async job(page, n, file = "public/examples/jfk.wav", { choose } = {}) {
      await page.evaluate(() => { document.querySelector("#tx-output").textContent = ""; });
      await open(page, page.locator("#tx-file"), page.locator("#tx-pickBtn"), file, choose);
      return waitForOutput(page, "transcribe");
    },
    output: page => page.locator("#tx-output").textContent(),
  },
};
for (const id of ["cutout", "clean-audio", "upscale"]) {
  const panel = `main[data-panel="${id}"]`;
  flows[id] = {
    ready: page => page.locator(panel + " .example").waitFor(),
    async job(page, n, file, { choose } = {}) {
      const root = page.locator(panel), again = root.getByRole("button", { name: "Start over" });
      if (await again.isVisible()) await again.click();
      if (file) await open(page, root.locator('input[type="file"]'), root.locator(".pick"), file, choose);
      else await root.locator(".example").click();
      return waitForOutput(page, id);
    },
    output: id === "clean-audio" ? null : page => page.evaluate(async selector => {
      const canvas = document.querySelector(selector);
      if (!canvas?.width) throw Error("Missing result canvas");
      const blob = await new Promise(resolve => canvas.toBlob(resolve));
      if (!blob?.size) throw Error("Empty result canvas");
      return new Uint8Array(await blob.arrayBuffer()).join();
    }, panel + (id === "upscale" ? " .compare-side:nth-child(2) canvas" : " .checker canvas")),
  };
}

// Self-contained for Playwright. A progress message, an empty transcript and a
// disabled export are all possible before there is anything someone can keep.
export function outputReady(id) {
  const available = button => button && !button.disabled && button.getClientRects().length;
  if (id === "voice") {
    if (!window.__lat.sounds.length || !available(document.querySelector("#v-wavBtn")) ||
        !document.querySelector("#v-cancel").hidden) return false;
  } else if (id === "transcribe") {
    if (!document.querySelector("#tx-output").textContent.trim() || !available(document.querySelector("#tx-copyBtn"))) return false;
  } else {
    const root = document.querySelector(`main[data-panel="${id}"]`);
    const label = { cutout: "Save transparent PNG", "clean-audio": "Save clean WAV", upscale: "Save PNG" }[id];
    if (![...root.querySelectorAll(".output button")].some(b => b.textContent.trim() === label && available(b))) return false;
  }
  const from = window.__lat.clicked, at = performance.now();
  return { from, ms: (id === "voice" ? window.__lat.sounds[0] : at) - from, exportMs: at - from };
}

async function waitForOutput(page, id) {
  const handle = await page.waitForFunction(outputReady, id, { polling: "raf", timeout: 300_000 });
  const result = await handle.jsonValue();
  if (!(result.ms >= 0 && result.ms <= result.exportMs)) throw Error("Missing or out-of-order job timestamps");
  return result;
}

// Observe the entire browser context, including model workers. Count downloads
// from before navigation so an on-open preload cannot disappear from the report.
export async function measureJob(context, read, phase, work) {
  const stop = await monitorRenderer(read);
  const tracker = trackTransfers(context, { timing: true });
  try {
    const value = await work();
    const [renderer, transfer] = await Promise.all([stop(), tracker.read(phase !== "cold")]);
    const { requests, coldBytes, transferGaps, transferDiagnostics, spanMs } = transfer;
    return { ...value, phase, renderer, download: { requests, bodyBytes: coldBytes,
      spanMs, gaps: transferGaps, byHost: transferDiagnostics?.byHost } };
  } finally {
    tracker.detach();
    await stop();
  }
}

export async function visit(context, id, opts, jobs, seed, read) {
  const page = await context.newPage();
  const row = { jobs: [], errors: [] };
  try {
    await page.addInitScript(instrument, opts.off.includes("webgpu"));
    const cdp = await context.newCDPSession(page);
    await cdp.send("Network.enable");
    let bytes = 0;
    cdp.on("Network.loadingFinished", e => { bytes += e.encodedDataLength; });
    page.on("pageerror", () => row.errors.push("pageerror"));
    async function navigate() {
      await page.goto(`${opts.base}/${id}?td_probe=audit`, { waitUntil: "commit" });
      await flows[id].ready(page);
      Object.assign(row, await page.evaluate(() => {
        const nav = performance.getEntriesByType("navigation")[0];
        return { ready: performance.now(), ttfb: nav.responseStart,
          fcp: performance.getEntriesByName("first-contentful-paint")[0]?.startTime };
      }));
      await page.waitForTimeout(opts.think);
      Object.assign(row, await page.evaluate(() => ({ lcp: window.__lat.lcp, cls: window.__lat.shift })),
        { load: await blocked(page, 0, row.ready + opts.think), page_bytes: bytes });
    }
    for (let n = 0; n < jobs; n++) {
      const phase = n ? "warm" : seed ? "return" : "cold";
      const work = async () => {
        if (!n) await navigate();
        return flows[id].job(page, seed + n, opts.inputs[id], opts);
      };
      const { from, ms, exportMs, ...details } = read ? await measureJob(context, read, phase, work) : await work();
      // Keep PNG encoding and copying the output out of the measured memory window.
      const output = await flows[id].output?.(page);
      row.jobs.push({ ...details, ms: Math.round(ms), export_ms: Math.round(exportMs),
        ...(n === 0 && { navigation_to_result_ms: Math.round(from + ms) }),
        ...await blocked(page, from, from + ms),
        ...(output && { hash: createHash("sha256").update(output).digest("hex").slice(0, 12) }) });
      await page.waitForTimeout(400);
    }
    return row;
  } finally {
    await page.close();
  }
}

export async function run(opts) {
  const { chromium } = await import("@playwright/test");
  const results = {};
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
  const runner = opts.resources && { head: git("rev-parse", "HEAD"), dirty: !!git("status", "--porcelain"),
    utc: new Date().toISOString(), platform: process.platform, arch: process.arch, node: process.version };
  for (const id of opts.tools) {
    const profile = mkdtempSync(join(tmpdir(), "td-latency-"));
    const context = await chromium.launchPersistentContext(profile, {
      channel: "chrome", headless: !opts.headed, viewport: { width: 1280, height: 900 }, args: ["--mute-audio", "--autoplay-policy=no-user-gesture-required"],
    });
    try {
      // The first visit fills the caches. It counts only with --cold.
      const browser = opts.resources && context.browser();
      const cdp = opts.resources && await browser.newBrowserCDPSession();
      const read = cdp && (() => rendererMiB(cdp));
      const first = await visit(context, id, opts, 1, 0, read);
      const visits = [];
      for (let v = 0; v < opts.visits; v++) visits.push(await visit(context, id, opts, 1 + opts.repeats, v + 1, read));
      const jobs = visits.map(v => v.jobs), repeats = jobs.flatMap(j => j.slice(1));
      const r = results[id] = {
        ...(opts.resources && { resources: { runner: { ...runner, chrome: browser.version() },
          config: { visits: opts.visits, repeats: opts.repeats, think: opts.think, pause: opts.pause, choose: opts.choose,
            headed: opts.headed, hideWebGPU: opts.off.includes("webgpu"), customInput: !!opts.inputs[id] },
          visits: opts.cold ? [first, ...visits] : visits } }),
        ...(opts.cold && { cold: { ...startup([first]), result: first.jobs[0].ms, page_kb: Math.round(first.page_bytes / 1024) } }),
        ...startup(visits),
        cls: +Math.max(...visits.map(v => v.cls)).toFixed(4), load_blocked: median(visits.map(v => v.load.blocked_ms)),
        first: median(jobs.map(j => j[0].ms)), repeat: median(repeats.map(j => j.ms)),
        first_all: jobs.map(j => j[0].ms), repeat_all: repeats.map(j => j.ms),
        blocked: median(repeats.map(j => j.blocked_ms)), longest: median(repeats.map(j => j.longest_ms)),
        first_blocked: median(jobs.map(j => j[0].blocked_ms)), first_longest: median(jobs.map(j => j[0].longest_ms)),
        backend: jobs.at(-1).at(-1).backend, hashes: [...new Set(jobs.flat().map(j => j.hash).filter(Boolean))],
        errors: [...first.errors, ...visits.flatMap(v => v.errors)],
      };
      const { resources: _resources, ...summary } = r;
      console.log(id, JSON.stringify(summary));
    } finally {
      await context.close();
      rmSync(profile, { recursive: true, force: true });
    }
  }
  mkdirSync("dist/web-latency", { recursive: true });
  writeFileSync(`dist/web-latency/${opts.label}.json`, JSON.stringify(results, null, 2));
  return results;
}

if (isMain(import.meta)) {
  guardArgs(null, import.meta);
  const results = await run(options(process.argv.slice(2)));
  console.table(Object.fromEntries(Object.entries(results).map(([id, r]) => [id, { ready: r.ready, fcp: r.fcp, cold: r.cold?.result, first: r.first, repeat: r.repeat, blocked: r.blocked, longest: r.longest, backend: r.backend }])));
}
