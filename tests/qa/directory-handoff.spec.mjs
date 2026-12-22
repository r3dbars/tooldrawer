import { test, expect } from "./fixture.mjs";

// "Browse all" leaves the switcher for a page that lists every tool. What was
// typed stays in the switcher: never in the address, storage or a request.
test("@site Browse all opens the full list and leaves the typed search behind", async ({ page }) => {
  const query = "zqxj kettle";
  const forms = [query, encodeURIComponent(query), query.replaceAll(" ", "+")];
  const leaks = [];
  page.on("request", request => {
    if (forms.some(form => (request.url() + (request.postData() || "")).includes(form))) leaks.push(request.url());
  });
  await page.goto("/voice");
  await page.locator("#toolSwitch").click();
  await page.locator("#drawerSearch").fill(query);
  await page.locator("#drawerBrowse").click();
  await expect(page).toHaveURL(/\/tools$/);
  await expect(page.locator("#tools a.tool")).toHaveCount(5);
  expect(await page.evaluate(() => JSON.stringify([{ ...sessionStorage }, { ...localStorage }]))).not.toContain(query);
  expect(leaks).toEqual([]);
});
