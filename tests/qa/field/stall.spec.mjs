import { test, expect } from "../fixture.mjs";

test("@voice cancel a stalled Kokoro import and play only the replacement script", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("tooldrawer:voice-model", "small");
    // A terminated worker would abort the import. Use the in-page fallback
    // so the cancelled job really receives the late response.
    window.Worker = class extends Worker {
      constructor(url, options) {
        if (options?.name === "ToolDrawer inference") throw new DOMException("Blocked", "SecurityError");
        super(url, options);
      }
    };
  });

  const runtime = "**/kokoro-js@*/dist/kokoro.web.js";
  let stalled;
  await page.route(runtime, route => { stalled = route; }, { times: 1 });
  // Force real synthesis. The bundled story otherwise bypasses the stalled import.
  await page.route("**/examples/speech/**", route => route.abort());
  await page.goto("/voice");
  await page.locator("#v-examples").click();
  await page.locator('[data-sample="story"]').click();
  const play = page.locator("#v-playBtn");
  const cancel = page.locator("#v-cancel");
  await play.click();
  await expect.poll(() => Boolean(stalled)).toBe(true);
  await expect(play).toBeDisabled();
  await cancel.click();
  await expect(cancel).toBeHidden();
  await expect(play).toBeEnabled();

  const latest = "Blue sky.";
  await page.locator("#v-editBtn").click();
  await page.locator("#v-editor").fill(latest);
  await page.locator("#v-editor").press("Control+Enter");
  await expect(page.locator("#v-reader")).toHaveText(latest);
  await expect(cancel).toBeVisible();
  await expect(play).toBeDisabled();
  const starts = () => page.evaluate(() => mediaLog.filter(e => e.event === "playing" && e.source === "blob"));
  expect(await starts()).toEqual([]);

  const request = stalled.request();
  await stalled.continue();
  const response = await request.response();
  expect(response?.ok()).toBe(true);
  expect(await response.finished()).toBeNull();

  await page.waitForFunction(() => {
    const error = document.querySelector("#v-err");
    if (!error.hidden) throw Error(error.innerText);
    return player.currentSrc.startsWith("blob:") && player.ended;
  }, null, { timeout: 120_000 });
  const plays = await starts();
  expect(plays).toHaveLength(1);
  // The original four-sentence lighthouse story cannot fit in this clip.
  expect(plays[0].duration).toBeGreaterThan(0.2);
  expect(plays[0].duration).toBeLessThan(3);
  await expect(page.locator("#v-reader")).toHaveText(latest);
  await expect(page.locator("#v-err")).toBeHidden();
  await expect(play).toHaveAccessibleName("Play");
});
