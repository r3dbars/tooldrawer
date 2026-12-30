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
  // Measure the scroll container. Clipped rows can extend beyond its visible edge.
  await expect.poll(async () => {
    const picker = await page.locator("#v-keys").boundingBox();
    return picker.y + picker.height - (await row.boundingBox()).y;
  }).toBeLessThanOrEqual(1);
  for (let i = 0; i < await voices.count(); i++) {
    if (i) await page.keyboard.press("ArrowRight");
    await expect(voices.nth(i)).toBeFocused();
    await expect.poll(async () => {
      const voice = await voices.nth(i).boundingBox(), play = await row.boundingBox();
      return voice.y >= 0 && voice.y + voice.height <= play.y;
    }, String(i)).toBe(true);
  }
});
