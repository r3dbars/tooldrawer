import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { test, expect } from "./fixture.mjs";

// Keep the gallery out of the public asset tree, even while running QA.
test.beforeAll(() => execFileSync("bun", ["scripts/components.mjs", "--qa"]));
test.beforeEach(async ({ page }) => {
  for (const asset of ["components.html", "gallery.js", "gallery.css"]) {
    await page.route("**/" + asset, route => route.fulfill({ path: "dist/component-qa/" + asset }));
  }
  await page.goto("/components.html");
  await expect(page.locator("#demo-playBtn")).toBeEnabled();
});

test("@components stable targets, keyboard, cancelled press and compact layout", async ({ page }) => {
  for (const width of [320, 390, 1040]) {
    await page.setViewportSize({ width, height: 740 });
    await page.locator("#theme").click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    expect(await page.locator(".sample button:visible").evaluateAll(buttons =>
      buttons.filter(b => b.offsetWidth < 44 || b.offsetHeight < 44).map(b => b.id))).toEqual([]);
  }
  await page.locator("#compact").click();
  await expect(page.locator("#playback .sample")).toHaveCSS("width", "352px");
  await page.locator("#toolSwitch").click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  const primary = page.locator("#custom [data-key=primary]");
  await primary.scrollIntoViewIfNeeded();
  await primary.hover();
  await page.mouse.down();
  await expect(primary).toHaveAttribute("data-down", "");
  await page.mouse.move(5, 5);
  await page.mouse.up();
  await expect(primary).not.toHaveAttribute("data-down", "");
  await expect(page.locator("#keyState")).toHaveText("Ready");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await primary.focus();
  await page.keyboard.down("Space");
  await expect(primary).toHaveAttribute("data-down", "");
  await expect(primary.locator(".cap")).toHaveCSS("transform", "none");
  await page.keyboard.up("Space");
  await expect(page.locator("#keyState")).toHaveText("Primary pressed");
  await expect(primary).not.toHaveAttribute("data-down", "");
});

test("@components play, seek, change speed, export original audio and review a file", async ({ page }) => {
  const play = page.locator("#demo-playBtn");
  await play.click();
  await expect(play).toHaveAccessibleName("Pause");
  await page.locator("#demo-speed").click();
  await expect(page.locator("#sample-original")).toHaveJSProperty("playbackRate", 1.25);
  await page.locator("#sample-listen input").press("ArrowRight");
  await expect.poll(() => page.locator("#sample-original").evaluate(el => el.currentTime)).toBeGreaterThan(4);
  const download = page.waitForEvent("download");
  await page.locator("#demo-wavBtn").click();
  expect(await readFile(await (await download).path())).toEqual(await readFile("public/examples/jfk.wav"));
  await page.locator("#file").setInputFiles("public/examples/jfk.wav");
  await page.locator("#take-play").click();
  await expect(play).toHaveAccessibleName("Play");
  await expect(page.locator("#take-play")).toHaveAccessibleName("Pause recording");
  await page.locator("#remove").click();
  await expect(page.locator("#take-original")).not.toHaveAttribute("src");
});

test("@components record a take with the simulated microphone, stop and replay", async ({ page, context }) => {
  await context.grantPermissions(["microphone"]);
  const record = page.locator("#take-recBtn");
  await record.click();
  await expect(page.locator("#take-formats")).toHaveText(/Recording 0:0[1-9]/);
  await record.click();
  await page.locator("#take-play").click();
  await expect(page.locator("#take-play")).toHaveAccessibleName("Pause recording");
});

test("@components cancel, retry, recover, discard and handle empty output", async ({ page }) => {
  await page.locator("#run").click();
  await expect(page.getByRole("progressbar")).toBeVisible();
  await page.locator("#job-cancel").click();
  await expect(page.locator("#job-recovery")).toBeVisible();
  await page.locator("#job-retry").click();
  await expect(page.locator("#job")).toHaveText("Transcript ready");
  await page.locator("#interrupt").click();
  await page.locator("#job-discard").click();
  await expect(page.locator("#job")).toHaveText("Recording discarded");
  await page.locator("#empty").click();
  await expect(page.locator("#job")).toContainText("No speech found");
});

test("@components copy and download the current text, skip empty exports", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const text = "Café & tea\n<complete>";
  await page.locator("#text").fill(text);
  await page.locator("#demo-copyBtn").click();
  await expect(page.locator("#exportStatus")).toHaveText("Copied");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(text);
  const download = page.waitForEvent("download");
  await page.locator("#demo-txtBtn").click();
  expect(await readFile(await (await download).path(), "utf8")).toBe(text + "\n");
  await page.locator("#text").fill(" ");
  await expect(page.locator("#demo-txtBtn")).toBeDisabled();
  await expect(page.locator("#demo-copyBtn")).toBeDisabled();
});
