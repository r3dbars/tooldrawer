// The website's loading, picker and Background Remover specs in Playwright's WebKit and Firefox
// builds, which stand in for the engines behind Safari and Firefox. Neither is the shipped browser.
//
//   npx playwright install webkit firefox
//   QA_PORT=9017 npx playwright test --config=tests/qa/browsers.config.mjs --project=webkit
import { defineConfig } from "@playwright/test";
import base from "./playwright.config.mjs";

const { channel, launchOptions, ...use } = base.use;
export default defineConfig({
  ...base,
  testMatch: ["model-download.spec.mjs", "early-load.spec.mjs", "cutout-gpu.spec.mjs", "upscale-gpu.spec.mjs", "voice-lookahead.spec.mjs"],
  // Chat panels run in frames this config does not stand in for.
  grepInvert: /@mcp/,
  // A desktop window. A touch screen on a Mac reads as an iPad, which keeps to the CPU.
  use: { ...use, hasTouch: false, viewport: { width: 1280, height: 900 } },
  projects: [
    // Playwright cannot redirect a request in WebKit, which every @lab test needs, or restart a GPU
    // outside Chromium. Its private WebKit windows also forget saved models on every load. Check
    // those by hand, with launchPersistentContext for a saved model.
    { name: "webkit", use: { browserName: "webkit", launchOptions: { executablePath: process.env.QA_WEBKIT_PATH || undefined } },
      grepInvert: /@mcp|@lab|a GPU restart|a saved voice is ready on the next visit/ },
    // This Firefox build finds a GPU only in a visible window (--headed). Without one the GPU cutout tests skip.
    // Playwright also holds a redirected download open there after the page has cancelled it. Firefox
    // itself closes it at once. The other tests left out need Chromium's debugging channel.
    { name: "firefox", grepInvert: /@mcp|a GPU restart|full storage|leaving the tool stops|Cancel in |part way stops/, use: {
      browserName: "firefox", launchOptions: { executablePath: process.env.QA_FIREFOX_PATH || undefined, firefoxUserPrefs: {
      "dom.webgpu.enabled": true, "media.volume_scale": "0.0", "media.navigator.streams.fake": true } } } },
  ],
});
