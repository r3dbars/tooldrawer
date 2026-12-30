import { test, expect } from "./fixture.mjs";

// The Actions menu on /voice: Ctrl+Shift+K or the #td-actions button opens
// #td-commands, Escape returns focus, and "Edit text" runs the real button.
// Neither the menu nor the URL or storage ever carries the user's text.

const SECRET = "quiet lantern 7319";

test("@craft Actions has a full touch target on the smallest screen", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/voice");
  const actions = page.locator("#td-actions");
  await expect(actions).toBeVisible();
  const { width, height } = await actions.boundingBox();
  expect(Math.min(width, height)).toBeGreaterThanOrEqual(44);
  await actions.press("Enter");
  await expect(page.locator("#td-commands input")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(actions).toBeFocused();
});

test("@craft @keyboard Actions shows search focus in forced colors with reduced motion", async ({ page }) => {
  await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
  await page.goto("/voice");
  const actions = page.locator("#td-actions");
  const menu = page.locator("#td-commands");
  const search = menu.locator("input");
  await actions.press("Enter");
  await expect(search).toBeFocused();
  await expect(menu).toHaveCSS("animation-name", "none");
  await expect(search).toHaveCSS("outline-style", "solid");
  await expect(search).toHaveCSS("outline-width", "2px");
  await page.keyboard.press("Tab");
  await expect(menu.locator("[data-close]")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(search).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(actions).toBeFocused();
});

test("@craft actions menu opens by keyboard and Escape restores focus", async ({ page }) => {
  await page.goto("/voice");
  const menu = page.locator("#td-commands");
  const opener = page.locator("#v-editBtn");
  await opener.focus();

  await page.keyboard.press("Control+Shift+K");
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("searchbox").or(menu.locator("input")).first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(opener).toBeFocused();
});

test("@craft actions menu runs Edit text from a filtered list without leaking text", async ({ page }) => {
  await page.goto("/voice");
  const button = page.locator("#td-actions");
  const menu = page.locator("#td-commands");
  const editor = page.locator("#v-editor");

  await button.click();
  await expect(menu).toBeVisible();
  const search = menu.getByRole("searchbox").or(menu.locator("input")).first();
  await expect(search).toBeFocused();
  await search.fill("edit");
  const edit = menu
    .getByRole("button", { name: "Edit text" })
    .or(menu.getByRole("option", { name: "Edit text" }))
    .first();
  await expect(edit).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(menu).toBeHidden();
  await expect(editor).toBeVisible();
  await expect(editor).toBeFocused();

  await editor.fill(SECRET);
  await button.click();
  await expect(menu).toBeVisible();
  await expect(menu).not.toContainText(SECRET);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(button).toBeFocused();

  const leak = await page.evaluate((s) => {
    const stores = [localStorage, sessionStorage].flatMap((st) =>
      Object.keys(st).map((k) => k + st.getItem(k)),
    );
    return [location.href, document.title, ...stores].some((v) => v.includes(s));
  }, SECRET);
  expect(leak, "user text stays out of URL, title and storage").toBe(false);
});

test("@craft @transcribe keeps the tool switcher and sound with no duplicate navigation", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/transcribe");
  await expect(page.locator("#toolSwitch")).toBeVisible();
  await expect(page.locator("#sound")).toBeVisible();
  for (const id of ["allToolsLink", "toolSwitchKbd"])
    await expect(page.locator("#" + id)).toBeHidden();
  await page.locator("#toolSwitch").click();
  await expect(page.locator("#toolDrawer")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#toolDrawer")).toBeHidden();
});

test("@craft the file command opens a chooser only on explicit selection", async ({ page }) => {
  await page.goto("/cutout");
  await page.locator("#td-actions").click();
  const option = page.getByRole("option", { name: "Choose a photo" });
  await expect(option).toBeVisible();
  const chosen = page.waitForEvent("filechooser");
  await option.click();
  expect((await chosen).isMultiple()).toBe(false);
  await expect(page.locator("#td-commands")).toBeHidden();
});

test("@craft change voice focuses the current choice without changing the draft", async ({ page }) => {
  await page.goto("/voice");
  const draft = await page.locator("#v-reader").innerText();
  await page.locator("#td-actions").click();
  await page.getByRole("option", { name: "Change voice" }).click();
  await expect(page.locator('#v-keys [aria-checked="true"]')).toBeFocused();
  await expect(page.locator("#v-reader")).toHaveText(draft);
});

test.describe("Desktop Actions", () => {
  test.use({ hasTouch: false, viewport: { width: 1280, height: 800 } });

  test("@craft @keyboard selecting search text keeps the highlighted command", async ({ page }) => {
    await page.goto("/voice");
    await page.locator("#v-editBtn").press("Enter");
    const editor = page.locator("#v-editor");
    await editor.fill(SECRET);
    await page.keyboard.press("Control+Shift+K");
    const search = page.locator("#td-commands input");
    await search.fill("e");
    const selected = page.locator('#td-list [aria-selected="true"]');
    await expect(selected).toHaveText("Focus text field");
    // Home and End can scroll the page on macOS. Start each real key press
    // with a collapsed caret at the opposite end of the search text.
    for (const [at, extend] of [[1, "Shift+ArrowUp"], [0, "Shift+ArrowDown"]]) {
      await search.evaluate((input, pos) => input.setSelectionRange(pos, pos), at);
      await search.press(extend);
      expect(await search.evaluate(el => [el.selectionStart, el.selectionEnd])).toEqual([0, 1]);
      await expect(selected).toHaveText("Focus text field");
    }
    await page.keyboard.press("ArrowDown");
    await expect(selected).not.toHaveText("Focus text field");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Enter");
    await expect(editor).toBeFocused();
    await expect(editor).toHaveValue(SECRET);
  });

  test("@craft @keyboard composition leaves Actions alone and Escape from shortcuts returns to editing", async ({ page }) => {
    await page.goto("/voice");
    await page.locator("#v-editBtn").press("Enter");
    const editor = page.locator("#v-editor");
    await editor.fill(SECRET);
    const menu = page.locator("#td-commands");
    for (const ime of [{ isComposing: true }, { keyCode: 229 }]) {
      await editor.dispatchEvent("keydown", { key: "K", ctrlKey: true, shiftKey: true, ...ime });
      await expect(menu).toBeHidden();
    }
    await page.keyboard.press("Control+Shift+K");
    const search = menu.locator("input");
    await search.fill("finish");
    await search.dispatchEvent("keydown", { key: "Enter", isComposing: true });
    await search.dispatchEvent("keydown", { key: "Escape", keyCode: 229 });
    await expect(search).toBeFocused();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(menu.locator("summary")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(menu.locator("details")).toHaveJSProperty("open", true);
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(editor).toBeFocused();
    await expect(editor).toHaveValue(SECRET);
  });
});
