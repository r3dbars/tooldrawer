import { test, expect, download, wav } from "../fixture.mjs";

test("@voice direct CPU synthesis when the inference worker is blocked", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("tooldrawer:voice-model", "small");
    window.blockedInferenceWorkers = 0;
    window.Worker = class extends Worker {
      constructor(url, options) {
        // Leave ONNX's own workers available to the in-page runtime.
        if (options?.name === "ToolDrawer inference") {
          window.blockedInferenceWorkers++;
          throw new DOMException("Inference worker blocked", "SecurityError");
        }
        super(url, options);
      }
    };
  });
  await page.goto("/voice");
  await expect(page.locator("#v-model")).toHaveValue("small");

  const text = "The train is here.";
  await page.locator("#v-editBtn").click();
  await page.locator("#v-editor").fill(text);
  await expect.poll(() => page.evaluate(() => window.blockedInferenceWorkers)).toBe(1);
  await page.locator("#v-editor").press("Control+Enter");
  await expect(page.locator("#v-reader")).toHaveText(text);
  await expect.poll(() => page.evaluate(() => window.blockedInferenceWorkers)).toBe(1);
  await page.waitForFunction(() => {
    const error = document.querySelector("#v-err");
    if (!error.hidden) throw Error(error.innerText);
    return player.currentSrc.startsWith("blob:") && player.currentTime > 0.05 && !player.paused;
  }, null, { timeout: 120_000 });
  await expect(page.locator("#statusText")).toContainText("Ready on this device");
  const duration = await page.evaluate(() => player.duration);
  const bytes = await download(page, page.locator("#v-wavBtn"), /\.wav$/);
  expect(wav(bytes)).toBeCloseTo(duration, 2);
});
