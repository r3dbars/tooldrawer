import { devices } from "@playwright/test";
import { test, expect } from "./fixture.mjs";
import { HEIC_RED } from "../fixtures/heic-red.mjs";
import { withIrot } from "../heif-build.mjs";

test.use(devices["Pixel 7"]);

const heicFile = (name, bytes) => ({
  name,
  mimeType: "image/heic",
  buffer: Buffer.from(bytes),
});

async function chooseHeic(page, id, file) {
  await page.route(/huggingface\.co\/|\.(onnx|safetensors|traineddata)\b/i, route => route.abort());
  await page.goto("/" + id);
  const panel = page.locator(`main[data-panel="${id}"]`);
  await expect(page.locator("#" + id + "-formats")).toContainText("HEIC");
  await panel.locator('input[type="file"]').setInputFiles(file);
  return panel;
}

async function heicOutcome(panel) {
  return expect.poll(async () => {
    const note = (await panel.locator(".note").textContent()) || "";
    const canvas = await panel.locator("canvas").count();
    if (canvas > 0) return "preview";
    if (/Safari/i.test(note) && /JPEG/i.test(note)) return "safari";
    if (/Could not load this tool/i.test(note)) return "decoded";
    return note.trim() || "waiting";
  }, { timeout: 15_000 }).toMatch(/preview|safari|decoded/);
}

for (const id of ["cutout", "upscale"]) {
  test(`@${id} @web website names HEIC and opens an iPhone still or explains Safari`, async ({ page }) => {
    const panel = await chooseHeic(page, id, heicFile("photo.heic", HEIC_RED));
    await heicOutcome(panel);
    await page.screenshot({ path: `/opt/cursor/artifacts/${id}-heic.png`, fullPage: true });
  });
}

test("@cutout @web a rotated HEIC still is opened or explained", async ({ page }) => {
  const panel = await chooseHeic(page, "cutout", heicFile("turned.heic", withIrot(HEIC_RED, 1)));
  await heicOutcome(panel);
  await page.screenshot({ path: "/opt/cursor/artifacts/cutout-heic-rotated.png", fullPage: true });
});
