// Every error names its cause, and the first synthesis after a prepared Text to Speech load is
// timed on its own. Each case used to reach /api/events as err_code "unknown", or not at all:
//  - a media element's raw MediaError (a homepage example clip that will not load);
//  - a script error from our own origin with no thrown value;
//  - Text to Speech prepares its model before Play, so its first synthesis never sent first_infer.
// Reports are captured at the default basic level and answered locally. Nothing reaches a collector.
//
//   npm run qa -- tests/qa/error-causes.spec.mjs      (QA_MODEL_CACHE=1 serves pinned weights)
import { test, expect } from "@playwright/test";
import { serveModels, routeModels } from "../../scripts/bench/mcp-perf-serve.mjs";
import { validEvent } from "../../src/worker/observability.js";

function capture(page) {
  const events = [];
  return page.route(/\/api\/(panel-)?events$/, async route => {
    const req = route.request();
    if (req.method() === "POST") {
      const body = JSON.parse(req.postData() || "[]");
      events.push(...(body.events ?? body));
    }
    return route.fulfill({ status: 202, contentType: "application/json", body: "{}" });
  }).then(() => events);
}
const flush = page => page.evaluate(() => window.dispatchEvent(new Event("pagehide"))).catch(() => {});

test("@telemetry @site an example clip that will not load names its media cause and site", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const events = await capture(page);
  // Example clips live under /examples/ (the voiceover one under /examples/speech/v1/).
  await page.route(/\/examples\/.+\.mp3$/, route => route.fulfill({ status: 404, body: "" }));
  await page.goto("/?classic=1#drawer");
  await page.locator("#liveGroup").getByRole("button", { name: "Play voiceover sample" }).click();
  await expect.poll(() => events.some(e => e.event === "error" && e.action === "playback"), { timeout: 15_000 }).toBe(true);
  const error = events.find(e => e.event === "error" && e.action === "playback");
  expect(error.err_site).toBe("card_preview");
  expect(["unsupported_format", "fetch_failed", "decode_failed"]).toContain(error.err_code);
  expect(error.basic).toBe(true);
  expect(validEvent(structuredClone(error))).toBe(true);
});

test("@telemetry @voice a same-origin script error with no thrown value gets a fixed code", async ({ page }) => {
  const events = await capture(page);
  // A script file of our own origin throws nothing: the browser's ErrorEvent has error null and
  // a same-origin file, so it is ours, not a muted foreign error. (An inline script added at run
  // time has an empty file name in Chrome and counts as muted.)
  await page.route("**/qa-throws-nothing.js", route => route.fulfill({
    status: 200, contentType: "application/javascript", body: "setTimeout(() => { throw null; });",
  }));
  await page.goto("/voice");
  await expect(page.locator("#v-playBtn")).toBeVisible();
  await expect.poll(() => events.some(e => e.event === "page_viewed")).toBe(true);
  await page.evaluate(() => {
    const s = document.createElement("script");
    s.src = "/qa-throws-nothing.js";
    document.head.append(s);
  });
  await expect.poll(() => events.some(e => e.event === "error" && e.action === "script"), { timeout: 15_000 }).toBe(true);
  const script = events.filter(e => e.event === "error" && e.action === "script");
  expect(script.map(e => [e.err_name, e.err_code])).toEqual([["ErrorEvent", "script_no_value"]]);
  expect(events.filter(e => e.event === "error").some(e => e.err_code === "unknown")).toBe(false);
});

test("@telemetry @voice the first synthesis after a prepared load is that load's first_infer", async ({ page, context }) => {
  test.setTimeout(300_000);
  let models;
  if (process.env.QA_MODEL_CACHE === "1") {
    models = await serveModels();
    await routeModels(context, models.origin);
  }
  try {
    const events = await capture(page);
    await page.addInitScript(() => { try { localStorage.setItem("tooldrawer:voice-model", "small"); } catch {} });
    await page.goto("/voice");
    // The panel prepares its model on open, before any Play.
    await expect.poll(() => events.some(e => e.event === "model_load" && e.action === "ready" && e.model_id === "kokoro"),
      { timeout: 240_000 }).toBe(true);
    await page.waitForTimeout(500);
    expect(events.some(e => e.event === "run_started"), "the load was a prepare, not a run").toBe(false);
    // Typed text: the bundled examples play recorded takes, which compute nothing.
    await page.locator("#v-reader .sent").first().click();
    await page.locator("#v-editor").fill("The periwinkle lantern glows over a quiet orchard at dusk.");
    await page.locator("#v-editor").press("Escape");
    await page.locator("#v-playBtn").click();
    await expect.poll(() => events.some(e => e.event === "run_finished" && e.tool === "voice"), { timeout: 120_000 }).toBe(true);
    await flush(page);
    await page.waitForTimeout(500);
    const loads = events.filter(e => e.event === "model_load" && e.model_id === "kokoro");
    const ready = loads.find(e => e.action === "ready");
    const first = loads.filter(e => e.action === "first_infer");
    expect(first, "one first_infer for the prepared load").toHaveLength(1);
    expect(first[0].load).toBe(ready.load);
    expect(first[0].backend).toBe(ready.backend);
    expect(Number.isInteger(first[0].first_infer_ms) && first[0].first_infer_ms > 0).toBe(true);
    const end = events.find(e => e.event === "run_finished" && e.tool === "voice");
    expect(end.action).toBe("ready");
    expect(end.backend).toBe(ready.backend);
    for (const e of [...first, end]) expect(validEvent(structuredClone(e)), e.event).toBe(true);
    console.log("[error-causes] first_infer_ms " + first[0].first_infer_ms + " on " + first[0].backend +
      ", load_ms " + ready.load_ms + ", run compute_ms " + (end.compute_ms ?? "n/a"));
  } finally {
    models?.close();
  }
});
