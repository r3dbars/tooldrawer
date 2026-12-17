import { test, expect } from "./fixture.mjs";
import { siteTools } from "../../src/worker/site-tools.js";

// Seeded queries for every tool: home search, the directory and the in-tool
// switcher must agree on the top match, and each exact name must lead to its tool.
const surfaces = [
  {
    path: "/",
    open: (page) => page.getByRole("button", { name: "Search tools" }).click(),
    input: "#find input",
    hit: "#results a",
  },
  { path: "/tools", input: "input[type=search][aria-controls=tools]", hit: ".tool" },
  {
    path: "/voice",
    open: (page) => page.locator("#toolSwitch").click(),
    input: "#drawerSearch",
    hit: "button.dr-item",
  },
];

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
    queries.forEach((q, n) => cases.push({ q, id, exact: n === 0, hits: [] }));
  }
  return cases;
}

test("@craft seeded search agrees on home, directory and tool switcher", async ({ page }) => {
  const cases = seededQueries(Number(process.env.QA_SEED ?? 0xb186199));
  expect(siteTools).toHaveLength(44);
  for (const { path, open, input, hit } of surfaces) {
    await page.goto(path);
    await open?.(page);
    const box = page.locator(input);
    await box.fill("spreadsheet");
    await expect(page.locator(hit + ":visible").first()).toContainText(/spreadsheet/i);
    const hits = await box.evaluate(
      (el, { hit, queries }) =>
        queries.map((q) => {
          el.value = q;
          el.dispatchEvent(new Event("input", { bubbles: true }));
          const top = [...document.querySelectorAll(hit)].find((n) => n.getClientRects().length);
          return top?.dataset.tool ?? top?.pathname?.slice(1) ?? null;
        }),
      { hit, queries: cases.map((c) => c.q) },
    );
    hits.forEach((h, i) => cases[i].hits.push(h));
  }
  const split = cases.filter((c) => new Set(c.hits).size > 1).map((c) => [c.q, ...c.hits]);
  const wrong = cases.filter((c) => c.exact && c.hits.some((h) => h !== c.id)).map((c) => [c.q, ...c.hits]);
  expect(split.slice(0, 5), `${split.length} of ${cases.length} queries disagree`).toEqual([]);
  expect(wrong.slice(0, 5), "exact names").toEqual([]);
});
