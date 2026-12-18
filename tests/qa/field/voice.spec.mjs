import { createHash } from "node:crypto";
import { test, expect, download, wav } from "../fixture.mjs";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

test("@voice CPU exports the playing text after A → B → A edits", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("tooldrawer:voice-model", "small"));
  await page.goto("/voice");
  await expect(page.locator("#v-model")).toHaveValue("small");

  async function playAndExport(text, replacing = false) {
    if (replacing) {
      expect(await page.evaluate(() => !player.paused && !player.ended)).toBe(true);
    }
    await page.locator("#v-editBtn").click();
    expect(await page.evaluate(() => player.paused)).toBe(true);
    const editor = page.locator("#v-editor");
    await editor.fill(text);
    await editor.press("Control+Enter");
    await expect(page.locator("#v-reader")).toHaveText(text);
    await page.waitForFunction(() => {
      const error = document.querySelector("#v-err");
      if (!error.hidden) throw Error(error.innerText);
      return !player.paused && player.currentSrc.startsWith("blob:") && player.currentTime > 0.05;
    }, null, { timeout: 120_000 });

    // Capture the actual playing blob before export can change the active take.
    const playing = await page.evaluate(async () => {
      const { currentSrc, duration } = player;
      const bytes = await (await fetch(currentSrc)).arrayBuffer();
      const hash = await crypto.subtle.digest("SHA-256", bytes);
      return { duration, hash: Array.from(new Uint8Array(hash)) };
    });
    const bytes = await download(page, page.locator("#v-wavBtn"), /\.wav$/);
    const duration = wav(bytes);
    expect(duration).toBeCloseTo(playing.duration, 2);
    const hash = sha256(bytes);
    expect(hash).toBe(Buffer.from(playing.hash).toString("hex"));
    return { hash, pcm: sha256(bytes.subarray(44)), duration };
  }

  const a = "The blue train is here.";
  const first = await playAndExport(a);
  const second = await playAndExport("Seven little birds flew over the garden and landed beside the fountain.", true);
  expect(second.duration).toBeGreaterThan(first.duration);
  expect(second.hash).not.toBe(first.hash);
  expect(second.pcm).not.toBe(first.pcm);
  expect(await playAndExport(a, true)).toEqual(first);
});
