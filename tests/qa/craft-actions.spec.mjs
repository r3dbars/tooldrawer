import { test, expect } from "./fixture.mjs";

// The Actions menu on /voice: Ctrl+Shift+K or the #td-actions button opens
// #td-commands, Escape returns focus, and "Edit text" runs the real button.
// Neither the menu nor the URL or storage ever carries the user's text.

const SECRET = "quiet lantern 7319";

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

test("@craft @transcribe a real transcript offers useful next steps without a replacement sample", async ({
  page,
}) => {
  await page.goto("/transcribe#example");
  await page.locator("#tx-sampleBtn").click();
  const output = page.locator("#tx-output");
  await expect(output).toContainText(/podcast/i, { timeout: 120_000 });
  const draft = await output.innerText();
  await page.locator("#td-actions").click();
  const menu = page.locator("#td-commands");
  for (const name of ["Redact transcript", "Sort notes", "Open in Text to Speech"])
    await expect(menu.getByRole("option", { name })).toBeVisible();
  await expect(menu).not.toContainText(/sample|choose audio|send to chat/i);
  await expect(menu).not.toContainText(draft);
  await menu.getByRole("option", { name: "Open in Text to Speech" }).click();
  await expect(menu).toBeHidden();
  await expect(page.locator("#v-reader")).toHaveText(draft);
  await page.goBack();
  await expect(output).toBeVisible();
  await expect(output).toHaveText(draft);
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
