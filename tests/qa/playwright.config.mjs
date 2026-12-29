import { defineConfig } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { newQaRun, validQaRun } from "../../src/telemetry/qa-run.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
// Absolute, so configs that spread this one from another folder (perf/latency.config.mjs) find it.
const REPORTER = fileURLToPath(new URL("./score-reporter.mjs", import.meta.url));
const port = Number(process.env.QA_PORT || 8937);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error("Invalid QA_PORT");
const host = "127.0.0.1:" + port;
const baseURL = "http://" + host;
// A proof uses its own temporary directory, even if a prior QA run used this port.
// Accept only a mkdtemp basename because the Worker path goes into a shell command.
const proofDir = process.env.TD_QA_PROOF_DIR;
if (proofDir && !/^qa-proof-[a-zA-Z0-9]{6}$/.test(proofDir)) throw Error("Invalid proof directory");
const out = root + "dist/" + (proofDir || "qa" + (process.env.QA_PORT ? "-" + port : ""));
const worker = proofDir ? proofDir + "/worker" : "qa-worker-" + port;
// One QA run id per invocation (or the runner's QA_RUN). Workers inherit it, audit
// requests carry it, and the JSON report keeps it in config.metadata.qa_run so the
// results and the run's events can be joined. See docs/browser-qa.md.
process.env.QA_RUN ||= newQaRun();
if (!validQaRun(process.env.QA_RUN)) throw Error("Invalid QA_RUN");

export default defineConfig({
  testDir: ".", workers: 1, retries: 0, forbidOnly: true,
  // These have their own configs (perf/latency.config.mjs, e2e-delivery.config.mjs).
  testIgnore: ["**/perf/tool-latency.spec.mjs", "**/e2e-delivery.spec.mjs"],
  metadata: { qa_run: process.env.QA_RUN },
  timeout: 180_000, expect: { timeout: 10_000 },
  outputDir: out + "/results",
  // score-reporter.mjs writes qa.<flow> score records for every run (docs/agent-loop.md).
  reporter: [["list"], ["json", { outputFile: out + "/results.json" }],
    ["html", { outputFolder: out + "/html", open: "never" }], [REPORTER]],
  webServer: {
    command: "npm run dev -- --local --ip 127.0.0.1 --port " + port +
      " --inspector-port 0 --local-upstream " + host +
      " --persist-to dist/" + worker + " --show-interactive-dev-session=false",
    cwd: root, url: baseURL + "/health", reuseExistingServer: false,
  },
  use: {
    baseURL, channel: "chrome", actionTimeout: 10_000, navigationTimeout: 30_000,
    viewport: { width: 390, height: 844 }, hasTouch: true,
    // page.route() does not see what a page asks through a service worker. The worker has
    // its own test in offline-restart.spec.mjs.
    serviceWorkers: "block",
    launchOptions: { executablePath: process.env.QA_CHROME_PATH || undefined, args: ["--mute-audio", "--use-fake-device-for-media-stream"] },
    screenshot: "only-on-failure", trace: "retain-on-failure",
  },
});
