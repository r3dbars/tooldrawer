import { test, expect } from "../fixture.mjs";

for (const [query, id] of [["Enlarge my photo", "upscale"], ["remove background", "cutout"]]) {
  test("@site live search opens " + id + " from the drawer", async ({ page }) => {
    await page.goto("/voice");
    await page.locator("#toolSwitch").click();
    await page.locator("#drawerSearch").fill(query);
    await page.locator('#drawerList button[data-tool="' + id + '"]').click();
    await expect(page.getByRole("main")).toHaveAttribute("data-panel", id);
  });
}
