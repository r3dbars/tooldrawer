import { test, expect } from "./fixture.mjs";
import { websiteApps } from "../../src/website.js";

test("@craft All tools supports job-first search, category filters and keyboard navigation", async ({ page }) => {
  await page.goto("/tools");
  const cards = page.locator("#tools a.tool");
  const visible = page.locator("#tools a.tool:not([hidden])");
  const search = page.getByRole("searchbox", { name: "Search tools" });
  await expect(cards).toHaveCount(Object.keys(websiteApps).length);
  await expect(visible).toHaveCount(Object.keys(websiteApps).length);
  await expect(search).toBeVisible();

  // "/" focuses job-first search from anywhere on the page.
  await cards.first().focus();
  await page.keyboard.press("/");
  await expect(search).toBeFocused();

  // Job-first search ranks matching tools first and collapses non-matches behind a disclosure.
  await search.fill("remove hiss from my voice memo");
  await expect(visible.first()).toHaveAttribute("data-tool", "clean-audio");
  await expect(visible).toHaveCount(1);
  const showOther = page.locator("[data-dir-show-all]");
  await expect(showOther).toBeVisible();
  await showOther.click();
  await expect(visible).toHaveCount(Object.keys(websiteApps).length);
  await expect(visible.nth(1)).toBeFocused();

  // Escape clears search and restores curated order.
  await search.focus();
  await page.keyboard.press("Escape");
  await expect(search).toHaveValue("");
  await expect(visible).toHaveCount(Object.keys(websiteApps).length);

  if (Object.keys(websiteApps).length < 25) {
    await expect(page.locator("#dirCats")).toHaveCount(0);
  } else {
    // Category chips filter and support roving arrow-key navigation.
    const allChip = page.locator('[data-dir-cat="all"]');
    await allChip.focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.locator('[data-dir-cat="audio"]')).toBeFocused();
    await expect(page.locator('[data-dir-cat="audio"]')).toHaveAttribute("aria-pressed", "true");
    await page.locator('[data-dir-cat="images"]').click();
    await expect(visible).toHaveCount(await cards.evaluateAll(rows => rows.filter(row => row.dataset.category.toLowerCase() === "images").length));
    await allChip.click();
  }

  // ArrowDown from search moves directly into the grid and Enter follows the native link.
  await search.fill("remove hiss");
  await expect(visible.first()).toHaveAttribute("data-tool", "clean-audio");
  await search.press("ArrowDown");
  await expect(visible.first()).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/clean-audio$/);
  await page.goBack();
  await expect(page.locator('#tools a[data-tool="clean-audio"]')).toBeFocused();
  expect(await page.evaluate(() => JSON.stringify([location.href, history.state, localStorage, sessionStorage])))
    .not.toContain("remove hiss");
});

test("@craft offscreen tools are named before scrolling at high zoom", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 225 });
  await page.goto("/tools");
  const client = await page.context().newCDPSession(page);
  try {
    const { nodes } = await client.send("Accessibility.getFullAXTree");
    const links = nodes.filter(n => !n.ignored && n.role.value === "link");
    for (const name of Object.values(websiteApps)) {
      expect(links.some(link => link.name?.value.startsWith(name)), name).toBe(true);
    }
  } finally {
    await client.detach();
  }
});

test("@craft focus stays below the sticky search on a narrow directory", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/tools");
  const cards = page.locator("#tools a.tool");
  for (const key of ["ArrowUp", "Shift+Tab"]) {
    await cards.last().focus();
    for (let i = await cards.count() - 2; i >= 0; i--) {
      await page.keyboard.press(key);
      await expect(cards.nth(i)).toBeFocused();
      expect(await cards.nth(i).evaluate(card =>
        card.getBoundingClientRect().top >= document.getElementById("dirControls").getBoundingClientRect().bottom,
      )).toBe(true);
    }
  }
});

// Delay only the ranker. Native links are usable while it is loading.
async function delayRanking(page, type) {
  await page.goto("/tools");
  const held = Promise.withResolvers();
  const intercept = async route => {
    const response = await route.fetch();
    if ((await response.text()).includes("rankTools")) held.resolve({ route, response });
    else await route.fulfill({ response });
  };
  await page.route("**/chunk-*.js", intercept);
  const search = page.getByRole("searchbox", { name: "Search tools" });
  await type(search);
  const { route, response } = await held.promise;
  await route.fulfill({ response });
  await page.evaluate(async url => { await import(url); }, response.url());
  await page.unroute("**/chunk-*.js", intercept);
}

test("@craft directory keeps the focused result when ranking finishes", async ({ page }) => {
  const first = page.locator('#tools a[data-tool="voice"]');
  await delayRanking(page, async search => {
    await search.fill("Text to Speech");
    await search.press("ArrowDown");
    await expect(first).toBeFocused();
  });
  await expect(first).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/voice$/);
});

for (const action of ["editing", "leaving"]) {
  test(`@craft directory cancels a pending Enter after ${action} the search`, async ({ page }) => {
    await delayRanking(page, async search => {
      await search.fill("transcirbe");
      await search.press("Enter");
      if (action === "editing") {
        await search.fill("photo");
        await search.fill("transcirbe");
      } else await search.press("Tab");
    });
    await expect(page.locator("#tools a.tool:visible").first()).toHaveAttribute("data-tool", "transcribe");
    await expect(page.locator(action === "editing" ? "#dirSearch" : "#dirClear")).toBeFocused();
    await expect(page).toHaveURL(/\/tools$/);
  });
}

test("@craft All tools keeps direct links working with JavaScript disabled", async ({ browser, baseURL }) => {
  const ctx = await browser.newContext({ baseURL, javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  try {
    await page.goto("/tools");
    await expect(page.locator("#dirControls")).toBeHidden();
    const cards = page.locator("#tools a.tool");
    await expect(cards).toHaveCount(Object.keys(websiteApps).length);
    await expect(cards.first()).toBeVisible();
    await cards.first().click();
    await expect(page).toHaveURL(/\/voice$/);
  } finally {
    await ctx.close();
  }
});
