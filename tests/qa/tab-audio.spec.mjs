import { test, expect, download } from "./fixture.mjs";

const route = "/transcribe#youtube=abcDE123_-4";

// Only the synthetic tab in this fresh Chrome context can match the picker.
test.use({ launchOptions: {
  ignoreDefaultArgs: ["--mute-audio"],
  args: ["--auto-select-tab-capture-source-by-title=ToolDrawer recording test 8613",
    "--autoplay-policy=no-user-gesture-required"],
} });

test("@youtube @transcribe capture speech from another tab and export it locally", async ({ page }) => {
  const source = await page.context().newPage();
  await source.goto("/health");
  await source.setContent('<title>ToolDrawer recording test 8613</title><audio src="/examples/story.mp4" preload="auto"></audio>');
  await source.waitForFunction(() => document.querySelector("audio").readyState >= 3);
  await page.bringToFront();
  const requests = [];
  page.on("request", r => { if (/youtube|youtu\.be/.test(new URL(r.url()).hostname) || new URL(r.url()).pathname.startsWith("/api/youtube/")) requests.push(r.url()); });
  await page.goto(route);
  await expect(page.locator(".tab-guide a")).toHaveAttribute("href", "https://www.youtube.com/watch?v=abcDE123_-4");
  if (!await page.locator("#yt-share").isVisible()) await page.locator(".tab-guide summary").click();
  await page.locator("#yt-share").click();
  await expect(page.locator("#yt-finish")).toBeVisible();
  await expect(page.locator(".tab-live [role=timer]")).toHaveText(/0:0[1-9]/);
  await source.evaluate(() => document.querySelector("audio").play());
  await source.waitForFunction(() => document.querySelector("audio").ended);
  await page.locator("#yt-finish").click();
  const output = page.locator("#tx-output");
  await expect(output.or(page.locator("#tx-err")).filter({ visible: true })).toBeVisible({ timeout: 120_000 });
  await expect(page.locator("#tx-err")).toBeHidden();
  const transcript = await output.innerText();
  expect(transcript).toMatch(/red kite flew across the sky\b.*hear the ocean\b/is);
  const txt = await download(page, page.locator("#tx-txtBtn"), /^tab-audio-transcript\.txt$/);
  expect(txt.toString("utf8")).toBe(transcript + "\n");
  expect(requests).toEqual([]);
});

test("@youtube closing a silent shared tab stops capture without inventing speech", async ({ page }) => {
  const source = await page.context().newPage();
  await source.goto("/health");
  await source.setContent("<title>ToolDrawer recording test 8613</title>");
  await page.bringToFront();
  await page.goto(route);
  if (!await page.locator("#yt-share").isVisible()) await page.locator(".tab-guide summary").click();
  await page.locator("#yt-share").click();
  await expect(page.locator(".tab-live [role=timer]")).toHaveText(/0:0[1-9]/);
  await source.close();
  await expect(page.locator("#tx-err")).toContainText("No sound captured");
  await expect(page.locator("#tx-result")).toBeHidden();
  await expect(page.locator("#yt-share")).toBeEnabled();
});
