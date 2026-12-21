import { test, expect } from "./fixture.mjs";
import { TOOLS_CATALOG } from "../../src/worker/catalog.js";
import { websiteApps } from "../../src/website.js";

const live = TOOLS_CATALOG.filter(t => t.status === "live" && Object.hasOwn(websiteApps, t.id));

test("@site @mobile all tools is reachable after the demos, from the homepage and from a tool", async ({ page }) => {
  await page.goto("/#show-upscale");
  const link = page.getByRole("link", { name: "All tools", exact: true });
  await link.tap();
  await expect(page).toHaveURL("/tools");
  await page.locator('a[href="/transcribe"]').tap();
  await expect(page.getByRole("main")).toHaveAttribute("data-panel", "transcribe");
  await page.locator("#toolSwitch").tap();
  await expect(page.locator("#drawerBrowse")).toHaveAttribute("href", "/tools");
  await page.keyboard.press("Escape");
  await page.setViewportSize({width: 1280, height: 900});
  // Speech to Text keeps its desktop header to the job, so All tools is in the switcher there.
  await expect(page.locator("#allToolsLink")).toBeHidden();
  await page.locator("#toolSwitch").click();
  await page.locator("#drawerBrowse").click();
  await expect(page).toHaveURL("/tools");
  await page.locator('a[href="/voice"]').click();
  await expect(page.getByRole("main")).toHaveAttribute("data-panel", "voice");
  await page.locator("#allToolsLink").click();
  await expect(page).toHaveURL("/tools");
  await page.getByRole("link", {name:"ToolDrawer home"}).click();
  // On the desktop homepage, All tools is a chapter of the story; the header's Tools link opens the directory.
  await page.locator('a[data-td-control="atelier.nav_tools"]').click();
  await expect(page).toHaveURL("/tools");
});

test("@site directory lists just the six homepage tools with flat artwork and search", async ({ page }) => {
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
    expect(copy).toBe(tool.tagline);
    expect(icon).toBe("/art/flat/" + tool.id + ".svg");
    byPath.delete(path);
  }
  expect(byPath.size).toBe(0);
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({width, height: 844});
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
  expect(await cards.evaluateAll(nodes => nodes.map(n => n.dataset.tool))).toEqual(Object.keys(websiteApps));
  await expect(page.getByRole("group", { name: "Filter tools" })).toHaveCount(0);
  const search = page.getByRole("searchbox");
  await search.fill("remove background");
  await expect(page.locator('[href="/cutout"]')).toBeVisible();
  await search.fill("nothinghere123");
  await expect(cards).toHaveCount(0);
  await page.getByRole("button", { name: "Show all tools" }).click();
  await expect(search).toBeFocused();
  await expect(cards).toHaveCount(live.length);
});
