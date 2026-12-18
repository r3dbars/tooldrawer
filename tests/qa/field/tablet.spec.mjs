import { readFile } from "node:fs/promises";
import { test, expect, wav } from "../fixture.mjs";

const portrait = { width: 820, height: 1180 };
const landscape = { width: 1180, height: 820 };
const split = { width: 507, height: 820 };

async function checkWidth(page, selector) {
  for (const element of [page.locator("html"), page.locator(selector)]) {
    await expect.poll(() => element.evaluate(el => el.scrollWidth - el.clientWidth),
      { message: "Horizontal overflow in " + element }).toBeLessThanOrEqual(1);
  }
}

async function tabTo(page, button) {
  await expect(button).toBeEnabled();
  for (let i = 0; i < 32; i++) {
    await page.keyboard.press("Tab");
    if (await button.evaluate(el => el === document.activeElement)) break;
  }
  await expect(button).toBeFocused();
  await expect(button).toBeInViewport({ ratio: 0.99 });
  await expect(button).toHaveJSProperty("disabled", false);
  expect(await button.evaluate(el => {
    const r = el.getBoundingClientRect();
    return el.matches(":focus-visible") && el.contains(document.elementFromPoint(
      r.x + r.width / 2, r.y + r.height / 2));
  })).toBe(true);
}

test("@tablet @voice @keyboard split view with large type reaches Play and saves WAV by keyboard", async ({ page }) => {
  await page.setViewportSize(split);
  await page.addInitScript(() => localStorage.setItem("tooldrawer:voice-model", "small"));
  const text = "A silver train crosses the river on a bright spring morning.";
  await page.goto("/voice?text=" + encodeURIComponent(text));
  await expect(page.locator("#v-reader")).toHaveText(text);
  // Simulate a large-text user stylesheet, including controls with fixed pixel sizes.
  await page.addStyleTag({ content: `
    #v-reader, #v-editor { font-size: 24px !important }
    .transport button, .transport select, .transport .time, .voices summary { font-size: 18px !important }
  ` });
  await expect(page.locator("#v-reader")).toHaveCSS("font-size", "24px");
  await checkWidth(page, ".transport");
  const play = page.locator("#v-playBtn");
  await expect(play).toHaveAccessibleName("Play");
  await tabTo(page, play);
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => {
    const error = document.querySelector("#v-err");
    if (!error.hidden) throw Error(error.innerText);
    return player.src.startsWith("blob:") && !player.paused && player.currentTime > 0.05;
  }, null, { timeout: 120_000 });
  const duration = await page.evaluate(() => player.duration);
  const save = page.locator("#v-wavBtn");
  await expect(save).toHaveAccessibleName(/Save|Export WAV/i);
  await tabTo(page, save);
  const pending = page.waitForEvent("download", { timeout: 10_000 });
  await page.keyboard.press("Enter");
  const file = await pending;
  expect(file.suggestedFilename()).toMatch(/\.wav$/i);
  expect(wav(await readFile(await file.path()))).toBeCloseTo(duration, 2);
  await checkWidth(page, ".transport");
});

test("@tablet @voice long text survives rotation and split view with the tool drawer open", async ({ page }) => {
  await page.setViewportSize(portrait);
  await page.goto("/voice");
  const editor = page.locator("#v-editor");
  const reader = page.locator("#v-reader");
  const text = "The orchard has twelve rows of pear trees. ".repeat(80) + "x".repeat(180) + " The end.";
  await page.locator("#v-editBtn").tap();
  await editor.fill(text);
  await page.setViewportSize(landscape);
  await expect(editor).toHaveValue(text);
  await checkWidth(page, "#v-editor");
  await editor.press("Escape");
  await expect(reader).toHaveText(text);
  const switcher = page.locator("#toolSwitch");
  await switcher.tap();
  const search = page.locator("#drawerSearch");
  await search.fill("transcribe");
  for (const size of [portrait, split, landscape]) {
    await page.setViewportSize(size);
    await expect(switcher).toHaveAttribute("aria-expanded", "true");
    await expect(search).toHaveValue("transcribe");
    await expect(search).toBeFocused();
    await expect(search).toBeInViewport({ ratio: 0.99 });
    await expect(page.locator('.dr-item[data-tool="transcribe"]')).toBeInViewport({ ratio: 0.99 });
    await checkWidth(page, "#drawerSheet");
  }
  await page.keyboard.press("Escape");
  await expect(page.locator("#toolDrawer")).toBeHidden();
  await expect(switcher).toBeFocused();
  await page.setViewportSize(split);
  await expect(reader).toHaveText(text);
  await checkWidth(page, "#v-reader");
  await reader.locator(".sent").last().tap();
  await expect(editor).toHaveValue(text);
});

test("@tablet @keyboard drawer opening frame respects immediate search focus and dismissal", async ({ page }) => {
  await page.setViewportSize(split);
  await page.goto("/voice");
  const search = page.locator("#drawerSearch");
  const drawer = page.locator("#toolDrawer");
  // Deliver the next action before the deferred opening callback runs.
  await page.evaluate(() => {
    document.querySelector("#toolSwitch").click();
    document.querySelector("#drawerSearch").focus();
  });
  await expect(drawer).toHaveClass(/\bopen\b/);
  expect.soft(await search.evaluate(el => el === document.activeElement)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await page.evaluate(async () => {
    const switcher = document.querySelector("#toolSwitch");
    switcher.click();
    switcher.click();
    await new Promise(requestAnimationFrame);
  });
  await expect(drawer).toBeHidden();
  await expect(drawer).not.toHaveClass(/\bopen\b/, { timeout: 500 });
});
