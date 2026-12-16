import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { test, expect } from "./fixture.mjs";
import { HOSTED_MCP_URL, CLAUDE_CONNECTORS_URL, CHATGPT_PLUGINS_URL } from "../../src/connectors.js";

test.use({ reducedMotion: "reduce" });

// These checks exercise the actual panel and setup controls, without running inference.
test.beforeEach(async ({ page }) => {
  await page.route(/https:\/\/(models\.tooldrawer\.app|huggingface\.co)\//, route => route.abort());
});

test("@site @desktop In Chat places an editable speech example beside the introduction", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  const chat = page.locator('.chat[data-tool="voice"]');
  await expect(chat).toBeInViewport();
  const heading = await page.getByRole("heading", { level: 1 }).boundingBox();
  expect((await chat.boundingBox()).x).toBeGreaterThanOrEqual(heading.x + heading.width);
  const panel = chat.frameLocator("iframe");
  await expect(panel.locator("#v-playBtn")).toBeEnabled();
  await expect(panel.locator("#v-reader")).toHaveText(/\S+/);
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Choose a file to try" }).click();
  const script = "My synthetic script for the green train.";
  await (await chooser).setFiles({ name: "local.txt", mimeType: "text/plain", buffer: Buffer.from(script) });
  await expect(panel.locator("#v-reader")).toHaveText(script);
  await panel.locator("#v-reader").click();
  await expect(panel.locator("#v-editor")).toHaveValue(script);
});

test("@site @mobile reduced motion keeps chat examples and setup usable on a narrow phone", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/");
  const voice = page.locator('.chat[data-tool="voice"]');
  const heading = await page.getByRole("heading", { level: 1 }).boundingBox();
  expect((await voice.boundingBox()).y).toBeGreaterThanOrEqual(heading.y + heading.height);
  for (const tool of ["voice", "transcribe"]) {
    const chat = page.locator('.chat[data-tool="' + tool + '"]');
    await chat.scrollIntoViewIfNeeded();
    const frame = chat.locator("iframe");
    await expect(frame).toHaveCSS("opacity", "1");
    await expect(frame.contentFrame().locator('main[data-panel="' + tool + '"]')).toBeVisible();
    await expect(chat.locator("canvas.poof")).toHaveCount(0);
    const box = await frame.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(361);
  }
  await page.locator("header.top").getByRole("link", { name: "Add to your AI" }).click();
  await expect(page.locator("#add")).toBeInViewport();
  await expect(page.getByRole("tab", { name: "ChatGPT" })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(361);
});

test("@site @connect setup deep link, keyboard tabs and clipboard use the hosted connector", async ({ page }) => {
  await page.goto("/#add-claude");
  const guide = page.locator("td-add-to-ai");
  const claude = guide.getByRole("tab", { name: "Claude" });
  await expect(claude).toHaveAttribute("aria-selected", "true");
  await expect(guide.getByRole("link", { name: "Add to Claude" })).toHaveAttribute("href", CLAUDE_CONNECTORS_URL);
  await claude.press("Home");
  await expect(guide.getByRole("tab", { name: "ChatGPT" })).toBeFocused();
  await expect(guide.getByRole("link", { name: "Open ChatGPT" })).toHaveAttribute("href", CHATGPT_PLUGINS_URL);
  await guide.getByRole("button", { name: "Copy URL", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.copied)).toBe(HOSTED_MCP_URL);
  await guide.getByRole("tab", { name: "ChatGPT" }).press("End");
  await expect(guide.getByRole("tabpanel")).toHaveCount(1);
  await expect(guide.getByRole("tabpanel")).toContainText("codex mcp add tooldrawer --url " + HOSTED_MCP_URL);
});

test("@site @motion blue tile plays once, lands on the header and can be replayed or skipped", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const canvas = page.locator("canvas.td-opening");
  const brand = page.getByRole("button", { name: "Replay the ToolDrawer opening" });
  await expect(canvas).toBeVisible();
  // Check real painted pixels, not just the presence of the player's canvas.
  await expect.poll(() => canvas.evaluate(el => {
    const data = el.getContext("2d").getImageData(0, 0, el.width, el.height).data;
    let blue = 0, orange = 0;
    for (let i = 0; i < data.length; i += 32) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      if (b > 170 && r < 140 && g < 95) blue++;
      if (r > 190 && g > 40 && g < 145 && b < 90) orange++;
    }
    return blue > 100 && orange > 10;
  })).toBe(true);
  await expect(canvas).toHaveCount(0);
  await expect(brand.locator("svg")).toBeVisible();
  await expect(brand.locator(".atelier-name > span")).toHaveCSS("clip-path", "none");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-opening", "done");
  await expect(canvas).toHaveCount(0);
  await brand.click();
  await expect(canvas).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(canvas).toHaveCount(0, { timeout: 1000 });
  await page.reload();
  await brand.click();
  await expect(canvas).toBeVisible();
  await page.mouse.click(75, 280);
  await expect(canvas).toHaveCount(0, { timeout: 1000 });
});

test("@site @mobile scrolling through all five chat panels leaves inference idle until a sample tap", async ({ page }) => {
  const transfers = [];
  page.on("request", req => {
    if (req.method() === "GET" && /^(models\.tooldrawer\.app|huggingface\.co)$/.test(new URL(req.url()).hostname))
      transfers.push(req.url());
  });
  await page.goto("/");
  await expect(page.locator("canvas.td-opening")).toHaveCount(0);
  await expect(page.locator(".chat.moment")).toHaveCount(5);
  for (const tool of ["voice", "transcribe", "clean-audio", "cutout", "upscale"]) {
    const chat = page.locator('.chat[data-tool="' + tool + '"]');
    await chat.locator(".bubble").scrollIntoViewIfNeeded();
    await expect(chat.locator("iframe")).toHaveCSS("opacity", "1");
    await expect(chat.frameLocator("iframe").locator("main[data-panel=" + tool + "]")).toBeVisible();
  }
  expect(transfers).toEqual([]);

  // Capture the real handoff before the panel starts its expensive inference job.
  const upscale = page.locator('.chat[data-tool="upscale"]');
  const input = upscale.frameLocator("iframe").locator('main[data-panel="upscale"] input[type=file]').first();
  await input.evaluate(el => {
    for (const event of ["input", "change"]) {
      window.addEventListener(event, e => {
        if (e.target !== el) return;
        e.stopImmediatePropagation();
        if (event === "change") window.sampleFile = el.files[0];
      }, { capture: true });
    }
  });
  await upscale.getByRole("button", { name: /Try sample/i }).tap();
  const expected = createHash("sha256").update(await readFile("public/examples/butterfly.png")).digest("hex");
  await expect.poll(() => input.evaluate(async () => {
    if (!window.sampleFile) return null;
    const hash = await crypto.subtle.digest("SHA-256", await window.sampleFile.arrayBuffer());
    return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
  })).toBe(expected);
});
