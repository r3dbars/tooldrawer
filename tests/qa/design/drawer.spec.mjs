import { test, expect } from "../fixture.mjs";

test.use({ viewport: { width: 1280, height: 900 }, hasTouch: false });

async function openDrawer(page) {
  await page.goto("/voice");
  const switcher = page.locator("#toolSwitch");
  await switcher.press("Enter");
  const drawer = page.getByRole("dialog", { name: "Tool drawer" });
  const search = drawer.getByRole("searchbox");
  await expect(search).toBeFocused();
  return { drawer, search, switcher };
}

test("@desktop @keyboard arrows keep search focused and Enter opens the highlighted match", async ({ page }) => {
  const { drawer, search } = await openDrawer(page);
  const image = drawer.locator('button[data-tool="voice"] img');
  await expect(image).toHaveAttribute("src", "/art/flat/voice.svg");
  await expect.poll(() => image.evaluate(el => el.naturalWidth)).toBe(180);
  const selected = drawer.locator("button[data-tool].kb");
  // The shared site search ranks a title that starts with the query first, as
  // the homepage and /tools do: "Speech to Text" before "Text to Speech".
  await search.fill("speech");
  await expect(selected).toHaveAttribute("data-tool", "transcribe");

  for (const [key, tool] of [["ArrowDown", "voice"], ["ArrowUp", "transcribe"], ["ArrowUp", "transcribe"], ["ArrowDown", "voice"], ["ArrowUp", "transcribe"]]) {
    await page.keyboard.press(key);
    await expect(selected).toHaveAttribute("data-tool", tool);
    await expect(drawer.locator('button[data-tool][tabindex="0"]')).toHaveCount(1);
    await expect(drawer.getByRole("status")).toHaveText(new RegExp("^" + (tool === "voice" ? "Text to Speech" : "Speech to Text") + ", \\d+ of \\d+$", "i"));
    await expect(search).toBeFocused();
    await expect(search).toHaveValue("speech");
  }

  await page.keyboard.press("Enter");
  await expect(drawer).toBeHidden();
  await expect(page).toHaveURL(/\/transcribe$/);
  await expect(page.locator('main[data-panel="transcribe"]')).toBeVisible();
});

test("@desktop @keyboard Escape cancels a pending selection and restores focus to the switcher", async ({ page }) => {
  const { drawer, search, switcher } = await openDrawer(page);
  await search.fill("moonshine");
  await expect(drawer.locator('button[data-tool="transcribe"]')).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(switcher).toBeFocused();
  await expect(page).toHaveURL(/\/voice$/);
});

test("@desktop @keyboard empty results ignore Enter and Show all tools restores a usable search", async ({ page }) => {
  const { drawer, search } = await openDrawer(page);
  const reset = drawer.getByRole("button", { name: "Show all tools" });
  await search.fill("no-such-tool-8247");
  await expect(drawer.locator("button[data-tool]")).toHaveCount(0);
  await expect(reset).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(search).toBeFocused();
  await expect(page).toHaveURL(/\/voice$/);

  await reset.click();
  await expect(reset).toBeHidden();
  await expect(search).toHaveValue("");
  await expect(search).toBeFocused();
  await expect(drawer.locator('button[data-tool="voice"]')).toBeVisible();
  await expect(drawer.locator('button[data-tool="transcribe"]')).toBeVisible();

  await page.keyboard.type("moonshine");
  await page.keyboard.press("Enter");
  await expect(drawer).toBeHidden();
  await expect(page).toHaveURL(/\/transcribe$/);
});
