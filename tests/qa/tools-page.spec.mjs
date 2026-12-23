import { test, expect } from "./fixture.mjs";
import { TOOLS_CATALOG } from "../../src/worker/catalog.js";
import { websiteApps } from "../../src/website.js";

const live = TOOLS_CATALOG.filter(t => t.status === "live" && Object.hasOwn(websiteApps, t.id));

test("@site @mobile tool menu shows only matching artwork and tool names", async ({ page }) => {
  await page.goto("/transcribe");
  await page.locator("#toolSwitch").click();
  const menu = page.locator("#drawerSheet");
  await expect(menu.locator(".dr-item")).toHaveText(Object.values(websiteApps));
  await expect(menu.locator(".dr-ft, .dr-esc, #drawerBrowse, .kbd")).toHaveCount(0);
  for (const id of Object.keys(websiteApps)) {
    await expect(menu.locator(`[data-tool="${id}"] img`)).toHaveAttribute("src", `/art/tools/${id}.svg`);
  }
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.locator("#toolSwitch").click();
  await menu.locator('[data-cat="images"]').click();
  await expect(menu.locator(".dr-item")).toHaveText(["Background Remover", "Image Upscaler"]);
  await menu.locator('[data-tool="upscale"]').click();
  await expect(page).toHaveURL("/upscale");
});

test("@site @mobile all tools is reachable after the demos and from the homepage", async ({ page }) => {
  await page.goto("/#show-upscale");
  // The homepage opens the list in place. Its link is /tools for a new tab or a page without scripts.
  const link = page.getByRole("link", { name: "Browse all tools" });
  await expect(link).toHaveAttribute("href", "/tools");
  await link.tap();
  const chooser = page.locator("#drawerSheet");
  await expect(chooser).toBeVisible();
  await expect(chooser.getByRole("searchbox")).not.toBeFocused();
  await chooser.locator('.dr-item[data-tool="transcribe"]').tap();
  await expect(page.getByRole("main")).toHaveAttribute("data-panel", "transcribe");
  await page.setViewportSize({width: 1280, height: 900});
  await page.goto("/tools");
  await page.locator('a[href="/voice"]').click();
  await expect(page.getByRole("main")).toHaveAttribute("data-panel", "voice");
  await page.getByRole("link", { name: "ToolDrawer home" }).click();
  await expect(page).toHaveURL("/");
});

test("@site directory lists all website tools with their artwork and website output sizes", async ({ page }) => {
  await page.goto("/tools");
  const cards = page.locator(".tool:visible");
  await expect(cards).toHaveCount(live.length);
  const byPath = new Map(live.map(t => [t.path, t]));
  const entries = await cards.evaluateAll(nodes => Promise.all(nodes.map(async node => {
    const icon = node.querySelector("img");
    await icon.decode();
    return [node.pathname, node.querySelector("h2").textContent, node.querySelector("p").textContent, icon.getAttribute("src")];
  })));
  for (const [path, name, copy, icon] of entries) {
    const tool = byPath.get(path);
    expect(tool).toBeTruthy();
    expect(name).toBe(websiteApps[tool.id] || tool.name);
    if (tool.id === "upscale") {
      expect(copy).toBe("Enlarge a small photo to four times its size.");
      expect(tool.tagline).toBe("Enlarge a small photo to three times its size.");
    } else expect(copy).toBe(tool.tagline);
    expect(icon).toBe("/art/tools/" + tool.id + ".svg");
    byPath.delete(path);
  }
  expect(byPath.size).toBe(0);
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({width, height: 844});
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
  expect(await cards.evaluateAll(nodes => nodes.map(n => n.dataset.tool))).toEqual(Object.keys(websiteApps));
});
