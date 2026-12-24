import { test, expect } from "../fixture.mjs";

test("@voice tape keys respond to touch and keyboard without changing speech volume", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "connection", { value: { saveData: true } });
    window.effects = [];
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      const data = this.buffer.getChannelData(0);
      const crossings = offset => {
        const from = Math.round(offset * this.buffer.sampleRate);
        let count = 0;
        for (let i = from; i < from + .04 * this.buffer.sampleRate; i++)
          if (data[i] < 0 && data[i + 1] >= 0) count++;
        return count;
      };
      window.effects.push({ rise: crossings(.19) - crossings(.005), length: Math.round(this.buffer.duration * 1000) });
      return start.apply(this, args);
    };
  });
  await page.goto("/voice");
  const sounds = () => page.evaluate(() => window.effects.splice(0));
  const sound = page.locator("#sound");
  const play = page.locator("#v-playBtn");
  const cap = play.locator(".cap");
  const checkFace = async () => {
    await expect(play).toHaveAttribute("data-key", "play");
    await expect(cap).toHaveCSS("background-color", "rgb(247, 247, 248)");
    await expect(cap).toHaveCSS("background-image", "none");
  };
  await checkFace();
  const travel = () => cap.evaluate(el => new DOMMatrix(getComputedStyle(el).transform).m42);
  await page.locator("#v-examples").click();
  await page.locator('[data-sample="pitch"]').tap();
  await expect(sound).toHaveAttribute("aria-pressed", "true");
  await sounds();
  await sound.tap();
  expect((await sounds())[0].rise).toBeLessThan(-10);
  await expect(sound).toHaveAttribute("aria-pressed", "false");
  expect(await sounds()).toEqual([]);
  await sound.tap();
  expect((await sounds())[0].rise).toBeGreaterThan(10);

  const client = await page.context().newCDPSession(page);
  const box = await play.boundingBox();
  await client.send("Input.dispatchTouchEvent", {
    type: "touchStart", touchPoints: [{ x: box.x + 20, y: box.y + 20 }],
  });
  await page.waitForTimeout(600);
  expect(await travel()).toBe(6);
  expect(await page.evaluate(() => getSelection().toString())).toBe("");
  // A finger on a key may be the start of a scroll: the key goes down, but sounds only when the
  // finger lifts as a tap, press and release together.
  expect(await sounds()).toEqual([]);
  await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect.poll(travel).toBe(0);
  await expect.poll(() => page.evaluate(() => effects.length)).toBe(2);
  expect((await sounds()).map(s => s.length)).toEqual([200, 100]);
  await expect(play).toHaveAccessibleName("Pause");
  await checkFace();
  expect(await page.evaluate(() => player.volume)).toBe(1);
  await play.tap();
  await expect.poll(() => page.evaluate(() => effects.length)).toBe(2);
  expect((await sounds()).map(s => s.length)).toEqual([200, 100]);
  // A touch the browser takes for a scroll makes no sound and does nothing.
  const name = await play.getAttribute("aria-label");
  await client.send("Input.dispatchTouchEvent", {
    type: "touchStart", touchPoints: [{ x: box.x + 20, y: box.y + 20 }],
  });
  await client.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
  await expect.poll(travel).toBe(0);
  await page.waitForTimeout(200);
  expect(await sounds()).toEqual([]);
  expect(await play.getAttribute("aria-label")).toBe(name);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await play.focus();
  await page.keyboard.down("Space");
  await expect(play).toHaveAttribute("data-down", "");
  expect(await travel()).toBe(0);
  await page.keyboard.up("Space");
  await expect(play).not.toHaveAttribute("data-down", "");
  await sounds();
  await sound.tap();
  expect((await sounds())[0].rise).toBeLessThan(-10);
  await play.tap();
  await page.waitForTimeout(200);
  expect(await sounds()).toEqual([]);
});
