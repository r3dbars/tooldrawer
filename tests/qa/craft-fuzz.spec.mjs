import { test, expect } from "./fixture.mjs";
import { siteTools } from "../../src/worker/site-tools.js";
import { expectLiveRoutes, liveTools } from "./live-tools.mjs";

// Seeded queries for every tool: each exact name must lead to its tool, and
// every query must be answered without an error.
function seededQueries(seed = 0xb186199) {
  let state = seed;
  const rand = (n) => Math.floor((((state = Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32) * n);
  const cases = [];
  for (const { id, name } of siteTools) {
    const i = rand(name.length - 1),
      a = name.slice(0, i),
      b = name.slice(i + 1);
    const queries = [
      name,
      `  ${name.toUpperCase()}  `,
      name + "!",
      a + name[i] + name[i] + b,
      a + b,
      a + b[0] + name[i] + b.slice(1),
      name + "🌐",
      name.slice(0, i + 1),
    ];
    queries.forEach((q, n) => cases.push({ q, id, exact: n === 0 }));
  }
  return cases;
}

test("@craft seeded search finds each tool by name in the switcher", async ({ page }) => {
  const cases = seededQueries(Number(process.env.QA_SEED ?? 0xb186199));
  expectLiveRoutes();
  expect(siteTools.map(t => t.id).sort()).toEqual(liveTools.map(t => t.id).sort());
  await page.goto("/voice");
  await page.locator("#toolSwitch").click();
  const box = page.locator("#drawerSearch");
  await box.fill("transcribe");
  await expect(page.locator("button.dr-item:visible").first()).toContainText(/Speech to Text/i);
  const hits = await box.evaluate((el, queries) => queries.map(q => {
    el.value = q;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return [...document.querySelectorAll("button.dr-item")].find(n => n.getClientRects().length)?.dataset.tool ?? null;
  }), cases.map(c => c.q));
  const wrong = cases.map((c, i) => [c.q, c.id, hits[i], c.exact]).filter(([, id, hit, exact]) => exact && hit !== id);
  expect(wrong, "exact names").toEqual([]);
});
