import { expect } from "@playwright/test";
import { TOOLS_CATALOG } from "../../src/worker/catalog.js";

export async function checkDirectory(page, base) {
  const live = TOOLS_CATALOG.filter(tool => tool.status === "live");
  const paths = live.map(tool => tool.path);
  const directory = new URL("/tools", base).href;
  await page.goto(directory);
  await expect(page).toHaveURL(directory);
  await expect(page.getByRole("heading", { name: "All tools", level: 1 })).toBeVisible();

  const links = page.locator("#tools a[href]");
  const visible = links.filter({ visible: true });
  const search = page.getByRole("searchbox", { name: "Search tools" });
  const filters = page.getByRole("group", { name: "Filter tools" });
  const filter = name => filters.getByRole("button", { name, exact: true });
  const reset = page.getByRole("button", { name: "Show all tools" });

  async function checkResults(category, expected) {
    await expect(filters.getByRole("button", { pressed: true })).toHaveText(category);
    await expect(visible).toHaveCount(expected.length);
    const hrefs = await visible.evaluateAll(nodes => nodes.map(node => node.getAttribute("href")));
    expect(hrefs.sort()).toEqual([...expected].sort());
    await expect(filters.locator("output")).toHaveText(
      expected.length === 1 ? "1 tool" : `${expected.length} tools`
    );
  }

  await expect(links).toHaveCount(44);
  expect(new Set(paths).size).toBe(44);
  await checkResults("All", paths);

  await search.fill("remove background");
  await checkResults("All", ["/cutout", "/clean-audio"]);
  await filter("Images").click();
  await checkResults("Images", ["/cutout"]);
  await search.fill("nothinghere123");
  await checkResults("Images", []);
  await expect(page.getByText("No matching tools.", { exact: true })).toBeVisible();
  await reset.click();
  await expect(search).toHaveValue("");
  await expect(search).toBeFocused();
  await expect(reset).toBeHidden();
  await checkResults("All", paths);

  for (const category of new Set(live.map(tool => tool.category))) {
    await filter(category).click();
    await checkResults(category, live.filter(tool => tool.category === category).map(tool => tool.path));
  }
  await filter("All").click();
  await checkResults("All", paths);
  await page.getByRole("link", { name: "ToolDrawer home", exact: true }).click();
  await expect(page).toHaveURL(new URL("/", base).href);
}
