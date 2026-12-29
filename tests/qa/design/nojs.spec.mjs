import { test, expect } from "../fixture.mjs";
import { websiteApps } from "../../../src/website.js";
import { guideFacts } from "../../../src/guides.js";
import { searchPagesFor } from "../../../src/search-paths.js";
import { examples } from "../../../src/examples.js";
import { TOOL_REGISTRY } from "../../../src/tools/registry.js";

test.use({ javaScriptEnabled: false, viewport: { width: 320, height: 568 }, hasTouch: true });

const paths = new Set(TOOL_REGISTRY.map(tool => tool.path));

for (const { id, path } of TOOL_REGISTRY) {
  test(`@design @mobile @${id} guide is readable without JavaScript at 320px`, async ({ page }) => {
    const models = [];
    await page.route("https://models.tooldrawer.app/**", route => {
      models.push(route.request().url());
      return route.abort();
    });

    const response = await page.goto(path);
    expect(response.status()).toBe(200);
    await expect(page).toHaveURL(path);
    const heading = page.locator("h1:visible");
    await expect(heading).toBeVisible();
    await expect(heading).toHaveText(/\S/);

    await expect(page.locator("#topbar .add-btn")).toBeHidden();
    await expect(page.locator('.js-notice a[href="/support"]')).toBeVisible();
    const guide = page.locator("#tool-guide");
    await expect(guide).toBeVisible();
    await expect(guide.locator("p:visible").first()).toHaveText(/\w+\s+\w+/);
    await expect(guide.locator("dd")).toHaveText(guideFacts(id).map(([, value]) => value.replace(/(Full notices) are at \S+/, "$1")));
    await guide.locator("summary", { hasText: "Example" }).click();
    await expect(guide.locator("details p:visible")).toHaveText([examples[id]]);
    await guide.locator("summary", { hasText: "Guides" }).click();
    await expect(guide.locator(".guide-links a:visible")).toHaveCount(searchPagesFor(id).length + 1);
    const steps = guide.locator("ol > li:visible");
    expect(await steps.count()).toBeGreaterThanOrEqual(2);
    for (const step of await steps.all()) {
      await expect(step).toHaveText(/\w+\s+\w+/, { useInnerText: true });
    }

    const related = new Set();
    const current = new URL(page.url());
    for (const link of await guide.locator("a[href]:visible").all()) {
      const url = new URL(await link.getAttribute("href"), current);
      if (url.origin === current.origin && url.pathname !== path && paths.has(url.pathname)) {
        await expect(link).toHaveText(/\S/, { useInnerText: true });
        related.add(url.pathname);
      }
    }
    if (websiteApps[id]) {
      const others = Object.keys(websiteApps).filter(key => key !== id &&
        TOOL_REGISTRY.find(t => t.id === key).category === TOOL_REGISTRY.find(t => t.id === id).category);
      // Edit Video also points to the audio tools people use on the same recording.
      expect(related).toEqual(new Set([...others, ...id === "edit-video" ? ["clean-audio", "transcribe"] : []].map(key => "/" + key)));
    } else expect(related.size).toBeGreaterThanOrEqual(2);

    const overflow = await guide.evaluate(async node => {
      await document.fonts.ready;
      return [document.documentElement, node, ...node.querySelectorAll("p, ol, li")]
        .filter(el => el.scrollWidth > el.clientWidth + 1)
        .map(el => el.tagName + " " + el.scrollWidth + "/" + el.clientWidth);
    });
    expect(overflow).toEqual([]);
    expect(models).toEqual([]);
  });
}
