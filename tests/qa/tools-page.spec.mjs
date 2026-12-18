import { test, expect } from "./fixture.mjs";
import { TOOLS_CATALOG } from "../../src/worker/catalog.js";
import { websiteApps } from "../../src/website.js";

const live = TOOLS_CATALOG.filter(t => t.status === "live");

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

test("@site all tools lists every live tool, with flat artwork, working search and category filters", async ({ page }) => {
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
  for (const category of new Set(live.map(t => t.category))) {
    await page.getByRole("button", { name: category, exact: true }).click();
    expect((await cards.evaluateAll(nodes => nodes.map(n => n.pathname))).sort())
      .toEqual(live.filter(t => t.category === category).map(t => t.path).sort());
  }
  await page.getByRole("button", { name: "All", exact: true }).click();
  const search = page.getByRole("searchbox");
  await search.fill("remove background");
  await expect(page.locator('[href="/cutout"]')).toBeVisible();
  await search.fill("nothinghere123");
  await expect(cards).toHaveCount(0);
  await page.getByRole("button", { name: "Show all tools" }).click();
  await expect(search).toBeFocused();
  await expect(cards).toHaveCount(live.length);
});

test("@site @examples the podcast has its own audio, and Close-up keeps the comparison aligned", async ({ page }) => {
  await page.goto("/?classic=1#show-transcribe");
  const play = page.getByRole("button", { name: "Play transcript recording" });
  await expect(play).toHaveAttribute("data-clip", "/examples/podcast.mp3");
  await play.click();
  await expect(page.locator("#preview-transcribe .clip-panel")).toHaveAttribute("data-next", "");
  await page.emulateMedia({ reducedMotion: "reduce" });
  const compare = page.locator("#preview-upscale");
  const slider = compare.getByRole("slider");
  await slider.press("Home");
  await slider.press("ArrowRight");
  await compare.getByRole("button", { name: "Close-up" }).click();
  await expect(slider).toHaveValue("1");
  const [output, source] = await compare.locator("img").evaluateAll(nodes => nodes.map(n => [n.naturalWidth, n.getBoundingClientRect().toJSON()]));
  expect(output[0]).toBe(source[0] * 3);
  expect(output[1]).toEqual(source[1]);
  expect(output[1].width).toBeCloseTo((await compare.boundingBox()).width * 2, 0);
  await compare.getByRole("button", { name: "Full photo" }).click();
  await expect(compare.locator(".comparison")).not.toHaveAttribute("data-zoom", "");
});
