import { devices } from "@playwright/test";
import { test, expect, download } from "./fixture.mjs";
import { HEIC_RED } from "../fixtures/heic-red.mjs";
import { heifWithIdat, withIrot } from "../heif-build.mjs";
import { parseHevcStill } from "../../src/tools/heif.js";
import { imageSize } from "../../src/tools/local-vision.js";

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

async function heicOutcome(page, panel, id, dimensions) {
  const label = id === "cutout" ? "Save transparent PNG" : "Save JPG";
  const save = panel.getByRole("button", { name: label, exact: true });
  // The result and the status can both contain notes. Read only the status.
  let preview;
  await expect.poll(async () => {
    preview = await save.isVisible();
    if (preview) return "preview";
    const note = await panel.locator(".readout").innerText();
    if (/Safari|can’t open HEIC/i.test(note) && /JPEG/i.test(note)) return "unsupported";
    if (!process.env.QA_MODEL_CACHE && /Could not load this tool/i.test(note)) return "decoded";
    return note.trim() || "waiting";
  }, { timeout: 15_000 }).toMatch(/^(preview|unsupported|decoded)$/);
  if (preview) {
    await expect(panel.locator("canvas").first()).toBeVisible();
    const bytes = await download(page, save, id === "cutout" ? /\.png$/ : /\.jpg$/);
    expect(bytes.subarray(0, 3).toString("hex")).toBe(id === "cutout" ? "89504e" : "ffd8ff");
    const { width, height } = imageSize(bytes);
    expect([width, height]).toEqual(dimensions);
  }
}

for (const id of ["cutout", "upscale"]) {
  test(`@${id} @web website names HEIC and opens an iPhone still or explains Safari`, async ({ page }, info) => {
    const panel = await chooseHeic(page, id, heicFile("photo.heic", HEIC_RED));
    await heicOutcome(page, panel, id, id === "upscale" ? [1200, 800] : [300, 200]);
    await page.screenshot({ path: info.outputPath(`${id}-heic.png`), fullPage: true });
  });

  test(`@${id} @web an odd-sized HEIC keeps its visible dimensions after rotation`, async ({ page }) => {
    const [tile] = parseHevcStill(HEIC_RED).tiles;
    const bytes = heifWithIdat({ ...tile, rotation: 90, clap: [299, 1, 199, 1, -1, 2, -1, 2] });
    const panel = await chooseHeic(page, id, heicFile("odd.heic", bytes));
    await heicOutcome(page, panel, id, id === "upscale" ? [796, 1196] : [199, 299]);
  });
}

test("@cutout @web a rotated HEIC still is opened or explained", async ({ page }, info) => {
  const panel = await chooseHeic(page, "cutout", heicFile("turned.heic", withIrot(HEIC_RED, 1)));
  await heicOutcome(page, panel, "cutout", [200, 300]);
  await page.screenshot({ path: info.outputPath("cutout-heic-rotated.png"), fullPage: true });
});
