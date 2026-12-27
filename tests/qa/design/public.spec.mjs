import { test, expect } from "../fixture.mjs";

async function follow(page, link, path) {
  const destination = new URL(path, page.url());
  await expect(link).toHaveAttribute("href", path);
  const [response] = await Promise.all([
    page.waitForResponse(r => r.request().isNavigationRequest() && r.url() === destination.href.split("#")[0]),
    link.click(),
  ]);
  expect(response.status(), path).toBe(200);
  await expect(page).toHaveURL(destination.href);
}

async function checkReadingLayout(page) {
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { level: 1 })).toHaveText(/\S/);
  await expect(main.locator("h2, summary").first()).toBeVisible();
  await expect(main.locator("p.lead").first()).toBeVisible();
  await page.evaluate(async () => { await document.fonts.ready; });
  const problems = await page.evaluate(() => {
    const root = document.documentElement;
    const issues = [];
    if (root.scrollWidth > root.clientWidth + 1) issues.push("Horizontal page scroll");
    // Long commands may scroll inside their code boxes. Prose must wrap.
    for (const node of document.querySelectorAll("main :is(h1,h2,h3,p,li,.codebox code), header nav a, footer a")) {
      const rect = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      const text = node.textContent.trim().slice(0, 60);
      if (node.closest("details:not([open])") && !node.matches("summary")) continue;
      if (!text || (node.closest("nav") && style.display === "none")) continue;
      if (!rect.width || !rect.height || style.visibility !== "visible" || style.opacity === "0")
        issues.push("Hidden: " + text);
      if (rect.left < -1 || rect.right > root.clientWidth + 1 ||
          node.scrollWidth > node.clientWidth + 1 || (style.overflowY === "hidden" && node.scrollHeight > node.clientHeight + 1))
        issues.push("Overflow: " + text);
      if (node.matches("p:not(.meta,.slogan,.eyebrow), li")) {
        const size = parseFloat(style.fontSize);
        if (size < 14 || parseFloat(style.lineHeight) < 1.4 * size)
          issues.push("Small or crowded text: " + text);
      }
    }
    return issues;
  });
  expect(problems, page.url()).toEqual([]);
}

for (const [device, width, height] of [["mobile", 320, 568], ["desktop", 1280, 900]]) {
  test.describe(`@design @site @${device} public pages at ${width}px`, () => {
    test.use({ viewport: { width, height }, hasTouch: device === "mobile" });

    for (const [label, path] of [
      ["Help", "/support"], ["Terms", "/support#terms"], ["Privacy", "/support#privacy"],
    ]) {
      test(`${label} is readable from the landing footer and links home`, async ({ page }) => {
        await page.goto("/");
        await page.locator("#skip").click();
        await expect(page.locator("#gate")).toBeHidden();
        await follow(page, page.locator("footer").getByRole("link", { name: label, exact: true }), path);
        await expect(page).toHaveTitle(/Help, Privacy and Terms/);
        await expect(page.locator("#" + label.toLowerCase())).toBeInViewport();
        await checkReadingLayout(page);
        await follow(page, page.getByRole("link", { name: "ToolDrawer home" }), "/");
        await page.getByRole("button", { name: "Open the tool drawer" }).click();
        const drawer = page.getByRole("navigation", { name: "Featured tools and directory" });
        await expect(drawer.locator("li a")).toHaveCount(8);
        await expect(drawer.getByRole("link", { name: /^All \d+ tools$/ })).toHaveAttribute("href", "/tools");
        await expect(drawer.getByRole("link", { name: "Text to Speech" })).toBeVisible();
      });
    }

    test("Docs links to sharing details, terms and working tools", async ({ page }) => {
      await page.goto("/docs");
      await page.locator("#connect").click();
      await expect(page).toHaveTitle(/Documentation/i);
      await checkReadingLayout(page);
      await follow(page, page.locator('main a[href="/support#privacy"]'), "/support#privacy");
      await page.locator('footer a[href="/support#terms"]').click();
      await expect(page.locator("#terms")).toBeInViewport();
      await page.goto("/docs");
      for (const [path, label] of [["/voice", "Text to Speech"], ["/transcribe", "Speech to Text"]]) {
        if (!await page.locator("#tools").evaluate(el => el.parentElement.open)) await page.locator("#tools").click();
        await follow(page, page.locator(`.grid a[href="${path}"]`), path);
        await expect(page.locator("#toolSwitchName")).toHaveText(label);
        await expect(page.getByRole("main")).toBeVisible();
        await page.goBack();
        await expect(page).toHaveURL("/docs");
      }
    });
  });
}
