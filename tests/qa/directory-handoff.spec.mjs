import { test, expect } from "./fixture.mjs";

// A same-tab "browse all" visit carries the typed filter to /tools through
// session storage, never through the URL or any request.
function watchRequests(page, query) {
  const forms = [query, encodeURIComponent(query), query.replaceAll(" ", "+")];
  const leaks = [];
  page.on("request", request => {
    const url = request.url();
    if (forms.some(form => url.includes(form))) leaks.push(url);
  });
  return leaks;
}

async function expectDirectory(page, query, leaks) {
  await expect(page).toHaveURL(/\/tools$/);
  await expect(page.getByRole("searchbox", { name: "Search tools" })).toHaveValue(query);
  expect(await page.evaluate(() => sessionStorage.getItem("td:find"))).toBeNull();
  expect(page.url()).not.toContain("#");
  expect(leaks).toEqual([]);
}

test("@site home search carries its filter to the directory", async ({ page }) => {
  const query = "remove background";
  const leaks = watchRequests(page, query);
  await page.goto("/?demo=1");
  await page.getByRole("button", { name: "Search tools" }).click();
  const find = page.locator("dialog#find");
  await find.getByRole("searchbox", { name: "Search tools" }).fill(query);
  await find.locator("a.browse").click();
  await expectDirectory(page, query, leaks);
  await expect(page.locator(".tool:visible").first()).toHaveAttribute("data-tool", "cutout");
});

test("@site /voice drawer carries an empty filter, then Show all tools restores six tools", async ({ page }) => {
  const query = "zqxj kettle";
  const leaks = watchRequests(page, query);
  await page.goto("/voice");
  await page.locator("#toolSwitch").click();
  await page.locator("#drawerSearch").fill(query);
  await page.locator("#drawerBrowse").click();
  await expectDirectory(page, query, leaks);
  await expect(page.locator(".tool:visible")).toHaveCount(0);
  const empty = page.locator("#empty");
  await expect(empty).toBeVisible();
  await empty.getByRole("button", { name: "Show all tools" }).click();
  await expect(page.locator(".tool:visible")).toHaveCount(6);
  await expect(page.getByRole("searchbox", { name: "Search tools" })).toHaveValue("");
  await expect(empty).toBeHidden();
});
