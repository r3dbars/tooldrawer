import { defineConfig } from "@playwright/test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const port = Number(process.env.QA_PORT || 8937);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error("Invalid QA_PORT");
const host = "127.0.0.1:" + port;
const baseURL = "http://" + host;
const out = root + "dist/qa" + (process.env.QA_PORT ? "-" + port : "");

export default defineConfig({
  testDir: ".", workers: 1, retries: 0, forbidOnly: true,
  // The tool latency pass has its own config (perf/latency.config.mjs).
  testIgnore: ["**/perf/tool-latency.spec.mjs"],
  timeout: 180_000, expect: { timeout: 10_000 },
  outputDir: out + "/results",
  reporter: [["list"], ["json", { outputFile: out + "/results.json" }],
    ["html", { outputFolder: out + "/html", open: "never" }]],
  webServer: {
    command: "npm run dev -- --local --ip 127.0.0.1 --port " + port +
      " --inspector-port 0 --local-upstream " + host +
      " --persist-to dist/qa-worker-" + port + " --show-interactive-dev-session=false",
    cwd: root, url: baseURL + "/health", reuseExistingServer: false,
  },
  use: {
    baseURL, channel: "chrome", actionTimeout: 10_000, navigationTimeout: 30_000,
    viewport: { width: 390, height: 844 }, hasTouch: true,
    launchOptions: { executablePath: process.env.QA_CHROME_PATH || undefined, args: ["--mute-audio", "--use-fake-device-for-media-stream"] },
    screenshot: "only-on-failure", trace: "retain-on-failure",
  },
});
