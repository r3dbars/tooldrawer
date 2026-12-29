import { test, expect } from "../fixture.mjs";

// A job no tool can finish says so above the full list, on the shared switcher ranking.
test("@site drawer answers unsupported jobs honestly and ranks plain requests", async ({ page }) => {
  await page.goto("/voice");
  await page.locator("#toolSwitch").click();
  const search = page.getByRole("searchbox", { name: "Search tools" });
  const tools = page.locator("#drawerList button[data-tool]");
  const note = page.locator("#drawerList h3");
  await expect(tools.first()).toBeVisible(); // the list can still be loading
  const listed = await tools.count();

  await search.fill("clean up a voice memo");
  await expect(tools.first()).toHaveAttribute("data-tool", "clean-audio");
  await expect(note).toHaveCount(0);

  for (const [job, answer] of [["convert a PDF to Word", "can't make Word files"], ["compress a pdf", "can't compress files"]]) {
    await search.fill(job);
    await expect(note).toContainText(answer);
    await expect(tools).toHaveCount(listed);
  }

  await search.fill("make this photo bigger");
  await expect(tools.first()).toHaveAttribute("data-tool", "upscale");
  await expect(note).toHaveCount(0);
});
