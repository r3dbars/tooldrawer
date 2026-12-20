import { test, expect } from "@playwright/test";
import { websiteApps } from "../../src/website.js";

for (const [width, height] of [[320, 640], [390, 844], [1280, 800]]) {
  test(`@site clean homepage and setup at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto("/");
    const list = page.getByRole("navigation", { name: "Choose a tool" });
    await expect(list.getByRole("link")).toHaveCount(6);
    for (const [id, name] of Object.entries(websiteApps)) {
      const link = list.getByRole("link", { name });
      await expect(link).toHaveAttribute("href", "/" + id);
      await expect(link).toBeInViewport({ ratio: 1 });
    }
    await expect(page.locator("iframe, #chat-story")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.getByText("Use in chat", { exact: true }).click();
    await expect(page.locator("#chat-title")).toBeInViewport();
    await expect(page.locator("#setup")).toBeHidden();
    await page.getByRole("link", { name: "Install CLI" }).click();
    await expect(page.locator("#setup")).toBeVisible();
    await expect(page.locator("#chat-apps")).toBeHidden();
  });
}

test("@site help opens one answer and demo bookmarks keep their chapter", async ({ page }) => {
  await page.goto("/support");
  await page.locator("#downloads").click();
  await expect(page.locator("details[open]")).toHaveCount(1);
  await page.goto("/docs#connect");
  await expect(page.locator("#connect")).toBeInViewport();
  await page.locator("#connect").click();
  await expect(page.locator("details[open]")).toContainText("https://tooldrawer.app/mcp");
  await page.goto("/#m-cutout");
  await expect(page).toHaveURL(/demo=1#m-cutout$/);
  await expect(page.locator("#chat-story")).toBeVisible();
});
