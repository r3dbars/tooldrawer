import { createHash } from "node:crypto";
import { test, expect, download, wav } from "../fixture.mjs";

test("@voice switching samples during WAV generation discards the old export and saves only Pitch", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("tooldrawer:voice-model", "small");
    window.pitch = [];
    window.Worker = class extends Worker {
      constructor(url, options) {
        super(url, options);
        if (options?.name !== "ToolDrawer inference") return;
        this.addEventListener("message", event => {
          const audio = event.data.result?.audio;
          if (!audio) return;
          // Hold the final Story sentence until the replacement export is in flight.
          if (this.input.text.endsWith("boats to come home.")) {
            event.stopImmediatePropagation();
            const deliver = this.onmessage.bind(this, event);
            window.releaseStory = deliver;
          } else if (this.input.voice === "am_adam") {
            window.pitch.push({ text: this.input.text, audio });
          }
        });
      }
      postMessage(message, ...args) {
        if (message.kind === "voice" && message.input) {
          this.input = message.input;
          if (this.input.voice === "am_adam" && window.releaseStory) {
            window.releaseStory();
            window.releaseStory = null;
          }
        }
        super.postMessage(message, ...args);
      }
    };
  });

  const files = [];
  page.on("download", file => files.push(file.suggestedFilename()));
  // Bypass prerecorded examples so the worker really delivers the late sentence.
  await page.route("**/examples/speech/**", route => route.abort());
  await page.goto("/voice");
  const save = page.locator("#v-wavBtn");
  const cancel = page.locator("#v-cancel");
  await page.locator("#v-examples").click();
  await page.locator('[data-sample="story"]').click();
  await save.click();
  await page.waitForFunction(() => {
    const error = document.querySelector("#v-err");
    if (!error.hidden) throw Error(error.innerText);
    return !!window.releaseStory;
  }, null, { timeout: 120_000 });
  await expect(save).toBeDisabled();
  await expect(cancel).toBeVisible();
  await page.locator('[data-sample="pitch"]').click();
  await expect(cancel).toBeHidden();
  await expect(save).toBeEnabled();
  await expect(page.locator("#v-reader")).toContainText("ToolDrawer gives");
  expect(files).toEqual([]);

  const bytes = await download(page, save, /^tooldrawer-gives-you-free-ai-adam\.wav$/);
  wav(bytes);
  // Compare the actual PCM with every Adam sentence, independent of the filename.
  const expected = await page.evaluate(async () => {
    const pcm = await new Blob(window.pitch.map(part => part.audio)).arrayBuffer();
    const hash = await crypto.subtle.digest("SHA-256", pcm);
    return { text: window.pitch.map(part => part.text).join(" "), hash: btoa(String.fromCharCode(...new Uint8Array(hash))) };
  });
  expect(expected.text).toContain("ToolDrawer gives");
  await expect(page.locator("#v-reader")).toHaveText(expected.text);
  expect(createHash("sha256").update(bytes.subarray(44)).digest("base64")).toBe(expected.hash);
  expect(files).toEqual(["tooldrawer-gives-you-free-ai-adam.wav"]);
  await expect(page.locator("#v-err")).toBeHidden();
});
