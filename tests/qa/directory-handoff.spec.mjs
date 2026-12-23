import { test, expect } from "./fixture.mjs";
import { liveTools } from "./live-tools.mjs";

test("@site closing the tool menu keeps the search local", async ({ page }) => {
  const query = "zqxj kettle";
  const forms = [query, encodeURIComponent(query), query.replaceAll(" ", "+")];
  const leaks = [];
  page.on("request", request => {
    if (forms.some(form => (request.url() + (request.postData() || "")).includes(form))) leaks.push(request.url());
  });
  await page.goto("/voice");
  await page.locator("#toolSwitch").click();
  await page.locator("#drawerSearch").fill(query);
  await expect(page.locator("#drawerBrowse")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.locator("#drawerSheet")).toBeHidden();
  await page.goto("/tools");
  await expect(page).toHaveURL(/\/tools$/);
  await expect(page.locator("#tools a.tool")).toHaveCount(liveTools.length);
  expect(await page.evaluate(() => JSON.stringify([{ ...sessionStorage }, { ...localStorage }]))).not.toContain(query);
  expect(leaks).toEqual([]);
});
