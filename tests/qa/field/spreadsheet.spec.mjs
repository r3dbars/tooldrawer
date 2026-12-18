import { test, expect, download } from "../fixture.mjs";

test("@spreadsheet @keyboard edit sample rows and columns and export quoted and empty cells", async ({ page }) => {
  await page.goto("/spreadsheet");
  const panel = page.locator("main:visible .studio");
  const button = name => panel.getByRole("button", { name, exact: true });
  const cell = (row, column) => panel.getByLabel(`Row ${row}, column ${column}`, { exact: true });
  const press = key => page.keyboard.press(key);
  const save = button("Save CSV");

  await button("Try a sample").press("Enter");
  await expect(cell(2, 4)).toHaveValue("32.95", { timeout: 120_000 });
  await button("+ Column").press("Enter");
  await expect(cell(1, 5)).toBeFocused();
  await page.keyboard.type("Notes");
  await press("Enter");
  await expect(cell(2, 5)).toBeFocused();
  await press("Shift+Enter");
  await expect(cell(1, 5)).toBeFocused();
  await press("Enter");
  await press("Enter");
  await expect(cell(3, 5)).toBeFocused();
  await press("Tab");
  await expect(button("+ Row")).toBeFocused();
  await press("Space");
  await expect(cell(4, 1)).toBeFocused();
  await page.keyboard.type("001");
  await press("Tab");
  await expect(cell(4, 2)).toBeFocused();
  await page.keyboard.insertText(' Café, "North" 東京 ');
  await press("Tab");
  await page.keyboard.type("clear me");
  await press("ControlOrMeta+a");
  await press("Backspace");
  await expect(cell(4, 3)).toHaveValue("");
  await press("Tab");
  await page.keyboard.type("0");

  // Removing both receipts should move focus to the next surviving row.
  for (let i = 0; i < 2; i++) {
    await button("Remove row 2").press("Enter");
    await expect(cell(2, 1)).toBeFocused();
  }
  await expect(cell(2, 1)).toHaveValue("001");
  await button("+ Row").press("Enter");
  await expect(cell(3, 1)).toBeFocused();
  const bytes = await download(page, save, /^spreadsheet\.csv$/);
  expect(bytes.toString()).toBe([
    '\ufeff"Source","Merchant","Date","Total","Notes"',
    '"001"," Café, ""North"" 東京 ","","0",""',
    '"","","","",""',
  ].join("\r\n"));

  for (let row = 3; row >= 1; row--) await button("Remove row " + row).press("Enter");
  await expect(button("+ Row")).toBeFocused();
  await expect(button("+ Column")).toBeDisabled();
  await expect(save).toBeDisabled();
  await press("Enter");
  await expect(cell(1, 1)).toBeFocused();
  await expect(cell(1, 5)).toHaveValue("");
  await expect(save).toBeEnabled();
});
