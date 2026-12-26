// Private direct Q4 Mac pilot. From the repository root:
// node prototypes/flux-q4-device-pilot/run.mjs --inspect   (offline, no GPU)
// node prototypes/flux-q4-device-pilot/run.mjs --physical (authorized GPU slot only)
// Add --size 1024 for a separate large square trial. Default is 512.
// See README.md for required local files, safeguards and interpretation.
import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, openAsBlob, readFileSync, renameSync,
  rmdirSync, statfsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Script } from "node:vm";
import { isMain, readArgs, refuse } from "../../scripts/args.mjs";
import { verifyPackage } from "../../scripts/flux-compact-loader.mjs";
import { compactWorker } from "../../scripts/flux-compact-worker.mjs";
import { verifySaved } from "../../scripts/flux-repeat.mjs";
import { newQaRun } from "../../src/telemetry/qa-run.js";
import { fluxCompact } from "../../src/tools/flux-compact.js";

const lab = join(homedir(), "tooldrawer-lab/flux");
const output = join(lab, "runs/compact26/hardware");
const { q4 } = fluxCompact;
const sha = bytes => hash("sha256", bytes);
const asset = name => readFileSync(new URL("../../public/flux/" + name, import.meta.url), "utf8");
const prompts = [
  "A red ceramic teapot between two blue cups on white linen, overhead product photograph.",
  "A blue tool chest on a wooden bench in afternoon sunlight.",
];

// Replace only the preview's OPFS and transfer path. Keep the current worker's
// locking, session reuse, packed uploads, per-tensor checks and render loop.
// Kept as text because every name in it belongs to the worker.
const prepare = `async function prepare(request) {
  const grid = imageGrid(request);
  if (request.action !== "generate" || request.allowDownload !== false || request.reference ||
      grid.width !== grid.height || navigator.deviceMemory < 8) throw Error();
  const files = await verifyPackage({ manifest: new Blob([compactRaw]), files: request.files },
    compactPin, compactShapes, compactOriginal, 4);
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
  if (adapter?.info?.vendor !== "apple" || adapter.info.isFallbackAdapter !== false ||
      fluxSoftwareGpu(adapter) || !fluxKernelLimits(adapter.limits)) throw Error();
  const { maxBufferSize, maxStorageBufferBindingSize } = adapter.limits;
  const limit = fluxBufferLimit(grid);
  if (!limit || Math.min(maxBufferSize, maxStorageBufferBindingSize) < limit) throw Error();
  postMessage({ adapter: { vendor: "apple", maxBufferSize, maxStorageBufferBindingSize } });
  await generate(request.prompt, files, adapter, grid, limit);
}`;

export function directWorker(source) {
  // Text pictures never save the picture encoder. Drop that download too, so
  // the pilot's worker holds no code that can reach a server.
  for (const [name, next] of [["prepare\\(request", prepare],
    ["compactBlock\\(", 'function compactBlock() { throw Error("The pilot is offline"); }'],
    ["saveEncoder\\(", 'function saveEncoder() { throw Error("The pilot is offline"); }']]) {
    const before = source.match(new RegExp("^async function " + name + "[^]*?^\\}$", "gm"));
    if (before?.length !== 1) throw Error("Unexpected worker layout");
    source = source.replace(before[0], () => next);
  }
  const code = asset("device.js") + "\n" + source;
  new Script(code);
  return code;
}

export async function snapshot() {
  const dir = join(lab, "runs/q8-next/q4pack/artifacts");
  const raw = readFileSync(join(dir, "manifest.json"));
  const source = directWorker(compactWorker(q4, raw)); // checks pin before reading any filenames
  const files = {}, paths = [];
  for (const name of Object.keys(JSON.parse(raw).files)) {
    const path = join(dir, name);
    if (!lstatSync(path).isFile()) throw Error("Expected a regular Q4 file");
    files[name] = await openAsBlob(path);
    paths.push(path);
  }
  const { expected } = await verifyPackage({ manifest: new Blob([raw]), files }, q4.pin,
    JSON.parse(asset("shapes.json")), JSON.parse(asset("manifest.json")), 4);
  const packageBytes = Object.values(files).reduce((n, file) => n + file.size, 0);
  if (packageBytes !== q4.bytes) throw Error("Q4 package size mismatch");
  const inventory = { pin: q4.pin, worker: sha(source), packageBytes, tensors: expected.size,
    estimatedWeightBufferBytes: [...expected.values()].reduce((n, t) => n + Math.ceil(t.bytes / 4) * 4, 0) };
  return { inventory, paths, source };
}

const command = (path, ...args) => execFileSync(path, args, { encoding: "utf8", timeout: 3000 }).trim();
const sys = key => command("/usr/sbin/sysctl", "-n", key);
export function hardware() {
  if (process.platform !== "darwin") return { platform: process.platform };
  return { platform: process.platform, model: sys("hw.model"), ramBytes: Number(sys("hw.memsize")),
    cpu: sys("machdep.cpu.brand_string"), virtual: sys("kern.hv_vmm_present"),
    macOS: command("/usr/bin/sw_vers", "-productVersion") };
}

export function target(host) {
  return host.platform === "darwin" && /^Mac\w*\d+,\d+$/.test(host.model) &&
    /^Apple M\d/.test(host.cpu) && host.virtual === "0" &&
    [16, 24, 32].some(gib => host.ramBytes === gib * 2 ** 30);
}

// System-wide counters. Stop on pressure, swap growth or a gap in coverage.
export function sample() {
  const vm = command("/usr/bin/vm_stat");
  return {
    pressure: Number(sys("kern.memorystatus_vm_pressure_level")),
    swapMiB: Number(sys("vm.swapusage").match(/used =\s*([\d.]+)M/)[1]),
    swapouts: Number(vm.match(/Swapouts:\s+(\d+)/)[1]),
    compressorBytes: Number(vm.match(/Pages occupied by compressor:\s+(\d+)/)[1]) *
      Number(vm.match(/page size of (\d+)/)[1]),
  };
}

export function checkSample(samples) {
  const [baseline] = samples, s = samples.at(-1), gap = s.at - (samples.at(-2)?.at ?? 0);
  if (![s.swapouts, s.swapMiB, s.compressorBytes, gap].every(v => Number.isFinite(v) && v >= 0) ||
      gap <= 0 || gap > 2500 ||
      s.pressure !== 1 || s.swapouts !== baseline.swapouts || s.swapMiB > baseline.swapMiB)
    throw Error("Inconclusive memory trace");
}

// Runs in the isolated page. Time from worker creation (or repeat dispatch)
// through the returned blob. Decode, download and disk checks are separate.
export async function render({ source, prompt, size }) {
  const files = Object.fromEntries([...document.querySelector("input").files].map(f => [f.name, f]));
  const start = performance.now();
  if (source) {
    const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
    window.pilot = new Worker(url);
    URL.revokeObjectURL(url);
  }
  const worker = window.pilot;
  const steps = [], adapters = [];
  const result = await new Promise((resolve, reject) => {
    worker.onerror = worker.onmessageerror = () => reject(Error("Worker stopped"));
    worker.onmessage = ({ data }) => {
      if (data.error || data.released) reject(Error("Render failed"));
      if (data.adapter) adapters.push(data.adapter);
      if (data.status?.includes("Step ")) steps.push(data.status);
      if (data.blob) resolve(data);
    };
    worker.postMessage({ action: "generate", width: size, height: size, seed: 449753799,
      retain: true, allowDownload: false, prompt, files });
  });
  const ms = performance.now() - start;
  const { blob, width, height, model, reused, resident } = result;
  if (blob.type !== "image/png" || blob.size > size * size * 4 + 65536) throw Error("Unexpected export");
  const img = document.querySelector("img");
  if (img.src) URL.revokeObjectURL(img.src);
  img.src = document.querySelector("a").href = URL.createObjectURL(blob);
  await img.decode();
  const digest = await crypto.subtle.digest("SHA-256", await (await fetch(img.src)).arrayBuffer());
  const previewHash = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("");
  return { ms, adapters, steps, previewHash, width, height, model, reused, resident };
}

export function checkExport(result, bytes, size, previous) {
  const repeat = !!previous;
  const adapter = result.adapters[0];
  const limit = Math.max(805306368, size * size * 1024);
  if (!repeat && (adapter?.vendor !== "apple" ||
      ![adapter.maxBufferSize, adapter.maxStorageBufferBindingSize].every(n => Number.isSafeInteger(n) && n >= limit)))
    throw Error("Missing hardware evidence");
  if (result.model !== "q4" || result.width !== size || result.height !== size ||
      result.reused !== repeat || result.resident !== true || result.adapters.length !== (repeat ? 0 : 1) ||
      result.steps.length !== 4 || result.steps.some((s, i) => s !== "Drawing · Step " + (i + 1) + " of 4") ||
      !Number.isFinite(result.ms) || !(result.ms > 0 && result.ms <= 360000) || previous?.hash === result.previewHash)
    throw Error("Unexpected Q4 job or stale output");
  return verifySaved(bytes, result.previewHash, size);
}

async function run(host, port, size) {
  if (!target(host)) throw Error("Requires a physical 16, 24 or 32 GiB Apple Silicon Mac");
  const { inventory, source, paths } = await snapshot();
  const { chromium } = await import("@playwright/test");
  const lock = join(lab, "gpu-dec26.lock");
  const row = { protocol: "direct-q4-v3", size, started: new Date().toISOString(), qaRun: newQaRun(),
    revision: command("git", "rev-parse", "HEAD"), seed: 449753799,
    host, inventory, samples: [], jobs: [], status: "interrupted", quality: "not_run" };
  mkdirSync(output, { recursive: true, mode: 0o700 });
  mkdirSync(lock);
  let browser, interval, deadline;
  try {
    const dir = mkdtempSync(join(output, "attempt-"));
    const receipt = join(dir, "receipt.json");
    writeFileSync(receipt, JSON.stringify(row), { flag: "wx" });
    console.log(receipt);
    const start = performance.now();
    let stopped = false;
    function record() {
      if (stopped) throw Error();
      try {
        const { bavail, bsize } = statfsSync(dir);
        if (bavail * bsize < 31 * 2 ** 30) throw Error("Disk reserve");
        row.samples.push({ ...sample(), at: performance.now() - start });
        checkSample(row.samples);
      } catch {
        stop("memory_or_disk");
        throw Error("Memory or disk check failed");
      }
    }
    function stop(reason) {
      if (!stopped) row.status = reason;
      stopped = true;
      clearInterval(interval);
      void browser?.close().catch(() => {});
    }
    try {
      row.stage = "preflight";
      record();
      interval = setInterval(() => {
        try { record(); } catch { /* record already stopped the trial */ }
      }, 1000);
      row.stage = "browser";
      browser = await chromium.launch({ channel: "chrome", headless: false });
      if (stopped) throw Error();
      row.chrome = browser.version();
      const page = await browser.newPage({ offline: true, serviceWorkers: "block", acceptDownloads: true,
        extraHTTPHeaders: { "X-ToolDrawer-Probe": "audit", "X-ToolDrawer-QA-Run": row.qaRun } });
      const url = "http://127.0.0.1:" + port + "/?td_probe=audit";
      await page.route("**/*", route => route.request().url() === url
        ? route.fulfill({ contentType: "text/html", body: '<input type=file multiple><a download="image.png">Save</a><img>' })
        : route.abort());
      await page.goto(url);
      await page.setInputFiles("input", paths);
      let previous;
      for (const stage of ["first", "repeat"]) {
        row.stage = stage;
        record();
        deadline = setTimeout(() => stop("timeout"), 360000);
        const prompt = prompts[row.jobs.length];
        const result = await page.evaluate(render, { source: previous ? null : source, prompt, size });
        clearTimeout(deadline);
        row.jobs.push({ stage, promptHash: sha(prompt), ...result });
        row.stage = stage + "_export";
        const [download] = await Promise.all([page.waitForEvent("download"), page.locator("a").click()]);
        const path = join(dir, stage + ".png");
        await download.saveAs(path);
        previous = checkExport(result, readFileSync(path), size, previous);
        row.jobs.at(-1).png = previous;
        record();
      }
      if (!stopped) row.status = "observed";
    } catch {
      if (!stopped) row.status = "failed";
    } finally {
      clearInterval(interval);
      clearTimeout(deadline);
    }
    writeFileSync(receipt + ".tmp", JSON.stringify(row, null, 2), { flag: "wx" });
    renameSync(receipt + ".tmp", receipt);
    console.log(row.status);
    if (row.status !== "observed") process.exitCode = 1;
  } finally {
    try { await browser?.close(); } finally { rmdirSync(lock); }
  }
}

if (isMain(import.meta)) {
  const args = readArgs(null, import.meta, { inspect: { type: "boolean" }, physical: { type: "boolean" },
    size: { type: "string", default: "512" } });
  if (args.inspect === args.physical) refuse("Choose --inspect or --physical.", import.meta);
  if (!["512", "1024"].includes(args.size)) refuse("Choose --size 512 or --size 1024.", import.meta);
  const size = Number(args.size);
  if (args.inspect) {
    const host = hardware();
    const report = { host, target: target(host), size, generation: "not_run",
      counters: host.platform === "darwin" ? sample() : null };
    try {
      report.inventory = (await snapshot()).inventory;
    } catch (error) {
      report.inventoryError = error.code === "ENOENT" ? "missing_files" : "package_or_worker";
      process.exitCode = 1;
    }
    console.log(JSON.stringify(report, null, 2));
  } else {
    const port = Number(process.env.QA_PORT);
    if (process.env.TOOLDRAWER_DIAGNOSTICS !== "audit" || !Number.isInteger(port) ||
        port < 1024 || port > 65535 || [60948, 60949, 61758, 61759].includes(port))
      refuse("Use audit diagnostics and a separate QA_PORT.", import.meta);
    await run(hardware(), port, size);
  }
}
