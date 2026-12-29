import { readFileSync } from "node:fs";
import { test, expect } from "../fixture.mjs";
import { websiteApps } from "../../../src/website.js";

// Five synthetic requests for each of 50 scenarios. Measures whether the
// intended live tool comes first, independently of successful use.
const cases = JSON.parse(readFileSync(new URL("../../fixtures/search-phrases.json", import.meta.url)));
const live = Object.keys(websiteApps);

const items = "#drawerList button[data-tool]";

test("@site the switcher puts the asked-for tool first and restores the original order", async ({ page }, info) => {
  await page.goto("/voice");
  await page.locator("#toolSwitch").click();
  const search = page.getByRole("searchbox", { name: "Search tools" });
  const visible = () => page.locator(items).evaluateAll(els => els.filter(el => el.checkVisibility()).map(el => el.dataset.tool));
  await expect(page.locator(items).first()).toBeVisible(); // the list can still be loading
  const initial = await visible();
  expect(initial).toEqual(live);
  await search.fill("How do I get my iPhone to read directions I copied at half speed?");
  await expect(page.locator(items).first()).toHaveAttribute("data-tool", "voice");
  for (const query of ["Extract spoken words from an MP4", "Extract spoken words from a video"]) {
    await search.fill(query);
    expect((await visible())[0]).toBe("transcribe");
  }
  const results = await search.evaluate((input, { cases, items }) => cases.map(([expected, query]) => {
    input.value = query;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    const matches = Array.from(document.querySelectorAll(items)).filter(el => el.checkVisibility()).map(el => el.dataset.tool);
    const others = Number(document.querySelector("#drawerList [data-show-all]")?.textContent.match(/^Show (\d+) other tools?$/)?.[1] ?? 0);
    return { expected, query, matches, others, note: document.querySelector("#drawerList h3")?.textContent ?? "" };
  }), { cases, items });
  // A search lists likely tools first and keeps every other one a press away.
  expect(results).toHaveLength(250);
  for (const row of results) {
    expect(new Set(row.matches).size, row.query).toBe(row.matches.length);
    expect(row.matches.length + row.others, row.query).toBe(live.length);
  }
  await search.fill("Extract spoken words from a video");
  await page.locator("#drawerList [data-show-all]").click();
  expect((await visible()).sort()).toEqual([...live].sort());
  const featuredRows = results.filter(r => live.includes(r.expected));
  expect(featuredRows).toHaveLength(100);
  const first = featuredRows.filter(row => row.matches[0] === row.expected).length;
  await info.attach("discovery.json", { contentType: "application/json", body: JSON.stringify({ first, results }) });
  expect(first).toBeGreaterThanOrEqual(88);
  await search.fill("Burn an SRT file into my video");
  await expect(page.locator("#drawerList h3")).toContainText("can't burn an existing SRT");
  expect(await visible()).toEqual(initial);
  await search.fill("");
  expect(await visible()).toEqual(initial);
});
