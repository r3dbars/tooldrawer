import { test, expect } from "../fixture.mjs";
import { websiteApps } from "../../../src/website.js";
import { SEARCH_PATHS } from "../../../src/search-paths.js";
import { SEARCH_PAGES, plainText } from "../../../src/search-pages.js";

async function crawlFile(request, path, type) {
  const response = await request.get(path, { maxRedirects: 0 });
  expect(response.status(), path).toBe(200);
  expect(response.headers()["content-type"], path).toMatch(type);

  const head = await request.head(path, { maxRedirects: 0 });
  expect(head.status(), path).toBe(200);
  expect(head.headers()["content-type"], path).toMatch(type);
  expect(await head.body(), path).toHaveLength(0);
  return response.text();
}

test("@design @site robots advertises the local sitemap", async ({ request, baseURL }) => {
  const robots = await crawlFile(request, "/robots.txt", /^text\/plain\b/i);
  const lines = robots.split(/\r?\n/).filter(line => /^Sitemap:/i.test(line));
  expect(lines).toEqual([`Sitemap: ${new URL("/sitemap.xml", baseURL).href}`]);
});

test("@design @site sitemap lists only canonical public pages and live tools", async ({ request, baseURL }) => {
  const xml = await crawlFile(request, "/sitemap.xml", /^(application|text)\/xml\b/i);
  expect(xml).toMatch(/<urlset\b[^>]*>[\s\S]*<\/urlset>/);
  const urls = Array.from(xml.matchAll(/<loc>([^<]+)<\/loc>/g), match => match[1].trim());
  const paths = [
    "/", ...Object.keys(websiteApps).map(id => "/" + id), ...Object.keys(SEARCH_PATHS),
    "/install", "/support", "/local-model-benchmarks.html", "/local-models.html",
  ];
  expect(new Set(urls).size).toBe(paths.length);
  expect(urls.sort()).toEqual(paths.map(path => new URL(path, baseURL).href).sort());

  for (const url of urls) {
    const response = await request.get(url, { maxRedirects: 0 });
    expect(response.status(), url).toBe(200);
    expect(response.headers()["content-type"], url).toMatch(/^text\/html\b/i);
    expect(response.headers()["x-robots-tag"]).toBeUndefined();
    const html = await response.text();
    const links = html.match(/<link\b[^>]*\brel=["']canonical["'][^>]*>/gi) ?? [];
    expect(links, url).toHaveLength(1);
    // These two pages are plain files, so their address is always the public one.
    const canonical = url.endsWith(".html") ? new URL(new URL(url).pathname, "https://tooldrawer.app").href : url;
    expect(links[0].match(/\bhref=["']([^"']+)["']/i)?.[1], url).toBe(canonical);
  }
});

test.describe("before the tool loads", () => {
  test.use({ javaScriptEnabled: false });

  test("@design @site @search-pages every task shows its answers without scripts on a narrow screen", async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    for (const { path, h1, lede, faq } of SEARCH_PAGES) {
      await page.goto(path + "?td_probe=audit");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(h1);
      await expect(page.locator("#search-hero p:visible")).toHaveText(lede);
      await expect(page.locator("#search-page h3 + p:visible")).toHaveText(faq.map(({ a }) => plainText(a)));
      await expect(page.locator("#tool-guide")).toBeHidden();
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", baseURL + path);
      expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(320);
    }
  });

  test("@design @site every public tool shows its answer without scripts", async ({ page, baseURL }) => {
    for (const id of Object.keys(websiteApps)) {
      const url = new URL("/" + id, baseURL).href;
      await page.goto(url + "?td_probe=audit");
      const guide = page.locator(`#tool-guide[data-tool="${id}"]`);
      await expect(guide.locator("h2")).toBeVisible();
      await expect(guide.locator("h2 + p")).toBeVisible();
      await expect(guide.locator("h3 + p")).toBeVisible();
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", url);
    }
  });
});
