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
  page.setDefaultTimeout(6000);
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
    assert.ok(await pick("main").evaluate((el) => el.scrollWidth === el.clientWidth));
    await expect(pick(".connect")).toBeInViewport();
    await expect(pick(".question").first()).toHaveText(await pick(".question").last().textContent());
    await click(".opening .file");
    await expect(pick("dialog")).toContainText("Freshly squeezed");
    await page.keyboard.press("Escape");
    await click(".bridge");
    await expect(pick(".bridge")).toHaveClass(/on/);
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
    await click(".compare");
    await expect(pick(".checker")).toHaveAttribute("aria-pressed", "true");
    await click(".checker");
    await checkDownload("#download-lemon", "lemon.png");
    await pick("#reveal").fill("27");
    await expect(pick("#reveal")).toHaveAttribute("aria-valuetext", "27% photo");
    await click(".outline");
    await expect(pick("#reveal")).toHaveValue("0");
    await checkDownload("#download-boot", "coloring-page.png");
    await click("footer .add");
    await expect(pick("code")).toHaveText(HOSTED_MCP_URL);
    await click("[data-host=claude]");
    await expect(pick("#setup a")).toHaveAttribute("href", CLAUDE_CONNECTORS_URL);
    await click("[data-host=codex]");
    await expect(pick("code")).toHaveText(CLI_COMMANDS.find((x) => x.id === "codex").cmd);
    await expect(pick("#setup a")).toBeHidden();
    await click(".close");
    await click(".restart");
    await expect(pick(".opening .question")).toBeInViewport();
    await expect(pick(".bridge")).not.toHaveClass(/on/);
    if (reduced) assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
    assert.deepEqual(errors, []);
    console.log("PASS", browser.browserType().name(), width, height, { reduced, embedded });
  } finally {
    await page.close();
  }
}
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch(engine === chromium ? { channel: "chrome" } : {});
  try {
    for (const args of [
      [390, 844, false, false],
      [320, 568, true, false],
      [728, 716, false, true],
      [1280, 850, false, false],
    ])
      await exercise(browser, ...args);
  } finally {
    await browser.close();
  }
}
