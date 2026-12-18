import { test, expect, download } from "../fixture.mjs";

for (const axis of ["row", "column"]) {
  test(`@spreadsheet undo deleting a ${axis} restores the edited CSV byte for byte`, async ({ page }) => {
    await page.goto("/spreadsheet");
    const panel = page.locator("main:visible .studio");
    const button = name => panel.getByRole("button", { name, exact: true });
    const cell = (row, column) => panel.getByLabel(`Row ${row}, column ${column}`, { exact: true });
    const save = () => download(page, button("Save CSV"), /^spreadsheet\.csv$/);

    await button("Try a sample").click();
    await expect(cell(2, 4)).toHaveValue("32.95", { timeout: 120_000 });
    const merchant = 'Café, "North"';
    await cell(2, 2).fill(merchant);
    const edited = await save();
    expect(edited.toString()).toContain('"Café, ""North"""');

    const edge = axis === "row" ? cell(3, 1) : cell(1, 4);
    await expect(edge).toBeVisible();
    await button(`Remove ${axis} 2`).click();
    await expect(edge).toHaveCount(0);
    await expect(cell(2, 2)).not.toHaveValue(merchant);

    await button("Undo delete").click();
    await expect(edge).toBeVisible();
    await expect(cell(2, 2)).toHaveValue(merchant);
    expect(await save()).toEqual(edited);

    await button(`Remove ${axis} 2`).click();
    await button("+ Row").click();
    await button("+ Column").click();
    await button("Undo delete").click();
    await expect(cell(2, 2)).toHaveValue(merchant);
    await expect(cell(4, 5)).toHaveValue("");
  });
}
