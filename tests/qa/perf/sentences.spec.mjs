import { test, expect, download, wav } from "../fixture.mjs";

test("@voice WAV export regenerates only the edited sentence", async ({ page }) => {
  await page.addInitScript(() => {
    if (location.protocol === "http:") localStorage.setItem("tooldrawer:voice-model", "small");
    window.voiceRequests = [];
    window.pcm = [];
    window.Worker = class extends Worker {
      constructor(...args) {
        super(...args);
        this.addEventListener("message", ({ data }) => {
          if (data.result?.audio) window.pcm.push(data.result.audio);
        });
      }
    };
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, ...args) {
      post.call(this, message, ...args);
      if (message?.kind === "voice" && message.input?.text && !message.input.prepare)
        window.voiceRequests.push(message.input.text);
    };
  });
  await page.goto("/voice");
  await expect(page.locator("#v-model")).toHaveValue("small");

  const first = "The ferry leaves at noon.";
  const original = "Meet me at the pier.";
  const edited = "Meet me by the lighthouse.";
  for (const second of [original, edited]) {
    await page.locator("#v-editBtn").click();
    await page.locator("#v-editor").fill(first + " " + second);
    await page.locator("#v-editor").press("Escape");
    const bytes = await download(page, page.locator("#v-wavBtn"), /\.wav$/);
    expect(wav(bytes)).toBeGreaterThan(0);
    const expected = await page.evaluate(async () => {
      const bytes = await new Blob([pcm[0], pcm.at(-1)]).arrayBuffer();
      return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))];
    });
    expect([...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes.subarray(44)))]).toEqual(expected);
    const requests = await page.evaluate(() => window.voiceRequests.splice(0));
    expect(requests).toEqual(second === original ? [first, original] : [edited]);
  }
});
