import { test, expect } from "../fixture.mjs";

test("@voice @mobile 15 rapid taps play only the final story on CPU", async ({ page }) => {
  await page.route("**/examples/speech/**", route => route.abort());
  await page.addInitScript(() => {
    localStorage.setItem("tooldrawer:voice-model", "small");
    // Observe real sentence results so a stale WAV under the right label fails too.
    window.sentences = [];
    window.starts = 0;
    window.Worker = class extends Worker {
      constructor(url, options) {
        super(url, options);
        if (options?.name !== "ToolDrawer inference") return;
        window.starts++;
        this.addEventListener("message", ({ data }) => {
          if (data.result?.audio) sentences.push({ ...this.input, pcm: data.result.audio });
        });
      }
      postMessage(message, ...args) {
        if (message.kind === "voice") this.input = message.input;
        super.postMessage(message, ...args);
      }
    };
  });
  await page.goto("/voice?text=This%20opening%20line%20must%20never%20play.");
  await expect(page.locator("#v-model")).toHaveValue("small");

  await page.locator("#v-examples").click();
  // One opening Play and seven sample/Play pairs. Story is unique to the last pair.
  const play = page.locator("#v-playBtn");
  await play.tap();
  for (const id of ["draft", "pitch", "draft", "pitch", "draft", "pitch", "story"]) {
    await expect(play).toHaveAccessibleName("Generating audio");
    await page.locator(`[data-sample="${id}"]`).tap();
    await play.tap();
  }
  expect(await page.evaluate(() => [sentences.length, window.starts])).toEqual([0, 1]);
  await page.waitForFunction(() => {
    const error = document.querySelector("#v-err");
    if (!error.hidden) throw Error(error.innerText);
    return player.currentSrc.startsWith("blob:") && !player.paused && player.currentTime > 0.08;
  }, null, { timeout: 120_000 });
  await expect(page.locator("#statusText")).toContainText("Ready on this device");
  await expect(page.locator("#v-voiceMeta")).toContainText("George");
  const story = await page.locator("#v-reader").innerText();
  expect(story).toContain("lighthouse keeper");
  const result = await page.evaluate(async () => {
    const wav = await (await fetch(player.currentSrc)).arrayBuffer();
    const pcm = new Uint8Array(wav, 44);
    const expected = new Uint8Array(await new Blob(sentences.map(s => s.pcm)).arrayBuffer());
    return {
      text: sentences.map(s => s.text).join(" "),
      voices: [...new Set(sentences.map(s => s.voice))],
      matches: pcm.length === expected.length && pcm.every((byte, i) => byte === expected[i]),
    };
  });
  expect(result).toEqual({ text: story, voices: ["bm_george"], matches: true });
  await page.waitForFunction(() => player.ended, null, { timeout: 30_000 });
  // Ignore the one-frame data URI used to unlock mobile audio.
  expect(await page.evaluate(() => mediaLog.filter(e => e.source === "blob" && e.event === "playing"))).toHaveLength(1);
  await expect(page.locator("#v-err")).toBeHidden();
});
