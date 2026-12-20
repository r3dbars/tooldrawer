import { test, expect } from "@playwright/test";

test("website install link, client instructions and copy on small screens", async ({page}) => {
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", {value:{
    writeText: async text => {window.lastCopy = text;}
  }}));
  await page.goto("/");
  await expect(page.locator('a[href="/install"]').first()).toBeAttached();
  await page.goto("/install#codex");
  await expect(page.locator("#codex")).toBeVisible();
  const tabs = page.getByRole("tab");
  await expect(tabs).toHaveText([
    "Claude Code", "Claude Desktop", "Codex", "Gemini CLI", "VS Code",
    "Cursor", "Windsurf", "OpenClaw", "Terminal",
  ]);
  for (const width of [360, 1440]) {
    await page.setViewportSize({width, height:840});
    for (const tab of await tabs.all()) {
      await tab.click();
      const panel = page.getByRole("tabpanel");
      await expect(panel).toHaveCount(1);
      const command = await panel.locator("pre").first().textContent();
      expect(command).toContain("tooldrawer");
      await panel.locator("button.copy").first().click();
      await expect.poll(() => page.evaluate(() => window.lastCopy)).toBe(command.trim());
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
  }
  await page.reload();
  await expect(page.locator("#cli")).toBeVisible();
  expect(errors).toEqual([]);
});
