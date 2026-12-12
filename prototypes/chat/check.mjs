import assert from "node:assert/strict";
import { chromium, webkit, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { HOSTED_MCP_URL, CLAUDE_CONNECTORS_URL, CLI_COMMANDS } from "../../src/connectors.js";
import "./build.mjs";

async function exercise(browser, width, height, reduced, embedded) {
  const page = await browser.newPage({
    viewport: { width, height },
    hasTouch: width < 500,
    reducedMotion: reduced ? "reduce" : "no-preference",
  });
  page.setDefaultTimeout(8500);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    if (/^https?:/.test(r.url())) errors.push(r.url());
  });
  const path = new URL("../../dist/ToolDrawer-chat" + (embedded ? "-inline" : "") + ".html", import.meta.url);
  const pick = (s) => page.locator(s);
  const click = (s) => (width < 500 ? pick(s).tap() : pick(s).click());
  async function checkDownload(id, file) {
    const [download] = await Promise.all([page.waitForEvent("download"), click(id)]);
    assert.equal(download.suggestedFilename(), file);
    const data = await readFile(await download.path());
    assert.ok(data.length > 10000);
    if (file.endsWith(".png")) {
      assert.equal(data.toString("hex", 0, 8), "89504e470d0a1a0a");
      if (file === "lemon.png") assert.equal(data[25], 6);
    }
  }
  try {
    await page.goto(path.href);
    await page.evaluate(() => document.fonts.ready);
    if (width === 390) {
      await click("#sound");
      await expect(pick("#sound")).toHaveAttribute("aria-pressed", "true");
    }
    if (!reduced) {
      await expect(pick(".opening .type")).toHaveClass(/typing/);
      await expect(pick(".opening .answer")).not.toBeVisible();
      await expect(pick(".thinking")).toBeVisible();
      await expect(pick(".opening .answer")).toBeVisible();
    }
    await expect(pick(".bridge")).toBeVisible();
    await expect(pick(".note")).toHaveCount(0);
    assert.ok(await pick("header .add").evaluate((el) => el.getBoundingClientRect().height < 52));
    for (const theme of ["ink", "spruce", "blue", "violet"]) {
      await click("#colors");
      assert.ok(await pick("#palette").evaluate((el) => el.getBoundingClientRect().top < 110));
      await click('#palette [data-theme="' + theme + '"]');
      await expect(pick(".stage")).toHaveAttribute("data-theme", theme);
    }
    assert.ok(await pick("main").evaluate((el) => el.scrollWidth === el.clientWidth));
    await expect(pick(".connect")).toBeInViewport();
    await expect(pick(".question").first()).toHaveText(await pick(".question").last().textContent());
    await click(".opening .file");
    await expect(pick("dialog")).toContainText("Freshly squeezed");
    await page.keyboard.press("Escape");
    if (width === 728) {
      await pick("main").evaluate((el) => (el.scrollTop = 150));
      await expect(pick(".connect b")).toHaveText("ToolDrawer connected");
    }
    await click(".bridge");
    await expect(pick(".bridge")).toHaveClass(/lit/);
    await expect(pick(".connect b")).toHaveText("ToolDrawer connected");
    await expect(pick(".bridge")).toHaveClass(/on/);
    if (width === 390) {
      await expect(pick(".sparks i")).toHaveCount(18);
      await click("#sound");
      await expect(pick("#sound")).toHaveAttribute("aria-pressed", "false");
    }
    await expect(pick("#voice")).toBeInViewport();
    await pick("#voice").evaluate((e) => e.scrollIntoView({ block: "start" }));
    await expect(pick("#play")).toBeInViewport();
    await click("#play");
    await page.waitForFunction(() => document.querySelector("audio").currentTime > 0.1);
    await click(".voices button:last-child");
    await page.waitForFunction(() => document.querySelectorAll("audio")[1].currentTime > 0.1);
    await click("#play");
    await expect(pick("#play")).toHaveAttribute("aria-label", "Play voiceover");
    await checkDownload("#download-audio", "lemonade-george.mp3");
    await pick("#lemon .answer").evaluate((el) => el.scrollIntoView({ block: "center" }));
    await expect(pick("#lemon .answer")).toHaveClass(/shown/);
    await expect(pick("#lemon .loading")).toBeHidden();
    await click(".compare");
    await expect(pick(".checker")).toHaveAttribute("aria-pressed", "true");
    await click(".checker");
    await checkDownload("#download-lemon", "lemon.png");
    await pick("#receipts .answer").evaluate((el) => el.scrollIntoView({ block: "center" }));
    await expect(pick("#receipts .answer")).toHaveClass(/shown/);
    await expect(pick("#receipts .loading")).toBeHidden({ timeout: 5000 });
    await expect(pick("#sum")).toHaveText("$24.75");
    const first = pick("tbody input").first();
    await first.fill("-8");
    await expect(pick(".csv")).not.toHaveAttribute("href", /.+/);
    await first.fill("10.50");
    await expect(pick("#sum")).toHaveText("$22.75");
    const [sheet] = await Promise.all([page.waitForEvent("download"), click(".csv")]);
    assert.equal(sheet.suggestedFilename(), "lemonade.csv");
    const data = await readFile(await sheet.path(), "utf8");
    assert.match(data, /Sun Grove.*10\.50/);
    assert.equal(data.trim().split("\n").length, 4);
    await click(".learn");
    await expect(pick("#how h3").first()).toBeInViewport();
    await expect(pick("#how h3")).toHaveCount(11);
    await expect(pick("#how")).toContainText("Model Context Protocol");
    await expect(pick("#how")).toContainText("92 MB");
    await expect(pick("#how")).toContainText("open weights");
    await expect(pick("#how a[href='https://example.com/voice-cloning']")).toHaveText("a voice cloning service");
    await expect(pick("#how a[href='https://tooldrawer.app/voice']")).toHaveText("Open Voice in your browser");
    await click(".setup-link");
    await expect(pick("dialog")).toBeVisible();
    await click(".close");
    await click("#sample");
    await expect(pick("#sample")).toHaveAttribute("aria-label", "Pause lemonade ad");
    await click("#sample");
    await expect(pick("#sample")).toHaveAttribute("aria-label", "Play lemonade ad");
    // Check both the successful clipboard path and the no-permission fallback without touching a real clipboard.
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: async (text) => {
            if (window.copied) throw new Error("Clipboard unavailable");
            window.copied = text;
          },
        },
      });
    });
    await click(".requests button:first-child");
    assert.equal(await page.evaluate(() => window.copied), await pick(".requests button").first().textContent());
    await click(".requests button:last-child");
    assert.equal(
      await page.evaluate(() => String(getSelection())),
      await pick(".requests button").last().textContent(),
    );
    await expect(pick("#how")).toContainText("ToolDrawer is free.");
    await pick(".finish").evaluate((el) => el.scrollIntoView());
    await expect(pick(".finish .add")).toBeInViewport();
    await click("footer .add");
    await expect(pick("code")).toHaveText(HOSTED_MCP_URL);
    await click("[data-host=claude]");
    await expect(pick("#setup a")).toHaveAttribute("href", CLAUDE_CONNECTORS_URL);
    await click("[data-host=codex]");
    await expect(pick("code")).toHaveText(CLI_COMMANDS.find((x) => x.id === "codex").cmd);
    await expect(pick("#setup a")).toBeHidden();
    await click(".close");
    await click(".restart");
    await expect(pick("#sum")).toHaveText("$24.75");
    await expect(pick(".opening .question")).toBeInViewport();
    await expect(pick(".bridge")).not.toHaveClass(/on/);
    if (reduced) assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
    if (embedded) {
      await page.goto(new URL("../../dist/ToolDrawer-how-inline.html", import.meta.url).href);
      await expect(pick("#how h3").first()).toBeInViewport();
      assert.ok(await pick("main").evaluate((el) => el.scrollWidth === el.clientWidth));
    }
    assert.deepEqual(errors, []);
    console.log("PASS", browser.browserType().name(), width, height, { reduced, embedded });
  } finally {
    await page.close();
  }
}
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch(engine === chromium ? { channel: "chrome" } : {});
  try {
    await Promise.all(
      [
        [390, 844, false, false],
        [320, 568, true, false],
        [728, 716, false, true],
        [1280, 850, false, false],
      ].map((args) => exercise(browser, ...args)),
    );
  } finally {
    await browser.close();
  }
}
