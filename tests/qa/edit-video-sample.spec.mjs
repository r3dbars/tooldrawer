import { readFile } from "node:fs/promises";
import { test, expect, download } from "./fixture.mjs";
import { capture } from "./capture-metrics.mjs";
import { validEvent } from "../../src/worker/event-schema.js";
import { cleanUp, savedLength, videoStats, checkEdited, EDIT_VIDEO_READY, SAVED_NAME } from "./helpers/video.mjs";

test("@edit-video replacing the sample reads the new voice and starting over restores sample timings", { tag: "@required" }, async ({ page }) => {
  test.setTimeout(EDIT_VIDEO_READY);
  const workers = [];
  page.context().on("request", req => {
    if (/\/edit-video-runtime\/worker\.js/.test(req.url())) workers.push(req.url());
  });
  await page.goto("/edit-video");
  const panel = page.locator('main[data-panel="edit-video"]');
  const button = name => panel.getByRole("button", { name, exact: true });
  const words = panel.locator(".ev-text"), note = panel.locator(".ev-note");
  await button("Try a sample").click();
  await expect(note).toHaveText("Found 2 fillers and 1 long pause.");
  expect(workers).toEqual([]);
  await panel.locator("input[type=file]").setInputFiles({
    name: "Sample video.mp4", mimeType: "video/mp4", buffer: await readFile("public/examples/story.mp4"),
  });
  await expect(words).toContainText(/red kite flew across the sky/i, { timeout: EDIT_VIDEO_READY });
  await expect(words).not.toContainText(/Friday|Tuesday/i);
  expect(workers).toHaveLength(1);
  await button("Start over").click();
  await button("Try a sample").click();
  await expect(words).toContainText(/Quick update before Friday/);
  await expect(note).toHaveText("Found 2 fillers and 1 long pause.");
  expect(workers).toHaveLength(1);
});

test("@edit-video timed sample saves all three cuts without analysis, then a same-name upload starts analysis", async ({ page }) => {
  // Control counts are detailed diagnostics. Opt in only in this fresh test profile.
  const requests = [], events = await capture(page);
  await page.goto("/privacy#usage");
  await page.locator("#usage-choice").check();
  await page.context().route(/\/edit-video-runtime\/|^https:\/\//, route => {
    const path = new URL(route.request().url()).pathname;
    requests.push(path);
    if (path !== "/edit-video-runtime/worker.js") return route.abort();
    return route.fulfill({
      contentType: "text/javascript",
      body: 'self.onmessage = () => self.postMessage({ result: { pieces: [{ text: "Replacement", start: 0, end: 1 }] } });',
    });
  });
  await page.goto("/edit-video");
  const panel = page.locator('main[data-panel="edit-video"]');
  const button = name => panel.getByRole("button", { name, exact: true });
  await button("Try a sample").click();
  const disclosure = panel.getByText("This sample is already timed.", { exact: false });
  await expect(disclosure).toBeVisible({ timeout: 30_000 });
  await expect(panel.locator(".ev-note")).toHaveText("Found 2 fillers and 1 long pause.");
  const original = await cleanUp(panel);
  await expect(panel.locator(".ev-text .cut")).toHaveCount(3);
  await button("Play").click();
  await expect(button("Pause")).toBeVisible();
  await expect(button("Play")).toBeVisible({ timeout: 20_000 });
  const bytes = await download(page, button("Save video"), SAVED_NAME);
  const stats = await videoStats(page, bytes);
  checkEdited(stats, { original, shown: await savedLength(panel) });
  // Both ums (0.46 + 0.40) plus 1.88 seconds of silence, allowing codec padding.
  expect(Math.abs(original - stats.duration - 2.74)).toBeLessThan(0.12);
  expect(stats.quiet).toBeLessThan(0.65);
  await expect.poll(() => events.filter(e => e.event === "run_finished" && e.tool === "edit-video").map(e => e.action))
    .toEqual(["step_complete", "step_complete"]);
  await expect.poll(() => events.filter(e => e.event === "export").map(e => e.action)).toEqual(["requested", "browser_started"]);
  const edits = events.filter(e => e.event === "control" && e.action.startsWith("edit_video."));
  expect(edits.map(e => [e.action, e.count])).toEqual([
    ["edit_video.remove_fillers", 2], ["edit_video.shorten_pauses", 1],
    ["edit_video.undo", undefined], ["edit_video.redo", undefined],
  ]);
  expect(events.every(e => validEvent(e))).toBe(true);
  expect(events.some(e => e.event === "model_load")).toBe(false);
  expect(requests).toEqual([]);

  await button("Start over").click();
  const type = stats.mp4 ? "mp4" : "webm";
  await panel.locator('input[type="file"]').setInputFiles({
    name: "Sample video." + type, mimeType: "video/" + type, buffer: bytes,
  });
  await expect(panel.locator(".ev-text")).toHaveText("Replacement");
  await expect(disclosure).toHaveCount(0);
  expect(requests).toEqual(["/edit-video-runtime/worker.js"]);
});
