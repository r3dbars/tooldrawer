import { test, expect, download, fits } from "./fixture.mjs";
import { sources } from "../../src/tools/visual-model.js";

test.use({ viewport: { width: 320, height: 760 } });
const main = (page) => page.getByRole("main");
const button = (page, name) => main(page).getByRole("button", { name, exact: true });
async function ready(page) {
  await expect(main(page).locator("progress")).toBeHidden({ timeout: 120000 });
  await expect(main(page).locator(".readout")).toHaveText("");
  await fits(page);
}
async function open(page, id, file) {
  await page.goto("/" + id);
  if (file) await main(page).locator("input[type=file]").setInputFiles(file);
  else await button(page, "Try a sample").click();
  await ready(page);
}

test("@attention overlay slider affects saved pixels", async ({ page }) => {
  await open(page, "attention", "public/examples/board.webp");
  const slider = main(page).getByRole("slider");
  await slider.press("Home");
  const original = await download(page, button(page, "Save PNG"), /\.png$/);
  await slider.press("End");
  const heat = await download(page, button(page, "Save PNG"), /\.png$/);
  expect(heat.readUInt32BE(16)).toBe(1050);
  expect(heat.equals(original)).toBe(false);
});

test("@charts crop and ZIP contain the same PNG", async ({ page }) => {
  await open(page, "charts", "public/examples/report.pdf");
  await expect(main(page)).toContainText("Page 1");
  const png = await download(page, button(page, "Save PNG"), /page-1-chart-1\.png$/);
  expect(png.readUInt32BE(16)).toBeGreaterThan(800);
  expect(png.readUInt32BE(20)).toBeLessThan(1100);
  const zip = await download(page, button(page, "Save all as ZIP"), /\.zip$/);
  expect(zip.readUInt32LE(0)).toBe(0x04034b50);
  expect(zip.includes(png)).toBe(true);
});

test("@whiteboard edge detection keeps the title and supports corner edits", async ({ page }) => {
  await open(page, "whiteboard", "public/examples/board.webp");
  const corner = button(page, "Top left corner");
  const start = await corner.boundingBox();
  expect(await corner.evaluate((b) => parseFloat(b.style.top))).toBeLessThan(15);
  await corner.press("Shift+ArrowRight");
  expect((await corner.boundingBox()).x).toBeGreaterThan(start.x);
  await button(page, "Straighten").click();
  await ready(page);
  const clean = await download(page, button(page, "Save PNG"), /\.png$/);
  await main(page).getByLabel("Whiteboard finish").selectOption("raw");
  const raw = await download(page, button(page, "Save PNG"), /\.png$/);
  expect(clean.equals(raw)).toBe(false);
  await button(page, "Edit corners").click();
  expect((await corner.boundingBox()).x).toBeGreaterThan(start.x);
});

test("@grab keyboard selection, transparency and reselect", async ({ page }) => {
  await open(page, "grab");
  const picker = main(page).locator(".visual-touch");
  await picker.press("ArrowLeft");
  await picker.press("Enter");
  await ready(page);
  const png = await download(page, button(page, "Save transparent PNG"), /\.png$/);
  expect(png.toString("ascii", 1, 4)).toBe("PNG");
  const alpha = await main(page)
    .locator(".visual-grid")
    .evaluate((c) => {
      const g = c.getContext("2d");
      return [0, c.width / 2].map((x) => g.getImageData(x, c.height / 2, 1, 1).data[3]);
    });
  expect(alpha[0]).toBeLessThan(10);
  expect(alpha[1]).toBeGreaterThan(240);
  await button(page, "Choose another").click();
  await expect(picker).toBeVisible();
  await expect(button(page, "Save transparent PNG")).toHaveCount(0);
});

test("@takes edit a real video range and export video and timing", async ({ page }) => {
  await open(page, "takes", process.env.QA_MARKED_VIDEO || "public/examples/story.mp4");
  if (process.env.QA_MARKED_VIDEO)
    await expect(main(page).getByLabel("Take", { exact: true })).toContainText("0–2s");
  const start = main(page).getByLabel("Start (s)"),
    end = main(page).getByLabel("End (s)");
  await start.fill("1");
  await end.fill("0.5");
  await button(page, "Preview").click();
  await expect(main(page).locator(".readout")).toContainText("start before end");
  await start.fill("0.5");
  await end.fill("1.5");
  await button(page, "Preview").click();
  const media = main(page).locator("video");
  await expect.poll(() => media.evaluate((v) => v.paused && v.currentTime >= 1.45)).toBeTruthy();
  const txt = await download(page, button(page, "Save timing TXT"), /\.txt$/);
  expect(txt.toString()).toBe("Start: 0.5 s\nEnd: 1.5 s\n");
  const out = await download(page, button(page, "Save video"), /\.(mp4|webm)$/);
  expect(out.length).toBeGreaterThan(3000);
});

test("@attention corrupted model stops before rendering and retry works", async ({ page }) => {
  await page
    .context()
    .route(
      sources.attention[0],
      (r) => r.fulfill({ headers: { "access-control-allow-origin": "*" }, body: "broken" }),
      { times: 1 },
    );
  await page.goto("/attention");
  await button(page, "Try a sample").click();
  await expect(main(page).locator(".readout")).toContainText("Incomplete model");
  await expect(button(page, "Save PNG")).toHaveCount(0);
  await button(page, "Retry").click();
  await ready(page);
  await expect(button(page, "Save PNG")).toBeVisible();
});
