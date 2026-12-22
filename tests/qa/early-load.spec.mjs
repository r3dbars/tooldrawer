// The website downloads a model on open only when this device has none
// (model-download.spec.mjs). On a later visit nothing is in memory yet, so
// pressing Choose gets the saved model ready while the file picker is open.
import { capture } from "./capture-metrics.mjs";
import { test, expect } from "./fixture.mjs";
import { webUpscaler } from "../../src/tools/real-upscale.js";

const pickKey = (page, id) => id === "transcribe" ? page.locator("#tx-pickBtn") : page.locator(`main[data-panel="${id}"] .pick`);
async function choose(page, id) {
  const picker = page.waitForEvent("filechooser");
  await pickKey(page, id).click();
  await picker;
}
for (const [id, model] of Object.entries({ upscale: "upscale", cutout: "segment", "clean-audio": "denoise", transcribe: "moonshine" })) {
  test(`@site @${id} Choose gets a saved model ready before a file is picked`, async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("td-metrics-v1", "on"));
    const events = await capture(page);
    const loads = () => events.filter(e => e.event === "model_load" && e.model_id === model).map(e => e.action);
    await page.goto("/" + id);
    await expect(page.locator(".model-note .ready")).toHaveText("Ready on this device", { timeout: 90_000 });
    await expect.poll(loads).toContain("ready");
    await page.reload();
    await expect(page.locator(".model-note .ready")).toHaveText("Ready on this device");
    await page.waitForTimeout(1500);
    events.length = 0;
    await choose(page, id);
    await expect.poll(loads, { timeout: 30_000 }).toContain("ready");
    // Choosing again finds it in memory, and the tool still works.
    events.length = 0;
    await choose(page, id);
    await page.waitForTimeout(1000);
    expect(loads()).toEqual([]);
  });
}

const WEIGHTS = url => url.href.startsWith(webUpscaler.object) || url.href === webUpscaler.url;
test("@site @upscale a data-saving connection waits for the file", async ({ page, context }) => {
  const asked = [];
  context.on("request", r => { if (WEIGHTS(new URL(r.url()))) asked.push(r.url()); });
  await page.addInitScript(() => Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData: true, effectiveType: "4g" } }));
  await page.goto("/upscale");
  await choose(page, "upscale");
  await page.waitForTimeout(1500);
  expect(asked).toEqual([]);
});

test("@site @upscale a cancelled download waits for the file", async ({ page, context }) => {
  const asked = [];
  await context.route(WEIGHTS, async route => { asked.push(route.request().url()); });
  await page.goto("/upscale");
  await expect.poll(() => asked.length).toBe(1);
  await page.getByRole("button", { name: "Cancel model download" }).click();
  await choose(page, "upscale");
  await page.waitForTimeout(1500);
  expect(asked.length).toBe(1);
});
