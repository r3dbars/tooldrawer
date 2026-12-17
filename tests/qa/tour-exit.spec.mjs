import { test, expect } from "./fixture.mjs";

// Leaving the original tour on a phone opens the scrolling homepage at its tool
// drawer. The address keeps the visitor's other query parameters, drops
// tour=1, and focus lands inside the drawer instead of on the page body.
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

const start = "/?tour=1&utm_source=qa-phone&ref=tour-exit";

const exits = [
  ["Skip", page => page.locator(".skip").click()],
  ["Escape", page => page.keyboard.press("Escape")],
  ["Finish", async page => {
    await page.locator(".pitch").scrollIntoViewIfNeeded();
    await expect(page.locator(".explore")).toBeInViewport();
    await page.locator(".explore").click();
  }],
];

for (const [name, leave] of exits) {
  test("@showcase @mobile " + name + " leaves the tour for the scrolling drawer", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(start);
    await expect(page.locator("html")).toHaveAttribute("data-arrival", "tour");
    await expect(page.locator("#story")).toBeVisible();

    await leave(page);

    await page.waitForURL(url => url.pathname === "/" && url.hash === "#drawer");
    const url = new URL(page.url());
    expect(url.searchParams.has("tour")).toBe(false);
    expect(url.searchParams.has("classic")).toBe(false);
    expect(url.searchParams.get("utm_source")).toBe("qa-phone");
    expect(url.searchParams.get("ref")).toBe("tour-exit");

    // The scrolling homepage replaced the tour document, at the chat's drawer moment.
    await expect(page.locator("#thread .moment[data-tool]")).toHaveCount(6);
    await expect(page.locator('#thread .moment[data-tool="drawer"]')).toHaveClass(/\bon\b/);
    await expect(page.locator("#story")).toHaveCount(0);
    await expect(page.locator("html")).not.toHaveAttribute("data-arrival", /./);

    const drawer = page.locator("#drawer");
    await expect(drawer).toBeInViewport();
    await expect.poll(() => page.evaluate(() =>
      !!document.activeElement?.closest("#drawer"))).toBe(true);
    expect(await page.evaluate(() => localStorage.getItem("td-intro-seen"))).toBe("1");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  });
}

test("@showcase the tour search shortcut opens the scrolling search dialog", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(start);
  await expect(page.locator(".opening")).toBeVisible();
  await page.keyboard.press("Control+k");
  await expect(page.locator("#find input")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Search tools" })).toBeFocused();
});
