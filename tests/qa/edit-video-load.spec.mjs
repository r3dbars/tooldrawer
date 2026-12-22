// The video editor and its media library are fetched on first use
// (scripts/edit-video-asset.mjs). No speech model is involved here.
import { test, expect } from "./fixture.mjs";
import { standInSpeech } from "./helpers/video-stand-in.mjs";

const EDITOR = /\/edit-video-local-[0-9a-f]{12}\.js$/;

test("@edit-video website: the editor downloads once, after a video is chosen", async ({ page }) => {
  const asked = [];
  page.on("request", req => { if (EDITOR.test(req.url())) asked.push(req.url()); });
  await standInSpeech(page);
  await page.goto("/edit-video");
  const panel = page.locator('[data-panel="edit-video"]');
  const sample = panel.getByText("Try a sample", { exact: true });
  await expect(sample).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(asked).toEqual([]);

  await sample.click();
  const words = panel.locator(".ev-text");
  await expect(words).toContainText("Quick update", { timeout: 60_000 });
  // The styles travel with the editor.
  await expect(words).toHaveCSS("overflow-y", "auto");
  await panel.getByRole("button", { name: "Start over", exact: true }).click();
  await panel.getByText("Try a sample", { exact: true }).click();
  await expect(words).toContainText("Quick update", { timeout: 60_000 });
  expect(asked).toHaveLength(1);
});

test("@edit-video website: Retry works after the editor failed to download", async ({ page }) => {
  await standInSpeech(page);
  await page.goto("/edit-video");
  const panel = page.locator('[data-panel="edit-video"]');
  await page.route(EDITOR, route => route.abort());
  await panel.getByText("Try a sample", { exact: true }).click();
  await expect(panel.locator(".readout .note")).toHaveText("Could not load this tool. Check your connection, then choose Retry.");
  await page.unroute(EDITOR);
  await panel.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(panel.locator(".ev-text")).toContainText("Quick update", { timeout: 60_000 });
});
