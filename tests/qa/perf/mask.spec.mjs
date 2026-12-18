import { test, expect } from "../fixture.mjs";

test("@redact dragging from inside a mask back to the start preserves the mask", async ({ page }) => {
  await page.goto("/redact");
  const studio = page.locator("main:not([hidden]) .studio");
  const canvas = studio.locator("canvas.redaction");
  const count = studio.locator(".rail .note");
  await studio.getByRole("button", { name: "Try a sample" }).click();
  await expect(canvas).toBeVisible({ timeout: 120_000 });
  const initial = parseInt(await count.innerText(), 10);

  await canvas.scrollIntoViewIfNeeded();
  const { x, y, width, height } = await canvas.boundingBox();
  const move = (u, v) => page.mouse.move(x + width * u, y + height * v, { steps: 4 });
  await move(0.1, 0.05);
  await page.mouse.down();
  await move(0.4, 0.25);
  await page.mouse.up();
  await expect(count).toHaveText(`${initial + 1} masks`);
  const masked = await canvas.evaluate(c => c.toDataURL());

  await move(0.25, 0.15);
  await page.mouse.down();
  await move(0.65, 0.45);
  await move(0.25, 0.15);
  await page.mouse.up();

  await expect(count).toHaveText(`${initial + 1} masks`);
  expect(await canvas.evaluate((c, before) => c.toDataURL() === before, masked)).toBe(true);
});
