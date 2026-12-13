import { test, expect } from "../fixture.mjs";

test.use({ reducedMotion: "reduce" });

async function expectStillPage(page) {
  // Include pseudo-elements and Web Animations, even during their start delay.
  const loops = await page.evaluate(() => document.getAnimations()
    .filter(a => a.playState === "running" && a.effect?.getTiming().iterations === Infinity)
    .map(a => ({
      name: a.animationName || a.id || "unnamed",
      target: a.effect.target?.id || a.effect.target?.className || a.effect.target?.localName,
    })));
  expect(loops, "Perpetual animations with reduced motion enabled").toEqual([]);
}

async function checkDialog(page, dialog, first, opener) {
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute("aria-modal", "true");
  await expect(dialog.locator(":focus")).toHaveCount(1);
  await expectStillPage(page);

  // Check the panel's CSS even if a short entrance has already finished.
  const panel = page.locator("#drawerSheet:visible, #addModal:visible .sheet");
  await expect(panel).toHaveCSS("transition-duration", "0s");

  await first.focus();
  await page.keyboard.press("Shift+Tab");
  await expect(first).not.toBeFocused();
  await expect(dialog.locator(":focus")).toHaveCount(1);
  await page.keyboard.press("Tab");
  await expect(first).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
}

for (const [path, ready] of [["/", "#toolSearch"], ["/voice", "#v-playBtn"]]) {
  test(`@design @motion ${path} stays still and supports keyboard setup with reduced motion`, async ({ page }) => {
    await page.goto(path);
    if (path === "/") await page.locator(".skip").click();
    await expect(page.locator(ready)).toBeVisible();
    await expectStillPage(page);

    const opener = page.locator("[data-open-add]:visible").first();
    await opener.press("Enter");
    const dialog = page.getByRole("dialog", { name: path === "/" ? "Where do you chat?" : /Add ToolDrawer/i });
    await checkDialog(page, dialog, dialog.getByRole("button", { name: "Close", exact: true }), opener);
  });
}

test("@design @motion Voice drawer keeps keyboard focus with reduced motion", async ({ page }) => {
  await page.goto("/voice");
  const switcher = page.locator("#toolSwitch");
  await switcher.press("Enter");
  await expect(switcher).toHaveAttribute("aria-expanded", "true");
  const drawer = page.getByRole("dialog", { name: "Tool drawer" });
  await checkDialog(page, drawer, drawer.getByRole("searchbox", { name: "Search tools" }), switcher);
  await expect(switcher).toHaveAttribute("aria-expanded", "false");
});
