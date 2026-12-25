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
  "Transcribe and save an MP3 file as text": "transcribe",
  "Remove the background and save a JPEG file as a transparent PNG": "cutout",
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
  for (const [query, message] of [
    ["translate this pdf into french", "ToolDrawer can't translate documents, text or subtitles."],
    ["Transcribe and save an MP3 file as PDF", "ToolDrawer can't save that result in the requested format."],
    ["Upscale this logo and export as JPEG", "ToolDrawer can't save that result in the requested format."],
    ["Add some gentle music to the clip", "ToolDrawer can't add music, noise, pauses or filler words to a recording."],
  ]) {
    await search.fill(query);
    await expect(page.locator("#drawerList h3")).toHaveText(message);
    await expect(page.locator("button.dr-item:visible")).toHaveCount(liveTools.length);
    await search.press("Enter");
    await expect(search).toBeFocused();
    await expect(page).toHaveURL(/\/voice$/);
  }
  await search.fill("transcribe");
  await search.press("Enter");
  await expect(page).toHaveURL(/\/transcribe$/);
  await expect(page.locator("main:visible")).toHaveAttribute("data-panel", "transcribe");
});

// Delay one real module by its public export. Let the other finish evaluating
// before typing so the result does not depend on request timing or chunk hashes.
async function openDuringLoad(page, delayed) {
  await page.goto("/voice");
  await expect(page.locator("#v-playBtn")).toBeVisible();
  const gate = Promise.withResolvers();
  const held = Promise.withResolvers();
  const loaded = Promise.withResolvers();
  await page.route("**/chunk-*.js", async route => {
    const response = await route.fetch();
    const body = await response.text();
    const kind = body.includes("rankTools") ? "search" : body.includes("catalogReady") ? "catalog" : null;
    if (kind === delayed) {
      held.resolve();
      await gate.promise;
    }
    await route.fulfill({ response });
    if (kind && kind !== delayed) loaded.resolve(route.request().url());
  });
  await page.locator("#toolSwitch").click();
  await held.promise;
  await page.evaluate(async url => { await import(url); }, await loaded.promise);
  return { search: page.locator("#drawerSearch"), release: gate.resolve };
}

for (const delayed of ["search", "catalog"]) {
  test(`@site pressing Enter while ${delayed} loads uses the final match`, async ({ page }) => {
    const { search, release } = await openDuringLoad(page, delayed);
    await search.fill("upscale");
    await search.press("Enter");
    await search.fill("transcirbe");
    if (delayed === "search") {
      await expect(page.locator("button.dr-item:visible")).toHaveCount(liveTools.length);
    }
    await expect(page.locator("#drawerList h3")).toHaveCount(0);
    await expect(page.locator("button.dr-item.kb")).toHaveCount(0);
    await search.press("Enter");
    release();
    await expect(page).toHaveURL(/\/transcribe$/);
    await expect(page.locator("main:visible")).toHaveAttribute("data-panel", "transcribe");
  });
}

test("@site editing after Enter cancels navigation even when the query is restored", async ({ page }) => {
  const { search, release } = await openDuringLoad(page, "search");
  await search.fill("transcirbe");
  await search.press("Enter");
  await search.fill("upscale");
  await search.fill("transcirbe");
  release();
  await expect(page.locator("button.dr-item.kb")).toHaveAttribute("data-tool", "transcribe");
  await expect(search).toBeFocused();
  await expect(page).toHaveURL(/\/voice$/);
  await search.press("Enter");
  await expect(page).toHaveURL(/\/transcribe$/);
  await expect(page.locator("main:visible")).toHaveAttribute("data-panel", "transcribe");
});
