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

  await expect(add).toBeVisible();
  await press("Tab"); // Home
  await press("Tab"); // Docs
  await press("Tab");
  await expect(add).toBeFocused();

  // Dismissing a shortcut-opened drawer should return to the original control.
  await press("Control+k");
  await checkWrap(page, search, drawer.locator("#drawerBrowse"));
  await press("Escape");
  await expect(drawer).toBeHidden();
  await expect(add).toBeFocused();

  for (const tool of ["transcribe", "spreadsheet"]) {
    await test.step("Switch to " + tool + " and open Add to chat", async () => {
      await press("Tab"); // All tools
      await press("Tab");
      await expect(switcher).toBeFocused();
      await press("Enter");
      await expect(switcher).toHaveAttribute("aria-expanded", "true");
      await expect(search).toBeFocused();
      if (tool === "transcribe") {
        await press("ArrowDown");
      } else {
        await page.keyboard.type("receipts");
      }
      await expect(drawer.locator("button.dr-item.kb")).toHaveAttribute("data-tool", tool);
      await press("Enter");
      await expect(page).toHaveURL(new RegExp("/" + tool + "$"));
      await expect(page.locator("main:visible")).toHaveAttribute("data-panel", tool);
      await expect(drawer).toBeHidden();
      await expect(switcher).toHaveAttribute("aria-expanded", "false");
      await expect(switcher).toBeFocused();

      await press("Shift+Tab");
      await press("Shift+Tab");
      await expect(add).toBeFocused();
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
      await checkWrap(page, close, modal.locator("#cliList button").last());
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
