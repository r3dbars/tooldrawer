// Pressing Choose loads the model while the file picker is open, so the first
// file does not wait for the whole download. Opening the page downloads none.
import { test, expect } from "./fixture.mjs";

const MODEL = {
  upscale: /super-resolution-10/,
  cutout: /ormbg/,
  "clean-audio": /rnnoise/,
  transcribe: /moonshine/,
};
for (const [id, model] of Object.entries(MODEL)) {
  test(`@${id} Choose starts the model download before a file is picked`, async ({ page, context }) => {
    const asked = [];
    // Model files, which the mirror names by hash, and the runtime's WebAssembly.
    context.on("request", (r) => { if (model.test(r.url()) || /models\.tooldrawer\.app|\.wasm$/.test(r.url())) asked.push(r.url()); });
    await page.goto("/" + id);
    const choose = id === "transcribe" ? page.locator("#tx-pickBtn") : page.locator(`main[data-panel="${id}"] .pick`);
    await expect(choose).toBeVisible();
    await page.waitForTimeout(1500);
    expect(asked, "opening the page").toEqual([]);
    const picker = page.waitForEvent("filechooser");
    await choose.click();
    await picker;
    await expect.poll(() => asked.length, { timeout: 15_000 }).toBeGreaterThan(0);
  });
}

test("@upscale a data-saving connection waits for the file", async ({ page, context }) => {
  const asked = [];
  context.on("request", (r) => { if (MODEL.upscale.test(r.url())) asked.push(r.url()); });
  await page.addInitScript(() => Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData: true, effectiveType: "4g" } }));
  await page.goto("/upscale");
  const picker = page.waitForEvent("filechooser");
  await page.locator('main[data-panel="upscale"] .pick').click();
  await picker;
  await page.waitForTimeout(1500);
  expect(asked).toEqual([]);
});
