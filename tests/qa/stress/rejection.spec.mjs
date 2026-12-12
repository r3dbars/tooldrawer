import { test, expect } from "../fixture.mjs";

test("@voice @error late play rejection leaves replay of the same cached take playing", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("tooldrawer:voice-model", "small");
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      // Leave the silent unlock clip and subsequent playback to the browser.
      if (this !== window.player || !this.src.startsWith("blob:")) return play.call(this);
      HTMLMediaElement.prototype.play = play;
      return new Promise((_, reject) => {
        window.rejectFirstPlay = () => reject(new DOMException("Blocked", "NotAllowedError"));
      });
    };
  });
  await page.goto("/voice");
  const button = page.locator("#v-playBtn");
  await button.click();
  await page.waitForFunction(() => window.rejectFirstPlay !== undefined, null, { timeout: 120_000 });
  const take = await page.evaluate(() => player.src);
  expect(await page.evaluate(() => player.paused)).toBe(true);

  await button.click();
  await page.waitForFunction(() => !player.paused && player.currentTime > 0.08);
  await expect(button).toHaveAccessibleName("Pause");
  expect(await page.evaluate(() => player.src)).toBe(take);

  const time = await page.evaluate(() => {
    window.rejectFirstPlay();
    return player.currentTime;
  });
  await page.waitForFunction(t => !player.paused && player.currentTime > t + 0.1, time);
  expect(await page.evaluate(() => player.src)).toBe(take);
  await expect(button).toHaveAccessibleName("Pause");
  await expect(page.locator("#v-deckLeft")).toBeHidden();
  await expect(page.locator("#v-err")).toBeHidden();
});
