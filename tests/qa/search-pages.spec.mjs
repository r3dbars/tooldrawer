import { SEARCH_PATHS } from "../../src/search-paths.js";
import { TOOL_REGISTRY } from "../../src/tools/registry.js";
import { test, expect, download } from "./fixture.mjs";

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

for (const [path, [id]] of Object.entries(SEARCH_PATHS)) {
  test(`@site @search-pages ${path} opens the ${id} panel on a phone`, async ({ page }) => {
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(path + "?via=hn");
    const panel = page.locator("main:visible");
    await expect(panel).toHaveAttribute("data-panel", id);
    await expect(panel.getByRole("button").first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    expect(errors).toEqual([]);
  });
}

test("@site @search-pages @upscale a transparent 128 px icon saves at 512 px", async ({ page }) => {
  await page.goto("/upscale-small-image");
  const panel = page.locator('main[data-panel="upscale"]:visible');
  const icon = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 128;
    const g = canvas.getContext("2d");
    g.fillStyle = "#008877";
    g.fillRect(32, 32, 64, 64);
    return canvas.toDataURL().split(",")[1];
  });
  await panel.locator('input[type="file"]').setInputFiles({
    name: "square.png", mimeType: "image/png", buffer: Buffer.from(icon, "base64"),
  });
  const save = panel.getByRole("button", { name: "Save PNG", exact: true });
  await expect(save).toBeEnabled({ timeout: 120_000 });
  const png = await download(page, save, /square-upscaled\.png$/);
  const result = await page.evaluate(async data => {
    const image = await createImageBitmap(await (await fetch("data:image/png;base64," + data)).blob());
    const g = new OffscreenCanvas(image.width, image.height).getContext("2d");
    g.drawImage(image, 0, 0);
    return [image.width, image.height, g.getImageData(0, 0, 1, 1).data[3], g.getImageData(256, 256, 1, 1).data[3]];
  }, png.toString("base64"));
  expect(result).toEqual([512, 512, 0, 255]);
});

test("@site @search-pages benchmark links to each working tool at narrow and desktop widths", async ({ page }) => {
  const response = await page.goto("/local-model-benchmarks.html?td_probe=audit");
  expect(response.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("local AI models");
  // The page measures speech and photo models. It has no video results.
  for (const { id } of TOOL_REGISTRY.filter(t => t.category === "images" || t.category === "audio")) {
    await expect(page.locator('main a[href="/' + id + '"]')).toBeVisible();
  }
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});

test("@site model directory filters by task, license and text without sending queries", async ({ page }) => {
  await page.goto("/local-models.html");
  const cards = page.locator("article");
  await expect.poll(() => cards.count()).toBeGreaterThan(199);
  const requests = [];
  page.on("request", r => requests.push(r.url()));
  await page.getByRole("searchbox").fill("kokoro-82m-v1.0-onnx");
  await page.getByRole("combobox", {name:"Task",exact:true}).selectOption("text-to-speech");
  await page.getByRole("combobox", {name:"License tag",exact:true}).selectOption("apache-2.0");
  await expect(page.getByText(/11 errors in 265 words/)).toBeVisible();
  for (const width of [320,390,1280]) {
    await page.setViewportSize({width,height:844});
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await page.getByRole("searchbox").fill("fictional-query");
  await expect(page.getByText(/No matches/)).toBeVisible();
  expect(requests.some(url => url.includes("fictional-query"))).toBe(false);
});
