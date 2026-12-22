import { test, expect } from "./fixture.mjs";
import { webUpscaler } from "../../src/tools/real-upscale.js";

for (const id of ["voice", "transcribe", "clean-audio", "cutout", "upscale"]) {
  test(`@site @${id} model is ready before the first input`, async ({ page }) => {
    await page.goto("/" + id);
    await expect(page.locator(".model-note .ready")).toHaveText("Ready on this device", { timeout: 90000 });
    await expect(page.locator(".open-download")).toBeHidden();
    await expect(page.locator(".remove-model")).toBeVisible();
  });
}

test("@site @upscale cancel stops automatic loading across reloads", async ({ page }) => {
  let requests = 0;
  let resume;
  const gate = new Promise(resolve => { resume = resolve; });
  await page.route(webUpscaler.object + ".gz", async route => {
    requests++;
    await gate;
    await route.abort().catch(() => {});
  });
  await page.goto("/upscale");
  await expect.poll(() => requests).toBe(1);
  await page.getByRole("button", { name: "Cancel model download" }).click();
  resume();
  await expect(page.locator(".model-note")).toContainText("on first use");
  await page.reload();
  await expect(page.locator(".model-note")).toContainText("on first use");
  await expect(page.locator(".open-download")).toBeHidden();
  expect(requests).toBe(1);
});

test("@site @clean-audio Data Saver waits for an explicit action", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "connection", { value: { saveData: true } }));
  await page.goto("/clean-audio");
  await expect(page.locator(".model-note")).toContainText("on first use");
  await page.getByRole("button", { name: "Try a sample" }).click();
  await expect(page.getByRole("button", { name: "Save clean WAV" })).toBeVisible({ timeout: 60000 });
  await expect(page.locator(".model-note .ready")).toBeVisible();
});

test("@site @clean-audio processing has one measured bar after the download", async ({ page }) => {
  await page.goto("/clean-audio");
  await expect(page.locator(".model-note .ready")).toBeVisible({ timeout: 90000 });
  // Capture quick work ticks, including the final handoff on a fast device.
  await page.evaluate(() => {
    window.workTicks = [];
    new MutationObserver(() => {
      const rail = document.querySelector(".work-progress [role=progressbar][aria-valuenow]");
      if (!rail) return;
      const value = Number(rail.getAttribute("aria-valuenow"));
      window.workTicks.push({
        value, text: rail.previousElementSibling.textContent,
        fill: rail.firstElementChild.style.transform,
        duplicate: !!document.querySelector(".model-progress"),
      });
    }).observe(document.querySelector('main[data-panel="clean-audio"] .activity'), { childList: true, subtree: true });
  });
  await page.getByRole("button", { name: "Try a sample" }).click();
  await expect(page.getByRole("button", { name: "Save clean WAV" })).toBeVisible({ timeout: 60000 });
  const ticks = await page.evaluate(() => window.workTicks);
  expect(ticks.some(t => t.value > 0 && t.value < 100)).toBe(true);
  expect(ticks.at(-1)?.value).toBe(100);
  expect(ticks.every((t, i) => t.text === t.value + "%" && !t.duplicate &&
    t.fill.startsWith("scaleX(") && (!i || t.value >= ticks[i - 1].value))).toBe(true);
  await expect(page.locator(".work-progress")).toHaveCount(0);
});

test("@site @upscale single-pass progress shows a percentage, announces estimates and stops on cancel", async ({ page }) => {
  // On the CPU path. The GPU counts real steps, so it shows no estimate.
  await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "gpu", { configurable: true, get: () => undefined }));
  // The sample can finish between two looks at the page. Hold each result back for a moment.
  await page.addInitScript(() => {
    window.Worker = class extends Worker {
      constructor(...args) {
        super(...args);
        this.addEventListener("message", event => {
          if (!event.data?.result || !event.isTrusted) return;
          event.stopImmediatePropagation();
          setTimeout(() => this.dispatchEvent(new MessageEvent("message", { data: event.data })), 2500);
        });
      }
    };
  });
  await page.goto("/upscale");
  await expect(page.locator(".model-note .ready")).toBeVisible({ timeout: 90000 });
  const studio = page.locator('main[data-panel="upscale"] .studio');
  await studio.getByRole("button", { name: "Try a sample" }).click();
  const bar = studio.getByRole("progressbar", { name: "Enlarging photo" });
  await expect(bar).toHaveAttribute("aria-valuetext", /^estimated [1-9]\d?%$/);
  await expect(studio.locator(".work-progress > :nth-child(2)")).toHaveText(/^[1-9]\d?%$/);
  await studio.getByRole("button", { name: "Cancel" }).click();
  await expect(studio.locator(".work-progress")).toHaveCount(0);
  await expect(studio.locator(".readout")).toContainText("Stopped");
  await studio.getByRole("button", { name: "Retry" }).click();
  await expect(bar).toHaveAttribute("aria-valuetext", /^estimated \d{1,2}%$/);
  await expect(studio.getByRole("button", { name: "Save PNG" })).toBeVisible({ timeout: 90000 });
  await expect(studio.locator(".work-progress")).toHaveCount(0);
});

test("@site @voice single sentence shows a plain percentage and returns to the waveform", async ({ page }) => {
  // On the CPU. A GPU reads this sentence in the pause before Play, or too fast to see.
  await page.addInitScript(() => Object.defineProperty(navigator, "gpu", { value: undefined }));
  await page.goto("/voice");
  await expect(page.locator(".model-note .ready")).toBeVisible({ timeout: 90000 });
  await page.locator("#v-editBtn").click();
  await page.locator("#v-editor").fill("A small blue boat sailed past the lighthouse just as the morning fog lifted over the harbor.");
  await page.locator("#v-editBtn").click();
  await page.locator("#v-playBtn").click();
  const bar = page.getByRole("progressbar", { name: "Preparing audio" });
  await expect(bar).toHaveAttribute("aria-valuetext", /^estimated [1-9]\d?%$/);
  await expect(page.locator("#v-deckLeft .work-progress")).toHaveText(/^Preparing audio[1-9]\d?%$/);
  await expect(page.locator("#v-wavBtn")).toBeEnabled({ timeout: 60000 });
  await expect(page.locator("#v-deckLeft .work-progress")).toHaveCount(0);
  await expect(page.locator("#v-wave")).toBeVisible();
});
