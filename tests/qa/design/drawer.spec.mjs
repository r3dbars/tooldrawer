import { test, expect } from "../fixture.mjs";
import { liveTools } from "../live-tools.mjs";

test.use({ viewport: { width: 1280, height: 900 }, hasTouch: false });

async function openDrawer(page, ready) {
  await page.goto("/voice");
  await ready?.();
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
  await expect(image).toHaveAttribute("src", "/art/tools/voice.svg");
  await expect.poll(() => image.evaluate(el => el.naturalWidth)).toBe(220);
  const selected = drawer.locator("button[data-tool].kb");
  // Both speech tools match. A tie keeps the usual order.
  await search.fill("speech");
  await expect(selected).toHaveAttribute("data-tool", "voice");

  for (const [key, tool] of [["ArrowDown", "transcribe"], ["ArrowUp", "voice"], ["ArrowUp", "voice"], ["ArrowDown", "transcribe"]]) {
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

test("@desktop @keyboard a search with no match ignores Enter, keeps the list and lets arrows choose", async ({ page }) => {
  const { drawer, search } = await openDrawer(page);
  await search.fill("no-such-tool-8247");
  await expect(drawer.getByRole("heading", { name: "No clear match for this request." })).toBeVisible();
  await expect(drawer.locator("button[data-tool]")).toHaveCount(liveTools.length);
  await page.keyboard.press("Enter");
  await expect(search).toBeFocused();
  await expect(page).toHaveURL(/\/voice$/);
  await page.keyboard.press("ArrowDown");
  await expect(drawer.locator("button[data-tool].kb")).toHaveAttribute("data-tool", "voice");

  await search.fill("moonshine");
  await page.keyboard.press("Enter");
  await expect(drawer).toBeHidden();
  await expect(page).toHaveURL(/\/transcribe$/);
});

test("@desktop @keyboard Enter never opens a tool that only shares the chosen category", async ({ page }) => {
  const { drawer, search } = await openDrawer(page);
  await search.fill("transcribe");
  await expect(drawer.locator("button[data-tool].kb")).toHaveAttribute("data-tool", "transcribe");
  await drawer.locator('[data-cat="images"]').click();
  await expect(drawer.locator("button[data-tool].kb")).toHaveCount(0);
  await search.press("Enter");
  await expect(drawer).toBeVisible();
  await expect(page).toHaveURL(/\/voice$/);
});

test("@desktop @keyboard Enter opens nothing when search cannot load", async ({ page }) => {
  const { drawer, search } = await openDrawer(page, () =>
    page.route("**/chunk-*.js", async (route) => {
      const res = await route.fetch();
      const body = await res.text();
      if (body.includes("No clear match")) return route.abort();
      return route.fulfill({ response: res, body });
    })
  );
  await search.fill("upscale");
  await expect(drawer.locator("button[data-tool]")).toHaveCount(liveTools.length);
  await search.press("Enter");
  await expect(drawer).toBeVisible();
  await expect(page).toHaveURL(/\/voice$/);
});

test("@desktop @keyboard search collapses unmatched tools, offers category recovery and clears with one click", async ({ page }) => {
  const { drawer, search } = await openDrawer(page);
  await search.fill("remove hiss");
  await expect(drawer.locator("button[data-tool]")).toHaveCount(1);
  await expect(drawer.locator("button[data-tool].kb")).toHaveAttribute("data-tool", "clean-audio");
  const showOther = drawer.locator("[data-show-all]");
  await expect(showOther).toBeVisible();
  await showOther.click();
  await expect(drawer.locator("button[data-tool]")).toHaveCount(liveTools.length);

  // Category mismatch gives a one-click jump back to All without activating Enter on an unrelated row.
  await drawer.locator('[data-cat="images"]').click();
  await expect(drawer.locator("button[data-tool].kb")).toHaveCount(0);
  const recover = drawer.locator(".dr-cat-hint button[data-cat='all']");
  await expect(recover).toBeVisible();
  await recover.click();
  await expect(drawer.locator("button[data-tool].kb")).toHaveAttribute("data-tool", "clean-audio");

  // Clear button resets query and keeps focus in the search box.
  await drawer.locator("#drawerClear").click();
  await expect(search).toHaveValue("");
  await expect(search).toBeFocused();
  await expect(drawer.locator("button[data-tool]")).toHaveCount(liveTools.length);
});

test("@desktop @keyboard moving from filters and expanding results keeps focus in the tool list", async ({ page }) => {
  const { drawer, search, switcher } = await openDrawer(page);
  const rows = drawer.locator("button[data-tool]");
  const images = drawer.locator('.dr-cat[data-cat="images"]');
  await images.press("Enter");
  await page.keyboard.press("ArrowDown");
  await expect(rows.first()).toBeFocused();

  await search.fill("remove hiss");
  await expect(images).toHaveAccessibleName("Images, 0 matches");
  await expect(drawer.getByRole("status")).toHaveText("No matches in Images.");
  await images.focus();
  await page.keyboard.press("Tab");
  await expect(drawer.locator(".dr-more-inline")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toBeFocused();
  await expect(rows.first()).toHaveAttribute("data-tool", "clean-audio");

  await page.keyboard.press("Tab");
  await expect(drawer.locator("[data-show-all]")).toBeFocused();
  await page.keyboard.press("Space");
  await expect(rows.nth(1)).toBeFocused();
  await expect(drawer.locator('button[data-tool][tabindex="0"]')).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(switcher).toBeFocused();
});
