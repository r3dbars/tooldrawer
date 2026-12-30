import { test, expect } from "../fixture.mjs";

test.use({ viewport: { width: 1280, height: 900 }, hasTouch: false });

async function checkWrap(page, first, last) {
  await expect(first).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(last).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(first).toBeFocused();
}

test("@desktop @keyboard drawer and Add to chat trap and restore focus across tool changes", async ({ page }) => {
  await page.goto("/voice");
  const add = page.locator("#topbar [data-open-add]");
  const switcher = page.locator("#toolSwitch");
  const drawer = page.locator("#toolDrawer");
  const search = drawer.getByRole("searchbox");
  const modal = page.locator("#addModal");
  const copy = modal.locator('[data-copy="mcp"]');
  const press = key => page.keyboard.press(key);

  // Focused tools such as Speech to Text hide All tools, so step over it only where it shows.
  const allTools = page.locator("#allToolsLink");
  const tabToSwitcher = async () => {
    await press("Tab");
    if (await allTools.isVisible()) {
      await expect(allTools).toBeFocused();
      await press("Tab");
    }
    await expect(switcher).toBeFocused();
  };
  const shiftTabToAdd = async () => {
    await press("Shift+Tab");
    if (await allTools.isVisible()) {
      await expect(allTools).toBeFocused();
      await press("Shift+Tab");
    }
    await expect(add).toBeFocused();
  };

  await expect(add).toBeVisible();
  await press("Tab");
  await expect(page.locator("#td-skip")).toBeFocused();
  await press("Tab");
  await expect(page.locator("#topbar .tb-brand")).toBeFocused();
  await press("Tab");
  await expect(page.locator("#topbar .github")).toBeFocused();
  await press("Tab");
  await expect(page.locator("#topbar .feedback-link")).toBeFocused();
  await press("Tab");
  await expect(add).toBeFocused();

  // Dismissing a shortcut-opened drawer should return to the original control.
  await press("Control+k");
  await checkWrap(page, search, drawer.locator(".dr-item[tabindex='0']"));
  await press("Escape");
  await expect(drawer).toBeHidden();
  await expect(add).toBeFocused();

  for (const tool of ["transcribe", "upscale"]) {
    await test.step("Switch to " + tool + " and open Add to chat", async () => {
      await tabToSwitcher();
      await press("Enter");
      await expect(switcher).toHaveAttribute("aria-expanded", "true");
      await expect(search).toBeFocused();
      if (tool === "transcribe") {
        await press("ArrowDown");
      } else {
        await page.keyboard.type("upscale");
      }
      await expect(drawer.locator("button.dr-item.kb")).toHaveAttribute("data-tool", tool);
      await press("Enter");
      await expect(page).toHaveURL(new RegExp("/" + tool + "$"));
      await expect(page.locator("main:visible")).toHaveAttribute("data-panel", tool);
      await expect(drawer).toBeHidden();
      await expect(switcher).toHaveAttribute("aria-expanded", "false");
      await expect(switcher).toBeFocused();

      await shiftTabToAdd();
      await press("Space");
      await expect(copy).toBeFocused();
      await press("Shift+Tab");
      await expect(modal.locator("#mcpUrlText")).toBeFocused();
      await press("Shift+Tab");
      const close = modal.locator("[data-close-add]");
      const advanced = modal.locator("summary");
      await checkWrap(page, close, advanced);
      await press("Shift+Tab");
      await press("Enter");
      await expect(modal.locator("#cliList")).toBeVisible();
      await close.focus();
      await expect(modal.locator("#cliList button").last()).toBeVisible();
      // The open Coding agents section ends the dialog, so focus wraps from its last control.
      await checkWrap(page, close, modal.locator("details[open]").locator("a[href], button").last());
      await advanced.press("Enter");
      await close.focus();
      await press("Control+k");
      await expect(drawer).toBeHidden();
      await expect(modal.locator("[data-close-add]")).toBeFocused();
      await press(tool === "transcribe" ? "Escape" : "Enter");
      await expect(modal).toBeHidden();
      await expect(add).toBeFocused();
    });
  }
});

test("@desktop @keyboard @voice a voice reached by keyboard stays clear of the Play row on a short window", async ({ page }) => {
  await page.setViewportSize({ width: 951, height: 555 });
  await page.goto("/voice");
  await page.locator(".voices summary").focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  const voices = page.locator("#v-keys .key");
  const row = page.locator('[data-panel="voice"] .transport');
  for (let i = 0; i < await voices.count(); i++) {
    if (i) await page.keyboard.press("ArrowRight");
    await expect(voices.nth(i)).toBeFocused();
    await expect.poll(async () => {
      const voice = await voices.nth(i).boundingBox(), play = await row.boundingBox();
      return voice.y >= 0 && voice.y + voice.height <= play.y;
    }, String(i)).toBe(true);
  }
});

for (const [width, height] of [[951, 555], [960, 600]]) {
  test(`@desktop @voice mouse can reach the open voice picker and playback at ${width}x${height}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height });
    await page.goto("/voice");
    const main = page.locator('main[data-panel="voice"]');
    await main.locator("#v-editBtn").click();
    await main.locator("#v-editor").fill("Read the note by the window.");
    await main.locator("#v-editor").press("Escape");
    await main.locator(".voices summary").click();
    await expect(main.locator(".voices")).toHaveJSProperty("open", true);
    await page.evaluate(() => document.fonts.ready);
    await main.locator(".voices").evaluate(el => Promise.all(
      el.getAnimations({ subtree: true }).filter(a => "transitionProperty" in a).map(a => a.finished.catch(() => {}))
    ));
    const list = main.locator("#v-keys");
    const count = await list.locator(".voice-row button").count();
    expect(count).toBeGreaterThan(0);
    const reached = new Set();
    for (const fraction of [0, 0.5, 1]) {
      const result = await main.evaluate(async (panel, fraction) => {
        const list = panel.querySelector("#v-keys");
        window.scrollTo(0, 0);
        list.scrollTop = Math.floor((list.scrollHeight - list.clientHeight) * fraction);
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const clip = list.getBoundingClientRect();
        const keys = [...list.querySelectorAll(".voice-row button")];
        const hits = [], misses = [];
        for (const key of [...keys, ...panel.querySelectorAll(".transport button, .voices summary, #v-editBtn, #v-examples")]) {
          const box = key.getBoundingClientRect();
          const x = box.x + box.width / 2, y = box.y + box.height / 2;
          // Rows outside the list's scroll window must be reached at another position.
          if (list.contains(key) && (y < clip.top || y >= clip.bottom)) continue;
          if (!box.width || !box.height || !key.contains(document.elementFromPoint(x, y))) {
            misses.push(key.id || key.getAttribute("aria-label") || key.tagName);
          } else if (list.contains(key)) hits.push(keys.indexOf(key));
        }
        return { hits, misses, gap: panel.querySelector(".transport").getBoundingClientRect().top - clip.bottom };
      }, fraction);
      await info.attach("picker-" + fraction + ".png", { body: await page.screenshot(), contentType: "image/png" });
      expect.soft(result.gap, "playback clears the whole list").toBeGreaterThanOrEqual(0);
      expect.soft(result.misses, "scroll fraction " + fraction).toEqual([]);
      for (const index of result.hits) reached.add(index);
    }
    expect(reached.size, "every voice and preview button").toBe(count);
  });
}
