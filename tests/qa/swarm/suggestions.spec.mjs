import { readFileSync } from "node:fs";
import { test, expect } from "../fixture.mjs";

// Five synthetic requests for each of 50 scenarios. Measures whether the
// intended live tool is visible, independently of rank and successful use.
const cases = JSON.parse(readFileSync(new URL("../../fixtures/search-phrases.json", import.meta.url)));
for (const surface of ["home", "drawer"]) {
  test(`@site ${surface} suggests local tools for longer searches and restores the original list`, async ({ page }, info) => {
    const home = surface === "home";
    await page.goto(home ? "/?classic=1#drawer" : "/voice");
    if (!home) await page.locator("#toolSwitch").click();
    const search = page.getByRole("searchbox", { name: "Search tools" });
    const items = page.locator(home ? "#liveGroup a[data-tool]:visible" : "#drawerList button[data-tool]:visible");
    const visible = () => items.evaluateAll(els => els.map(el => el.dataset.tool));
    const initial = await visible();
    expect(initial).toEqual(["voice", "transcribe", "cutout", "clean-audio", "upscale", "youtube"]);
    await search.fill("How do I get my iPhone to read directions I copied at half speed?");
    await expect(page.getByText("Suggested tools", { exact: true })).toBeVisible();
    expect((await visible())[0]).toBe("voice");
    for (const query of ["Extract spoken words from an MP4", "Extract spoken words from a video"]) {
      await search.fill(query);
      expect((await visible())[0]).toBe("transcribe");
    }
    const results = await search.evaluate((input, cases) => {
      const selector = input.id === "toolSearch" ? "#liveGroup a[data-tool]" : "#drawerList button[data-tool]";
      return cases.map(([expected, query]) => {
        input.value = query;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        const matches = Array.from(document.querySelectorAll(selector)).filter(el => !el.hidden).map(el => el.dataset.tool);
        return { expected, query, matches };
      });
    }, cases.filter(([id]) => initial.includes(id)));
    expect(results).toHaveLength(100);
    expect(results.every(r => r.matches.every(id => initial.includes(id)))).toBe(true);
    const found = results.filter(row => row.matches.includes(row.expected)).length;
    const empty = results.filter(row => !row.matches.length).length;
    await info.attach("discovery.json", { contentType: "application/json", body: JSON.stringify({ found, empty, results }) });
    expect(found).toBeGreaterThanOrEqual(84);
    expect(empty).toBeLessThanOrEqual(4);
    await search.fill("");
    expect(await visible()).toEqual(initial);
  });
}
