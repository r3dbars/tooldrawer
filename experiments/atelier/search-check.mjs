import { expect } from "@playwright/test";

export async function checkSearch(page, base) {
  await page.goto(new URL("/", base).href);
  const dialog = page.getByRole("dialog").filter({
    has: page.locator('input[type="search"]'),
  });
  const search = dialog.locator('input[type="search"]');

  await expect(dialog).toBeHidden();
  await page.keyboard.press("Meta+k");
  await expect(search).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  await page.keyboard.press("Meta+k");
  await search.fill("upscale");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new URL("/upscale", base).href);
}
