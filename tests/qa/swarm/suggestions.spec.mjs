import { readFileSync } from "node:fs";
import { test, expect } from "../fixture.mjs";
import { siteTools } from "../../../src/worker/site-tools.js";

// Five synthetic requests for each of 50 scenarios. Measures whether the
// intended live tool is visible, independently of rank and successful use.
const cases = JSON.parse(readFileSync(new URL("../../fixtures/search-phrases.json", import.meta.url)));
const six = ["voice", "transcribe", "cutout", "clean-audio", "upscale", "youtube"];

// The classic home filters the six apps. The homepage search dialog, /tools and the
// in-tool switcher rank every live tool with the shared site ranking.
const surfaces = {
  home: {
    path: "/?classic=1#drawer",
    items: "#liveGroup a[data-tool]",
    initial: six,
  },
  "home dialog": {
    path: "/",
    open: page => page.getByRole("button", { name: "Search tools" }).click(),
    items: "#results a",
    suggested: page => page.locator("dialog#find").getByText("Suggested tools", { exact: true }),
    catalog: true,
  },
  directory: {
    path: "/tools",
    items: ".tool[data-tool]",
    suggested: page => page.locator(".filters output").filter({ hasText: /suggested/ }),
    catalog: true,
  },
  drawer: {
    path: "/voice",
    open: page => page.locator("#toolSwitch").click(),
    items: "#drawerList button[data-tool]",
    initial: six,
    catalog: true,
  },
};

for (const [surface, { path, open, items: selector, initial: featured, suggested, catalog }] of Object.entries(surfaces)) {
  test(`@site ${surface} suggests local tools for longer searches and restores the original list`, async ({ page }, info) => {
    await page.goto(path);
    await open?.(page);
    const search = page.getByRole("searchbox", { name: "Search tools" }).locator("visible=true");
    // Switcher rows and directory cards carry data-tool; dialog results are links.
    const visible = () => page.locator(selector).evaluateAll(els => els.filter(el => el.checkVisibility())
      .map(el => el.dataset.tool || new URL(el.href).pathname.slice(1)));
    const initial = await visible();
    if (featured) expect(initial).toEqual(featured);
    else expect(initial).toHaveLength(siteTools.length);
    await search.fill("How do I get my iPhone to read directions I copied at half speed?");
    await expect(suggested ? suggested(page) : page.getByText("Suggested tools", { exact: true })).toBeVisible();
    expect((await visible())[0]).toBe("voice");
    for (const query of ["Extract spoken words from an MP4", "Extract spoken words from a video"]) {
      await search.fill(query);
      expect((await visible())[0]).toBe("transcribe");
    }
    const allowed = catalog ? siteTools.map(t => t.id) : initial;
    const results = await search.evaluate((input, { cases, selector }) => cases.map(([expected, query]) => {
      input.value = query;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      const matches = Array.from(document.querySelectorAll(selector)).filter(el => el.checkVisibility())
        .map(el => el.dataset.tool || new URL(el.href).pathname.slice(1));
      return { expected, query, matches };
    }), { cases: cases.filter(([id]) => catalog || initial.includes(id)), selector });
    expect(results.every(r => r.matches.every(id => allowed.includes(id)))).toBe(true);
    // The six featured apps are measured on every surface; full-catalog surfaces also cover the rest.
    const featuredRows = results.filter(r => six.includes(r.expected));
    expect(featuredRows).toHaveLength(100);
    const found = featuredRows.filter(row => row.matches.includes(row.expected)).length;
    const empty = featuredRows.filter(row => !row.matches.length).length;
    const allFound = results.filter(row => row.matches.includes(row.expected)).length;
    await info.attach("discovery.json", { contentType: "application/json", body: JSON.stringify({ found, empty, allFound, results }) });
    expect(found).toBeGreaterThanOrEqual(84);
    expect(empty).toBeLessThanOrEqual(4);
    if (catalog) {
      expect(results).toHaveLength(250);
      expect(allFound).toBeGreaterThanOrEqual(190);
      expect(results.filter(row => !row.matches.length).length).toBeLessThanOrEqual(4);
    }
    await search.fill("");
    expect(await visible()).toEqual(initial);
  });
}
