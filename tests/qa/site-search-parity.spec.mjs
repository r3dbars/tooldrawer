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
async function openDuringLoad(page, delayed, whileLoading) {
  await page.goto("/voice");
  await expect(page.locator("#v-playBtn")).toBeVisible();
  const gate = Promise.withResolvers();
  const held = Promise.withResolvers();
  const loaded = Promise.withResolvers();
  const chunks = "**/chunk-*.js";
  const pending = [];
  let released = false;
  async function serveChunk(route) {
    const response = await route.fetch();
    const body = await response.text();
    const kind = body.includes("rankTools") ? "search" : body.includes("catalogReady") ? "catalog" : null;
    if (kind === delayed) {
      held.resolve();
      await gate.promise;
    }
    await route.fulfill({ response });
    if (kind && kind !== delayed) loaded.resolve(route.request().url());
  }
  function intercept(route) {
    if (released) return route.fallback();
    const task = serveChunk(route);
    pending.push(task);
    // A failed fetch must also unblock setup so it can release the other chunk.
    task.catch(error => {
      held.reject(error);
      loaded.reject(error);
    });
    return task;
  }
  const search = page.locator("#drawerSearch");
  await page.route(chunks, intercept);
  try {
    const [, url] = await Promise.all([held.promise, loaded.promise, page.locator("#toolSwitch").click()]);
    await page.evaluate(async url => { await import(url); }, url);
    await whileLoading(search);
    return search;
  } finally {
    // Let navigation requests through. Unrouting a held request would resume
    // it before its handler can fulfill it, so drain the captured chunks first.
    released = true;
    gate.resolve();
    const results = await Promise.allSettled(pending);
    await page.unroute(chunks, intercept);
    const failure = results.find(result => result.status === "rejected");
    if (failure) throw failure.reason;
  }
}

for (const delayed of ["search", "catalog"]) {
  test(`@site pressing Enter while ${delayed} loads uses the final match`, async ({ page }) => {
    await openDuringLoad(page, delayed, async search => {
      await search.fill("upscale");
      await search.press("Enter");
      await search.fill("transcirbe");
      if (delayed === "search") {
        await expect(page.locator("button.dr-item:visible")).toHaveCount(liveTools.length);
      }
      await expect(page.locator("#drawerList h3")).toHaveCount(0);
      await expect(page.locator("button.dr-item.kb")).toHaveCount(0);
      await search.press("Enter");
    });
    await expect(page).toHaveURL(/\/transcribe$/);
    await expect(page.locator("main:visible")).toHaveAttribute("data-panel", "transcribe");
  });
}

test("@site editing after Enter cancels navigation even when the query is restored", async ({ page }) => {
  const search = await openDuringLoad(page, "search", async search => {
    await search.fill("transcirbe");
    await search.press("Enter");
    await search.fill("upscale");
    await search.fill("transcirbe");
  });
  await expect(page.locator("button.dr-item.kb")).toHaveAttribute("data-tool", "transcribe");
  await expect(search).toBeFocused();
  await expect(page).toHaveURL(/\/voice$/);
  await search.press("Enter");
  await expect(page).toHaveURL(/\/transcribe$/);
  await expect(page.locator("main:visible")).toHaveAttribute("data-panel", "transcribe");
});

test.describe("opening the drawer with a slow catalog", () => {
  test.use({ viewport: { width: 1280, height: 900 }, hasTouch: false });

  test("@site @keyboard Shift+Tab from search reaches the current tool once it arrives", async ({ page }) => {
    const search = await openDuringLoad(page, "catalog", async input => {
      await expect(input).toBeFocused();
      await input.press("Shift+Tab");
    });
    await expect(page.locator('#drawerList [data-tool="voice"]')).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(search).toBeFocused();
  });

  test("@site a stalled catalog keeps the status honest while typing", async ({ page }) => {
    const list = page.locator("#drawerList");
    const count = page.locator("#drawerCount");
    await openDuringLoad(page, "catalog", async input => {
      await expect(list).toHaveAttribute("aria-busy", "true");
      await expect(count).toHaveText("Loading tools");
      await expect(list.locator(".dr-wait").first()).toBeInViewport();
      await input.fill("transcribe");
      await expect(count).toHaveText("Loading tools");
      await expect(list.locator("button")).toHaveCount(0);
    });
    await expect(list).not.toHaveAttribute("aria-busy", "true");
    await expect(count).toHaveText("1 matching tool");
    await expect(list.locator(".kb")).toHaveAttribute("data-tool", "transcribe");
  });

  test("@site @keyboard the first arrow still selects the next tool after loading", async ({ page }) => {
    const search = await openDuringLoad(page, "catalog", async input => {
      await input.press("ArrowDown");
    });
    await expect(page.locator("button.dr-item.kb")).toHaveAttribute("data-tool", "transcribe");
    await expect(search).toBeFocused();
    await search.press("Enter");
    await expect(page).toHaveURL("/transcribe");
  });

  for (const key of ["Enter", "ArrowDown", "Shift+Tab"]) {
    test(`@site @keyboard leaving and returning to search cancels a delayed ${key}`, async ({ page }) => {
      const search = await openDuringLoad(page, "catalog", async input => {
        if (key === "Enter") await input.fill("transcribe");
        await input.press(key);
        await page.keyboard.press("Tab");
        await expect(input).not.toBeFocused();
        await page.keyboard.press("Shift+Tab");
        await expect(input).toBeFocused();
      });
      await expect(page.locator("button.dr-item.kb")).toHaveAttribute("data-tool", key === "Enter" ? "transcribe" : "voice");
      await expect(search).toBeFocused();
      await expect(page).toHaveURL("/voice");
    });
  }

  test("@site @keyboard closing a loading drawer cancels pending focus", async ({ page }) => {
    await openDuringLoad(page, "catalog", async input => {
      await input.press("Shift+Tab");
      await page.keyboard.press("Escape");
    });
    await expect(page.locator("#toolDrawer")).toBeHidden();
    await expect(page.locator("#toolSwitch")).toBeFocused();
    await expect(page).toHaveURL("/voice");
  });
});
