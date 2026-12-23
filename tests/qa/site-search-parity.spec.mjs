import { test, expect } from "./fixture.mjs";
import { liveTools } from "./live-tools.mjs";

// The first match for common phrases in the tool switcher. null means the
// phrase is ambiguous, so any match will do.
const phrases = {
  "read this aloud": "voice",
  "text to speech": "voice",
  "remove background": "cutout",
  "clean up audio": "clean-audio",
  "make my photo bigger": "upscale",
  "voiceover": "voice",
  "captions": null,
  "remove noise": "clean-audio",
  "upscale": "upscale",
  "transcirbe": "transcribe",
};

test("@site search puts the right tool first in the switcher", async ({ page }) => {
  await page.goto("/voice");
  await page.locator("#toolSwitch").click();
  const search = page.locator("#drawerSearch");
  const top = page.locator("button.dr-item:visible").first();
  for (const [phrase, want] of Object.entries(phrases)) {
    await search.fill(phrase);
    if (want) await expect(top, phrase).toHaveAttribute("data-tool", want);
    else await expect(top, phrase).toBeVisible();
  }
  // A job no tool does gets a plain answer above the full list, and Enter opens nothing.
  await search.fill("translate this pdf into french");
  await expect(page.locator("#drawerList h3")).toHaveText("ToolDrawer can't translate documents, text or subtitles.");
  await expect(page.locator("button.dr-item:visible")).toHaveCount(liveTools.length);
  await search.press("Enter");
  await expect(search).toBeFocused();
  await expect(page).toHaveURL(/\/voice$/);
  await search.fill("transcribe");
  await search.press("Enter");
  await expect(page).toHaveURL(/\/transcribe$/);
  await expect(page.locator("main:visible")).toHaveAttribute("data-panel", "transcribe");
});

test("@site pressing Enter while search loads uses the final match", async ({ page }) => {
  await page.goto("/voice");
  await expect(page.locator("#v-playBtn")).toBeVisible();
  let release;
  const ready = new Promise(resolve => { release = resolve; });
  await page.route("**/chunk-*.js", async route => {
    await ready;
    await route.continue();
  });
  await page.locator("#toolSwitch").click();
  const search = page.locator("#drawerSearch");
  await search.fill("transcirbe");
  await expect(page.locator("button.dr-item:visible")).toHaveCount(liveTools.length);
  await search.press("Enter");
  release();
  await expect(page).toHaveURL(/\/transcribe$/);
});
