import { test, expect } from "../fixture.mjs";

test.use({ viewport: { width: 320, height: 844 }, hasTouch: true });

test("@voice @mobile at 320px all names fit and samples, voices and rates defer downloads with Data Saver", async ({ page, context }) => {
  // Include worker traffic and block the first runtime request before it can fetch weights.
  await page.addInitScript(() => Object.defineProperty(navigator, "connection", { value: { saveData: true } }));
  const downloads = [];
  await context.route(url =>
    /(^|\.)(models\.tooldrawer\.app|huggingface\.co|hf\.co)$/i.test(url.hostname) ||
    /(?:kokoro-js|onnxruntime-web|phonemizer)@|\.(onnx(?:_data)?|bin|safetensors|wasm)$/i.test(url.pathname),
  route => {
    downloads.push(route.request().url());
    return route.abort();
  });
  await page.goto("/voice");

  await page.locator("#v-examples").click();
  const chips = page.locator("#v-chips");
  const summary = page.locator("#v-voiceMeta");
  for (const [sample, voice] of [["draft", "Heart"], ["pitch", "Adam"], ["story", "George"]]) {
    await chips.locator(`[data-sample="${sample}"]`).tap();
    await expect(chips.getByRole("button", { pressed: true })).toHaveAttribute("data-sample", sample);
    await expect(chips.getByRole("button", { pressed: false })).toHaveCount(2);
    await expect(summary).toContainText(voice);
  }

  await page.locator(".voices summary").tap();
  const keys = page.locator("#v-keys");
  const names = ["Heart", "Bella", "Nova", "Sky", "Michael", "Adam", "Emma", "George", "Luna", "Jasper", "Rosie", "Bruno"];
  await expect(keys.getByRole("radio")).toHaveCount(names.length);
  await page.evaluate(() => document.fonts.ready);
  for (const name of names) {
    const key = keys.getByRole("radio", { name: new RegExp(`^${name}\\b`) });
    await key.tap();
    await page.locator(".voices summary").tap();
    await expect(keys.getByRole("radio", { checked: true }).locator(".kname")).toHaveText(name);
    await expect(summary).toContainText(name);
    const label = key.locator(".kname");
    await expect(label).toBeVisible();
    expect(await label.evaluate(el => {
      const box = el.getBoundingClientRect();
      return el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight &&
        box.left >= 0 && box.right <= innerWidth;
    }), `${name} must fit without clipping`).toBe(true);
  }

  const speed = page.locator("#v-speed");
  for (const rate of ["1.25", "1.5", "0.8", "1"]) {
    await speed.tap();
    await expect(speed).toHaveText(rate + "×");
    expect(await page.evaluate(() => window.player.playbackRate)).toBe(Number(rate));
  }

  await expect(page.locator("#v-playBtn")).toHaveAccessibleName("Play");
  expect(downloads).toEqual([]);
  await page.locator("#v-playBtn").tap();
  await expect(page.locator("#v-playBtn")).toHaveAccessibleName("Pause");
  expect(downloads).toEqual([]);
  await page.locator("#v-editBtn").click();
  await page.locator("#v-editor").fill("This is my own draft.");
  await page.locator("#v-editor").press("Escape");
  await page.locator("#v-playBtn").tap();
  await expect.poll(() => downloads.length).toBeGreaterThan(0);
  // Explicit Play on Bruno's custom text needs both Quick code and weights.
  await expect.poll(() => downloads.some(url => url.includes("onnxruntime-web@"))).toBe(true);
  await expect.poll(() => downloads.some(url => url.includes("phonemizer@"))).toBe(true);
  await expect.poll(() => downloads.some(url => url.endsWith(".onnx"))).toBe(true);
});
