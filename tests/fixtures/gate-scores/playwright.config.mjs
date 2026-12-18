// A tiny Playwright run for tests/gate-scores.test.mjs: no browser, no Worker. It uses the same
// score reporter as tests/qa/playwright.config.mjs, so the test proves a QA run writes records.
import { defineConfig } from "@playwright/test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
export default defineConfig({
  testDir: ".", testMatch: "*.spec.mjs", workers: 1, retries: 1,
  outputDir: process.env.GATE_SCORES_OUT || root + "results",
  reporter: [["../../qa/score-reporter.mjs", { root }]],
});
