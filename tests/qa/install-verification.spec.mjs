import { test, expect } from "@playwright/test";

test("@site local verification prompt follows the agent picker and copies without setup steps", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", { value: {
    writeText: async text => { window.lastCopy = text; },
  }}));
  await page.goto("/install#agents");
  const prompt = page.locator("#verify-local");
  await expect(prompt).toBeVisible();
  const picker = page.getByRole("combobox");
  await picker.selectOption("terminal");
  await expect(prompt).toBeHidden();
  await expect(page.locator("#cmd-cli")).toBeVisible();
  await picker.selectOption("codex");
  await page.locator('[aria-describedby="verify-local"]').click();
  const copied = await page.evaluate(() => window.lastCopy);
  expect(copied).toBe(await prompt.textContent());
  for (const name of ["tooldrawer-local", "speak", "transcribe"]) expect(copied).toContain(name);
  expect(copied).not.toMatch(/npx|mcp add|https?:/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  for (const name of ["ChatGPT", "Claude"]) {
    await page.getByRole("tab", { name }).click();
    await expect(prompt).toBeHidden();
    await expect(page.locator("#privacy")).toBeVisible();
  }
});
