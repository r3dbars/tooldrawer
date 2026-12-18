import { test, expect } from "./fixture.mjs";

const panel = page => page.locator("main:not([hidden]) .studio");

async function sample(page) {
  await page.goto("/spreadsheet");
  const p = panel(page);
  await p.getByRole("button", { name: "Try a sample", exact: true }).click();
  await expect(p.locator("progress")).toBeHidden({ timeout: 120_000 });
  await expect(p.locator("tr")).toHaveCount(3);
  return p;
}

test("@spreadsheet @mobile overflowing sample grid scrolls by keyboard", async ({ page }) => {
  const p = await sample(page);
  const grid = p.getByRole("region", { name: "Spreadsheet, scrollable" });
  const hint = p.locator("#sheet-scroll-hint");
  await expect(hint).toBeVisible();
  await expect(hint).toContainText("sideways");
  await expect(grid).toHaveAttribute("aria-describedby", "sheet-scroll-hint");
  expect(await grid.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);

  // The region sits before its cells in tab order.
  await grid.locator("button,input").first().focus();
  await page.keyboard.press("Shift+Tab");
  await expect(grid).toBeFocused();
  expect(await grid.evaluate(el => el.scrollLeft)).toBe(0);
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => grid.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
  await page.keyboard.press("End");
  await expect.poll(() => grid.evaluate(el => el.scrollWidth - el.clientWidth - el.scrollLeft)).toBeLessThanOrEqual(1);
  await page.keyboard.press("Home");
  await expect.poll(() => grid.evaluate(el => el.scrollLeft)).toBe(0);
});

test("@spreadsheet grid that fits has no hint or extra tab stop", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const p = await sample(page);
  const wrap = p.locator(".gridwrap");
  expect(await wrap.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1)).toBe(true);
  await expect(p.locator("#sheet-scroll-hint")).toBeHidden();
  for (const name of ["tabindex", "role", "aria-label", "aria-describedby"])
    await expect(wrap).not.toHaveAttribute(name, /.*/);

  // Narrowing the page makes the same grid overflow and gain the hint.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(p.locator("#sheet-scroll-hint")).toBeVisible();
  await expect(wrap).toHaveAttribute("tabindex", "0");
});
