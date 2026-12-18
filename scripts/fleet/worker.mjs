// Runs in a private copy of the test inputs. Only the small JSON receipt goes to stdout.
import { spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { once } from "node:events";
import { cpus, totalmem, arch, platform, release } from "node:os";
import { existsSync, mkdirSync, openSync, closeSync, readFileSync, writeFileSync } from "node:fs";
import { gpuLaunchOptions, hardwareGpu, playwrightArgs, score, selection } from "./plan.mjs";
import { validQaRun } from "../../src/telemetry/qa-run.js";

const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const job = read("qa-run.json");
const command = (file, args = []) =>
  spawnSync(file, args, { encoding: "utf8", timeout: 10000 }).stdout?.trim() || null;
const hardware = {
  os: platform(),
  release: release(),
  arch: arch(),
  cpu: cpus()[0]?.model,
  threads: cpus().length,
  ramGiB: Math.round(totalmem() / 2 ** 30),
  node: process.version,
};
if (platform() === "linux") {
  hardware.graphics = command("lspci", ["-nn"])
    ?.split("\n")
    .filter((line) => /VGA compatible|3D controller|Display controller/i.test(line));
} else if (platform() === "darwin") {
  hardware.graphics = command("system_profiler", ["SPDisplaysDataType"])
    ?.split("\n")
    .filter((line) => line.includes("Chipset Model:"))
    .map((line) => line.split(": ").pop());
}
// This host's QA run ("<job qa_run>-<host>"), set by run.mjs. Playwright inherits it.
const hostRun = validQaRun(process.env.QA_RUN) ? process.env.QA_RUN : undefined;
const receipt = { ...job, host_qa_run: hostRun, hardware, started: new Date().toISOString(), status: "blocked", runs: [] };
mkdirSync("dist", { recursive: true });
const log = openSync("dist/worker.log", "a");
function run(file, args, env = process.env) {
  const result = spawnSync(file, args, { stdio: ["ignore", log, log], env });
  if (result.error || result.signal) throw Error(file + " could not finish");
  return result.status;
}

async function probe() {
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({
    channel: "chrome",
    ...(job.suite === "gpu"
      ? gpuLaunchOptions()
      : { executablePath: process.env.QA_CHROME_PATH || undefined, headless: !job.headed }),
  });
  try {
    hardware.browser = browser.version();
    const page = await browser.newPage();
    await page.route("http://127.0.0.1/**", (route) =>
      route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Local hardware check</title>" }),
    );
    await page.goto("http://127.0.0.1/");
    hardware.adapter = await page.evaluate(async () => {
      const adapter = await navigator.gpu?.requestAdapter();
      if (!adapter) return null;
      const { vendor, architecture, description, isFallbackAdapter } = adapter.info || {};
      return {
        vendor,
        architecture,
        description,
        fallback: isFallbackAdapter ?? adapter.isFallbackAdapter ?? null,
      };
    });
  } finally {
    await browser.close();
  }
}

async function runSuite(seed) {
  const s = createServer().listen(0, "127.0.0.1");
  await once(s, "listening");
  const port = s.address().port;
  s.close();
  await once(s, "close");
  const out = "dist/qa-" + port;
  const env = {
    ...process.env,
    QA_PORT: String(port),
    QA_SEED: String(seed),
    QA_WEBGPU: job.suite === "gpu" ? "1" : "0",
    QA_MODEL_CACHE: existsSync("dist/qa-models") ? "1" : "0",
    WRANGLER_SEND_METRICS: "false",
  };
  const exit = run(process.execPath, ["node_modules/@playwright/test/cli.js", ...playwrightArgs(job)], env);
  if (!existsSync(out + "/results.json")) throw Error("No Playwright report. Inspect dist/worker.log");
  const report = read(out + "/results.json");
  const result = score(report, exit, job.suite);
  const actual = selection(report);
  if (actual !== job.selection) {
    result.status = "failed";
    result.missing.push("test list mismatch");
  }
  // The id the Playwright report recorded, so results and events join.
  const qa_run = report.config?.metadata?.qa_run;
  return { ...result, selection: actual, seed, out, durationMs: Math.round(report.stats.duration),
    ...(validQaRun(qa_run) ? { qa_run } : {}) };
}

try {
  for (const bin of ["npm", "bun", "wrangler"]) {
    const version = command(bin, ["--version"]);
    if (!version) throw Error(bin + " is missing from PATH");
    hardware[bin] = version.split("\n").at(-1);
  }
  if (!existsSync("node_modules") && run("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"]) !== 0)
    throw Error("npm ci failed. Inspect dist/worker.log");
  if (!process.env.QA_CHROME_PATH && platform() === "linux" && !existsSync("/opt/google/chrome/chrome")) {
    const binary = ["/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find((p) =>
      existsSync(p),
    );
    if (binary) process.env.QA_CHROME_PATH = binary;
  }
  await probe().catch((error) => {
    writeFileSync("dist/browser.log", String(error));
    throw Error("Chrome launch or adapter probe failed. Inspect dist/browser.log");
  });
  const gpu = hardware.adapter;
  if (
    job.suite === "gpu" &&
    !hardwareGpu(gpu)
  )
    throw Error("No confirmed hardware WebGPU adapter in this browser");
  for (let i = 0; i < job.repeat; i++) {
    const result = await runSuite((job.seed + i) >>> 0);
    receipt.runs.push(result);
    if (result.status !== "passed") break;
  }
  receipt.status = receipt.runs.every((r) => r.status === "passed") ? "passed" : "failed";
} catch (error) {
  receipt.reason = error.message;
} finally {
  closeSync(log);
  receipt.finished = new Date().toISOString();
  writeFileSync("dist/receipt.json", JSON.stringify(receipt, null, 2) + "\n");
  console.log(JSON.stringify(receipt));
  if (receipt.status !== "passed") process.exitCode = 1;
}
