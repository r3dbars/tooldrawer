import { test, expect, download } from "./fixture.mjs";

test("@depth-pop website runs the sample, switches modes and saves real PNGs", async ({ page }) => {
  await page.goto("/depth-pop");
  const panel = page.locator('[data-panel="depth-pop"]');
  await panel.getByText("Try a sample", { exact: true }).click();
  await expect(panel.locator("progress")).toBeHidden({ timeout: 120_000 });
  expect(await panel.locator(".readout .note").textContent()).toBe("");

  const canvas = panel.locator("canvas.photo-preview");
  await expect(canvas).toBeVisible();
  // Verify the rendered 3D view has non-uniform real pixels.
  const tiltStats = await canvas.evaluate((c) => {
    const data = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    let min = 255, max = 0;
    for (let i = 0; i < data.length; i += 64) {
      const l = (data[i] + data[i + 1] + data[i + 2]) / 3;
      if (l < min) min = l;
      if (l > max) max = l;
    }
    return { width: c.width, height: c.height, range: max - min };
  });
  expect(tiltStats.width).toBeGreaterThan(100);
  expect(tiltStats.range).toBeGreaterThan(40);

  // Switch to Portrait blur, tap to move focus, and export PNG.
  const mode = panel.getByLabel("View mode");
  await mode.selectOption("blur");
  await canvas.click({ position: { x: 80, y: 80 } });
  const blurPng = await download(page, panel.getByRole("button", { name: "Save PNG", exact: true }), /-portrait\.png$/);
  expect(blurPng.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  expect(blurPng.length).toBeGreaterThan(10_000);

  // Switch to Depth map and verify depth map PNG has real contrast.
  await mode.selectOption("depth");
  const depthRange = await canvas.evaluate((c) => {
    const data = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    let min = 255, max = 0;
    for (let i = 0; i < data.length; i += 32) {
      if (data[i] < min) min = data[i];
      if (data[i] > max) max = data[i];
    }
    return max - min;
  });
  expect(depthRange).toBeGreaterThan(100);
  const depthPng = await download(page, panel.getByRole("button", { name: "Save PNG", exact: true }), /-depth\.png$/);
  expect(depthPng.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  expect(depthPng.length).toBeGreaterThan(5_000);
});
