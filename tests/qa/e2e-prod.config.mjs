// Run the data and text, audio, image and document tool end-to-end specs against the public site.
// Every report and MCP call is tagged X-ToolDrawer-Probe: audit, so PostHog
// stores it with release=local and audit_release=<deployed commit>, and with
// X-ToolDrawer-QA-Run: $QA_RUN (set by the base config), so every event carries
// qa_run. `node scripts/loop/qa-run.mjs --query <id>` selects one run's events.
//
//   E2E_PROD=1 npx playwright test --config=tests/qa/e2e-prod.config.mjs --grep "<tool>"
//
// Keep runs small. This never deploys and starts no local Worker.
import { defineConfig } from "@playwright/test";
import base from "./playwright.config.mjs";

if (process.env.E2E_PROD !== "1") throw Error("Set E2E_PROD=1 to run against https://tooldrawer.app");

const { webServer, ...rest } = base;
export default defineConfig({
  ...rest,
  testMatch: ["e2e-data.spec.mjs", "e2e-audio.spec.mjs", "e2e-images.spec.mjs", "e2e-docs.spec.mjs"],
  outputDir: base.outputDir.replace(/\/results$/, "-prod/results"),
  reporter: [["list"]],
  use: { ...base.use, baseURL: "https://tooldrawer.app" },
});
