import { test, expect } from "./fixture.mjs";

const panel = page => page.locator("main:not([hidden]) .studio");
const button = (p, name) => p.getByRole("button", { name, exact: true });

test("@redact keyboard edits keep a multiword automatic mask intact", async ({ page }) => {
  // One plain line and one private line that the automatic mask covers as a whole.
  await page.setContent(`
    <style>@page { size: 360pt 200pt; margin: 0 } body { margin: 0; padding-top: 40px; font: 32px/90px Arial; text-align: center }</style>
    <div>Apricots,12</div>
    <div>Account: Avery Lane</div>
  `);
  const buffer = await page.pdf({ preferCSSPageSize: true });
  await page.goto("/redact");
  const p = panel(page);
  await p.locator('input[type="file"]').setInputFiles({ name: "note.pdf", mimeType: "application/pdf", buffer });
  await expect(p.locator("progress")).toBeHidden({ timeout: 120_000 });

  const count = p.locator(".rail .note");
  const pick = p.getByLabel("Detected word");
  const word = p.getByRole("checkbox", { name: "Mask this word" });
  const cover = p.locator("#mask-word-cover");
  const addBox = button(p, "Add box");
  const undo = button(p, "Undo mask");
  const choose = async text => {
    const label = await pick.locator("option").filter({ hasText: text }).first().textContent();
    await pick.selectOption({ label });
  };
  // Every word on the automatic line stays covered and cannot be unchecked alone.
  const grouped = async () => {
    for (const text of ["Account", "Avery", "Lane"]) {
      await choose(text);
      await expect(word).toBeChecked();
      await expect(word).toBeDisabled();
      await expect(cover).toHaveText("Covered by a larger mask.");
    }
  };

  await expect(count).toHaveText("1 mask");
  await pick.focus();
  await grouped();

  // Tab skips the disabled checkbox, so Space cannot remove the group.
  await page.keyboard.press("Tab");
  await expect(addBox).toBeFocused();
  await expect(count).toHaveText("1 mask");

  // Toggling another word on and off leaves the group alone.
  await pick.focus();
  await choose("Apricots");
  await expect(word).not.toBeChecked();
  await expect(cover).toHaveText("");
  await page.keyboard.press("Tab");
  await expect(word).toBeFocused();
  await page.keyboard.press("Space");
  await expect(count).toHaveText("2 masks");
  await page.keyboard.press("Space");
  await expect(word).not.toBeChecked();
  await expect(count).toHaveText("1 mask");
  await pick.focus();
  await grouped();

  // A cancelled box and an undone box both leave the group in place.
  await addBox.focus();
  await page.keyboard.press("Enter");
  await expect(p.locator("canvas.redaction")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(addBox).toBeFocused();
  await expect(count).toHaveText("1 mask");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect(count).toHaveText("2 masks");
  await undo.focus();
  await page.keyboard.press("Enter");
  await expect(count).toHaveText("1 mask");
  await pick.focus();
  await grouped();
});
