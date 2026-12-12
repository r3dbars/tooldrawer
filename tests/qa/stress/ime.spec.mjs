import { test, expect } from "../fixture.mjs";

async function confirmCandidate(field, text, modifiers = {}) {
  await field.focus();
  await field.evaluate((el, { text, modifiers }) => {
    const composition = (type, data) =>
      el.dispatchEvent(new CompositionEvent(type, { bubbles: true, data }));
    composition("compositionstart", "");
    composition("compositionupdate", text);
    el.value = text;
    el.dispatchEvent(new InputEvent("input", {
      bubbles: true, inputType: "insertCompositionText", data: text, isComposing: true,
    }));
    el.dispatchEvent(new KeyboardEvent("keydown", {
      bubbles: true, cancelable: true, key: "Enter", code: "Enter", isComposing: true, ...modifiers,
    }));
    composition("compositionend", text);
    el.dispatchEvent(new KeyboardEvent("keyup", {
      bubbles: true, key: "Enter", code: "Enter", ...modifiers,
    }));
  }, { text, modifiers });
}

for (const [key, modifiers] of [["Enter", {}], ["Control+Enter", { ctrlKey: true }], ["Meta+Enter", { metaKey: true }], ["Escape", { key: "Escape" }], ["legacy", { isComposing: false, keyCode: 229, ctrlKey: true }]]) {
  test(`@voice @keyboard IME ${key} keeps Voice editing without submitting`, async ({ page }) => {
    await page.goto("/voice");
    await page.locator("#v-editBtn").click();
    const editor = page.locator("#v-editor");
    await confirmCandidate(editor, "Hello 世界", modifiers);
    expect(await page.locator("#v-playBtn").getAttribute("aria-label")).toBe("Play");
    await expect(editor).toBeFocused();
    await expect(editor).toHaveValue("Hello 世界");
    if (key !== "Enter" && key !== "legacy") {
      await editor.press(key);
      await expect(editor).toBeHidden({ timeout: 2000 });
    }
  });
}

test("@site @keyboard IME Enter confirms drawer search text without switching tools", async ({ page }) => {
  await page.goto("/voice");
  await page.locator("#toolSwitch").click();
  const search = page.locator("#drawerSearch");
  await confirmCandidate(search, "receipts");
  expect(new URL(page.url()).pathname).toBe("/voice");
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("receipts");
  await expect(page.locator('.dr-item[data-tool="spreadsheet"]')).toBeVisible();

  // Once composition has ended, a separate Enter should choose the result.
  await search.press("Enter");
  await expect(page).toHaveURL(/\/spreadsheet$/);
});
