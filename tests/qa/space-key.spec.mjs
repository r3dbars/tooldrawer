// The space bar plays and pauses in every tool with a Play key, and keeps its own job elsewhere.
import { test, expect } from "./fixture.mjs";

const tools = ["transcribe", "clean-audio", "edit-video", "add-captions", "reframe-video", "find-moments", "identify-speakers", "remove-music"];
const scrolled = page => page.evaluate(() => scrollY);

for (const id of tools) {
  test(`@${id} @keyboard Space plays and pauses a new result`, async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/" + id);
    const panel = page.locator(`main[data-panel="${id}"]`);
    await panel.getByRole("button", { name: "Try a sample", exact: true }).click();
    const play = panel.getByRole("button", { name: /^Play( recording)?$/ }), pause = panel.getByRole("button", { name: /^Pause( recording)?$/ });
    await expect(play).toBeVisible({ timeout: 200_000 });
    await expect(play).toBeEnabled();
    if (id === "find-moments") {
      // A new result often puts the cursor in the search box, where Space types.
      const query = panel.locator(".fm-query");
      await query.focus();
      await page.keyboard.press("Space");
      await expect(query).toHaveValue(" ");
      await expect(play).toBeVisible();
      await query.fill("");
      await query.blur();
    }
    const at = await scrolled(page);
    await page.keyboard.press("Space");
    await expect(pause).toBeVisible();
    await page.keyboard.press("Space");
    await expect(play).toBeVisible();
    expect(await scrolled(page), "the page moved").toBe(at);

    // A slider does nothing with Space, so it still plays after a click on the seek line.
    const line = await panel.locator("input[type=range]:visible").first().boundingBox();
    await page.mouse.click(line.x + line.width * .3, line.y + line.height / 2);
    await page.keyboard.press("Space");
    await expect(pause).toBeVisible();
    await page.keyboard.press("Space");
    await expect(play).toBeVisible();

    // A button reached with the keyboard is pressed, and nothing plays.
    const switcher = page.locator("#toolSwitch");
    await switcher.focus();
    await page.keyboard.press("Space");
    await expect(switcher).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
    await expect(switcher).toHaveAttribute("aria-expanded", "false");
    await expect(play).toBeVisible();
  });
}

test("@transcribe @identify-speakers @keyboard Space types in a text box and leaves a menu alone", async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto("/transcribe");
  await page.getByRole("button", { name: "Try a sample", exact: true }).click();
  await expect(page.locator("#tx-output")).toContainText(/fellow Americans/i, { timeout: 200_000 });
  await page.locator("#tx-edit").click();
  const editor = page.locator("#tx-editor");
  await editor.fill("one");
  await editor.press("End");
  await page.keyboard.press("Space");
  await expect(editor).toHaveValue("one ");
  await expect(page.locator("#tx-play")).toHaveAccessibleName("Play recording");

  await page.goto("/identify-speakers");
  const panel = page.locator('main[data-panel="identify-speakers"]');
  await panel.getByRole("button", { name: "Try a sample", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Play", exact: true })).toBeVisible({ timeout: 200_000 });
  const kept = await panel.locator("select").first().evaluate(menu => {
    menu.focus();
    return menu.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }));
  });
  expect(kept, "the menu keeps the key").toBe(true);
  await expect(panel.getByRole("button", { name: "Play", exact: true })).toBeVisible();
});
