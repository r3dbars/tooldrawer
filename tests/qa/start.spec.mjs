import { test, expect } from "@playwright/test";
import { websiteApps } from "../../src/website.js";

for (const [width, height] of [[320, 640], [390, 844], [1280, 800]]) {
  test(`@site clean homepage and setup at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto("/");
    const list = page.getByRole("navigation", { name: "Choose a tool" });
    await expect(list.getByRole("link")).toHaveCount(6);
    for (const [id, name] of Object.entries(websiteApps)) {
      const link = list.getByRole("link", { name, exact: true });
      await expect(link).toHaveAttribute("href", "/" + id);
      await expect(link).toBeVisible();
    }
    await expect(page.getByRole("heading", {name:"Text to Speech"})).toBeInViewport();
    await expect(page.locator("main")).not.toContainText(/\b(?:WAV|TXT|PNG)\b/);
    await expect(page.locator("iframe, #chat-story")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    const header = page.getByRole("banner");
    const source = header.getByRole("link", { name: "ToolDrawer on GitHub" });
    await expect(source).toHaveAttribute("href", "https://github.com/r3dbars/tooldrawer");
    await source.locator("img").evaluate(image => image.decode());
    const add = header.getByRole("link", { name: "Add to AI" });
    await expect(add).toBeInViewport();
    await add.click();
    await expect(page).toHaveURL(/\/#add-to-ai$/);
    await expect(page.getByRole("navigation", { name: "Add ToolDrawer" })).toBeInViewport();
    await page.reload();
    await expect(page.locator("#add-to-ai")).toBeInViewport();
    await expect(page.locator("#chat-story")).toHaveCount(0);
    await expect(header.getByRole("link", { name: "ToolDrawer home" })).toHaveAttribute("href", "/");
    await page.getByRole("link", { name: "Other agents" }).click();
    await page.getByRole("link", { name: "Add ToolDrawer to your chat app" }).click();
    await expect(page.locator("#chat-title")).toBeInViewport();
    await expect(page.locator("#setup")).toBeHidden();
    await page.getByRole("link", { name: "Install CLI" }).click();
    await expect(page.locator("#setup")).toBeVisible();
    await expect(page.locator("#chat-apps")).toBeHidden();
  });
}

for (const width of [320, 390, 1280]) {
  test(`@site setup links open the selected app at ${width}px`, async ({ page }) => {
    await page.setViewportSize({width, height: 760});
    await page.goto("/");
    await expect(page.locator("main > h2, main > section > h2")).toHaveText([
      "All tools", "Use ToolDrawer with your favorite AI", "Why I built ToolDrawer",
    ]);
    const note = page.locator(".founder");
    await expect(note).toContainText("Hugging Face");
    await expect(note).toContainText("the little apps I wish came with these models");
    const portrait = note.locator("img");
    await portrait.scrollIntoViewIfNeeded();
    await portrait.evaluate(image => image.decode());
    await expect(portrait).toHaveAccessibleName(/Hi, I’m Justin/);
    const size = await portrait.boundingBox();
    expect(size.width).toBeGreaterThanOrEqual(200);
    expect(size.width / size.height).toBeCloseTo(1.5);
    const profiles = page.locator('main a[rel="me"]');
    await expect(profiles).toHaveCount(2);
    for (const profile of await profiles.all()) {
      const handle = (await profile.innerText()).split("@")[1];
      expect(new URL(await profile.getAttribute("href")).pathname).toBe("/" + handle);
    }
    const apps = page.getByRole("navigation", { name: "Add ToolDrawer" });
    for (const name of ["ChatGPT", "Claude"]) {
      const link = apps.getByRole("link", { name });
      expect((await link.boundingBox()).height).toBeGreaterThanOrEqual(44);
      await link.click();
      await expect(page.locator("#chat-title")).toBeInViewport();
      await expect(page.locator("#mcp-url")).toBeInViewport();
      await expect(page.locator(".host:visible h3")).toHaveText([new RegExp("^" + name)]);
      await expect(page.locator("#setup")).toBeHidden();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      await page.goBack();
    }
    await apps.getByRole("link", { name: "Other agents" }).click();
    await expect(page.getByRole("tab", { name: "Codex" })).toBeVisible();
    await expect(page.locator("#chat-apps")).toBeHidden();
  });
}

test("@site @mobile the Try it button stays in reach across all five cards", async ({ page }) => {
  await page.goto("/");
  const group = page.locator(".outcomes");
  const link = group.getByRole("link");
  for (const [width, height] of [[320, 568], [375, 667], [390, 844], [430, 932]]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => document.fonts.ready);
    const first = (await link.boundingBox()).y - (await group.boundingBox()).y;
    for (let i = 0; i < 5; i++) {
      const card = await group.locator("article:visible").boundingBox();
      const button = await link.boundingBox();
      expect(button.height).toBeGreaterThanOrEqual(48);
      expect(button.width).toBeGreaterThanOrEqual(card.width - 32);
      expect(Math.abs(button.y - card.y - first)).toBeLessThan(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      await group.locator("[data-next-slide]").click();
    }
  }
});

test("@site help opens one answer and demo bookmarks keep their chapter", async ({ page }) => {
  await page.goto("/support");
  await page.locator("#downloads").click();
  await expect(page.locator("details[open]")).toHaveCount(1);
  await page.goto("/docs#connect");
  await expect(page.locator("#connect")).toBeInViewport();
  await page.locator("#connect").click();
  await expect(page.locator("details[open]")).toContainText("https://tooldrawer.app/mcp");
  await page.goto("/#why");
  await expect(page.getByRole("heading", { name: "Why I built ToolDrawer" })).toBeInViewport();
  await expect(page).toHaveURL(/\/#why$/);
  await page.goto("/#m-cutout");
  await expect(page).toHaveURL(/demo=1#m-cutout$/);
  await expect(page.locator("#chat-story")).toBeVisible();
});

test("@site five examples play, stop, compare and open the matching tools", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    const Audio = window.Audio;
    window.Audio = class extends Audio {
      constructor(url) { super(url); window.lastExample = this; }
    };
  });
  const requests = [];
  page.on("request", request => { if (request.resourceType() === "media") requests.push(request.url()); });
  await page.goto("/");
  const group = page.locator(".outcomes");
  const next = group.getByRole("button", { name: "Next example" });
  await expect(next).toBeVisible();
  expect(requests).toEqual([]);
  for (const id of ["voice", "transcribe", "cutout", "clean-audio", "upscale"]) {
    const slide = group.locator("article:visible");
    await expect(slide).toHaveAttribute("data-app", id);
    await expect(slide.locator(".explain")).toHaveText(/^[^.!?]+[.]$/);
    const link = slide.getByRole("link", { name: "Try it, " + websiteApps[id], exact: true });
    await expect(link).toHaveText("Try it");
    await expect(link).toHaveAttribute("href", "/" + id);
    for (const play of await slide.locator("[data-clip]").all()) {
      await play.click();
      await page.waitForFunction(() => !window.lastExample.paused && window.lastExample.currentTime > 0);
      await expect(group.locator("[data-playing]")).toHaveCount(1);
      if (id === "voice") {
        const lines = slide.locator(".script-line span");
        await expect(lines.first()).toHaveCSS("opacity", "1");
        await expect(lines.last()).toHaveCSS("opacity", "0");
        await page.evaluate(() => { window.lastExample.currentTime = 3; });
        await expect(lines.last()).toHaveCSS("opacity", "1");
        await expect(lines.first()).toHaveCSS("opacity", "0");
      }
    }
    if (id === "cutout" || id === "upscale") {
      await slide.locator("img").evaluateAll(images => Promise.all(images.map(image => image.decode())));
      const range = slide.getByRole("slider");
      await range.press("ArrowRight");
      await expect(range).toHaveValue("51");
      if (id === "upscale") {
        await slide.getByText("Close-up").click();
        await expect(slide.getByText("Full photo")).toBeVisible();
      }
    }
    await next.click();
    await expect(group.locator("[data-playing]")).toHaveCount(0);
    expect(await page.evaluate(() => window.lastExample.paused)).toBe(true);
  }
  await expect(group.locator("article:visible h2")).toHaveText("Text to Speech");
  await next.press("ArrowLeft");
  await expect(group.locator("article:visible h2")).toHaveText("Image Upscaler");
});

test("@site swipe examples without taking over comparison drags", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const session = await page.context().newCDPSession(page);
  async function swipe(locator) {
    await locator.scrollIntoViewIfNeeded();
    const box = await locator.boundingBox();
    const point = x => [{ x: Math.round(box.x + box.width * x), y: Math.round(box.y + box.height / 2) }];
    await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: point(.5) });
    for (const x of [.4, .3, .15]) await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: point(x) });
    await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  }
  const title = page.locator(".outcomes article:visible h2");
  await swipe(page.locator(".scene:visible"));
  await expect(title).toHaveText("Speech to Text");
  await swipe(page.locator(".scene:visible"));
  await expect(title).toHaveText("Background Remover");
  const slider = page.getByRole("slider");
  await swipe(slider);
  await expect(slider).not.toHaveValue("50");
  await expect(title).toHaveText("Background Remover");
});
