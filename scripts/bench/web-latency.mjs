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
// Timings are medians. Compare labels from the same machine and the same hour only.
import { chromium } from "@playwright/test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const TOOLS = ["voice", "transcribe", "cutout", "clean-audio", "upscale"];
export const median = list => {
  const s = list.filter(Number.isFinite).sort((a, b) => a - b);
  return s.length ? s[(s.length - 1) >> 1] : null;
};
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
  const out = { base: "http://127.0.0.1:8961", tools: TOOLS, repeats: 3, visits: 3, think: 2500, pause: 0, choose: 0, label: "run", cold: false, off: [], headed: false, inputs: {} };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--cold" || flag === "--headed") out[flag.slice(2)] = true;
    else if (flag === "--tools" || flag === "--off") out[flag.slice(2)] = argv[++i].split(",");
    else if (flag === "--input") { const [id, path] = argv[++i].split("="); out.inputs[id] = path; }
    else if (["--repeats", "--visits", "--think", "--pause", "--choose"].includes(flag)) out[flag.slice(2)] = Number(argv[++i]);
    else if (["--base", "--label"].includes(flag)) out[flag.slice(2)] = argv[++i];
    else throw Error("Unknown option " + flag);
  }
  for (const id of out.tools) if (!TOOLS.includes(id)) throw Error("Unknown tool " + id);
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
  // The first sound a person hears, whichever player makes it.
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...args) {
    // Speech plays at 24 kHz. The panel's own key sounds use the device rate.
    if (this.buffer?.sampleRate === 24000 && this.buffer.length > 2400) lat.sounds.push(performance.now());
    return start.apply(this, args);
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
      const first = await page.waitForFunction(() => window.__lat.sounds[0] ?? false, null, { polling: "raf", timeout: 300_000 });
      const at = await first.jsonValue();
      await page.locator("#v-cancel").waitFor({ state: "hidden", timeout: 300_000 });
      const from = await page.evaluate(() => window.__lat.clicked);
      const backend = await page.locator("[data-backend]").first().getAttribute("data-backend");
      await page.locator("#v-playBtn").click();
      return { from, ms: at - from, backend };
    },
  },
  transcribe: {
    ready: page => page.locator("#tx-sampleBtn").waitFor(),
    async job(page, n, file = "public/examples/jfk.wav", { choose } = {}) {
      await page.evaluate(() => { document.querySelector("#tx-output").textContent = ""; });
      await open(page, page.locator("#tx-file"), page.locator("#tx-pickBtn"), file, choose);
      const done = await page.waitForFunction(() => {
        const text = document.querySelector("#tx-output"), wrap = document.querySelector("#tx-result");
        return !wrap.hidden && text.textContent.trim().length > 40 && performance.now();
      }, null, { polling: "raf", timeout: 300_000 });
      const at = await done.jsonValue(), from = await page.evaluate(() => window.__lat.clicked);
      const text = await page.locator("#tx-output").textContent();
      return { from, ms: at - from, output: text };
    },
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
      const done = await page.waitForFunction(panel => {
        const root = document.querySelector(panel);
        return root.querySelector("progress").hidden && root.querySelector(".output").childElementCount > 0 && performance.now();
      }, panel, { polling: "raf", timeout: 300_000 });
      const at = await done.jsonValue(), from = await page.evaluate(() => window.__lat.clicked);
      // Same pixels, same answer: hash what is on screen so a faster path that changes it shows.
      const output = await page.evaluate(async panel => {
        const canvas = document.querySelector(panel + " .output canvas");
        if (!canvas?.width) return "";
        return new Uint8Array(await new Response(await new Promise(r => canvas.toBlob(r))).arrayBuffer()).join();
      }, panel).catch(() => "");
      return { from, ms: at - from, output };
    },
  };
}

async function visit(context, id, opts, jobs, seed) {
  const page = await context.newPage();
  await page.addInitScript(instrument, opts.off.includes("webgpu"));
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  let bytes = 0;
  cdp.on("Network.loadingFinished", e => { bytes += e.encodedDataLength; });
  const failed = [];
  page.on("pageerror", e => failed.push(e.message));
  await page.goto(`${opts.base}/${id}?td_probe=audit`, { waitUntil: "commit" });
  await flows[id].ready(page);
  const row = await page.evaluate(() => {
    const nav = performance.getEntriesByType("navigation")[0];
    return { ready: performance.now(), ttfb: nav.responseStart,
      fcp: performance.getEntriesByName("first-contentful-paint")[0]?.startTime };
  });
  await page.waitForTimeout(opts.think);
  Object.assign(row, await page.evaluate(() => ({ lcp: window.__lat.lcp, cls: window.__lat.shift })), { load: await blocked(page, 0, row.ready + opts.think), page_bytes: bytes });
  row.jobs = [];
  for (let n = 0; n < jobs; n++) {
    const { from, ms, output, backend } = await flows[id].job(page, seed + n, opts.inputs[id], opts);
    row.jobs.push({ ms: Math.round(ms), ...await blocked(page, from, from + ms), ...(backend && { backend }),
      ...(output && { hash: createHash("sha256").update(output).digest("hex").slice(0, 12) }) });
    await page.waitForTimeout(400);
  }
  row.errors = failed;
  await page.close();
  return row;
}

export async function run(opts) {
  const results = {};
  for (const id of opts.tools) {
    const profile = mkdtempSync(join(tmpdir(), "td-latency-"));
    const context = await chromium.launchPersistentContext(profile, {
      channel: "chrome", headless: !opts.headed, viewport: { width: 1280, height: 900 }, args: ["--mute-audio", "--autoplay-policy=no-user-gesture-required"],
    });
    try {
      // The first visit fills the caches. It counts only with --cold.
      const first = await visit(context, id, opts, 1, 0);
      const visits = [];
      for (let v = 0; v < opts.visits; v++) visits.push(await visit(context, id, opts, 1 + opts.repeats, v + 1));
      const jobs = visits.map(v => v.jobs), repeats = jobs.flatMap(j => j.slice(1));
      const r = results[id] = {
        ...(opts.cold && { cold: { ready: Math.round(first.ready), fcp: Math.round(first.fcp), lcp: Math.round(first.lcp), result: first.jobs[0].ms, page_kb: Math.round(first.page_bytes / 1024) } }),
        ready: Math.round(median(visits.map(v => v.ready))), fcp: Math.round(median(visits.map(v => v.fcp))), lcp: Math.round(median(visits.map(v => v.lcp))),
        cls: +Math.max(...visits.map(v => v.cls)).toFixed(4), load_blocked: median(visits.map(v => v.load.blocked_ms)),
        first: median(jobs.map(j => j[0].ms)), repeat: median(repeats.map(j => j.ms)),
        first_all: jobs.map(j => j[0].ms), repeat_all: repeats.map(j => j.ms),
        blocked: median(repeats.map(j => j.blocked_ms)), longest: median(repeats.map(j => j.longest_ms)),
        first_blocked: median(jobs.map(j => j[0].blocked_ms)), first_longest: median(jobs.map(j => j[0].longest_ms)),
        backend: jobs.at(-1).at(-1).backend, hashes: [...new Set(jobs.flat().map(j => j.hash).filter(Boolean))],
        errors: [...first.errors, ...visits.flatMap(v => v.errors)],
      };
      console.log(id, JSON.stringify(r));
    } finally {
      await context.close();
      rmSync(profile, { recursive: true, force: true });
    }
  }
  mkdirSync("dist/web-latency", { recursive: true });
  writeFileSync(`dist/web-latency/${opts.label}.json`, JSON.stringify(results, null, 2));
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const results = await run(options(process.argv.slice(2)));
  console.table(Object.fromEntries(Object.entries(results).map(([id, r]) => [id, { ready: r.ready, fcp: r.fcp, cold: r.cold?.result, first: r.first, repeat: r.repeat, blocked: r.blocked, longest: r.longest, backend: r.backend }])));
}
