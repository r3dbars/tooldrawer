import { test, expect } from "../fixture.mjs";

test.use({ viewport: { width: 1280, height: 900 }, hasTouch: false });

const marker = "PrivateVoice7429";

function routeMetadata({ html, marker }) {
  const doc = html === undefined ? document : new DOMParser().parseFromString(html, "text/html");
  const guide = doc.querySelector("#tool-guide");
  return {
    title: doc.title,
    markdown: doc.querySelector('link[rel="alternate"][type="text/markdown"]')?.getAttribute("href"),
    canonical: doc.querySelector('link[rel="canonical"]')?.getAttribute("href"),
    description: doc.querySelector('meta[name="description"]')?.content,
    ogUrl: doc.querySelector('meta[property="og:url"]')?.content,
    schema: JSON.parse(doc.querySelector('script[type="application/ld+json"]').textContent),
    image: doc.querySelector('meta[property="og:image"]')?.content,
    imageAlt: doc.querySelector('meta[property="og:image:alt"]')?.content,
    guide: guide?.textContent.replace(/\s+/g, " ").trim(),
    links: Array.from(doc.querySelectorAll("#tool-guide a"), link => link.getAttribute("href")),
    leaked: [doc.head, guide].some(node => node?.innerHTML.includes(marker)),
  };
}

async function directMetadata(page, path) {
  const response = await page.request.get(path);
  expect(response.status()).toBe(200);
  const metadata = await page.evaluate(routeMetadata, { html: await response.text(), marker });
  for (const field of ["title", "description", "guide"])
    expect(metadata[field], path + " " + field).toMatch(/\S/);
  expect(metadata.canonical).toBe(new URL(path, response.url()).href);
  expect(metadata.markdown).toBe(metadata.canonical + ".md");
  expect(metadata.ogUrl).toBe(metadata.canonical);
  expect(metadata.leaked).toBe(false);
  return metadata;
}

async function checkRoute(page, tool, expected) {
  await expect(page.locator(`main[data-panel="${tool}"]`)).toBeVisible();
  await expect.poll(() => page.evaluate(routeMetadata, { marker })).toEqual(expected);
}

test("@design @desktop Voice metadata and guide follow the drawer and browser Back", async ({ page }) => {
  const voice = await directMetadata(page, "/voice");
  const transcribe = await directMetadata(page, "/transcribe");
  expect(transcribe.imageAlt).toBe("ToolDrawer Speech to Text icon");
  expect(transcribe.guide).not.toBe(voice.guide);

  await page.goto(`/voice?text=${marker}&voice=af_bella`);
  await expect(page.locator("#v-reader")).toHaveText(marker);
  await checkRoute(page, "voice", voice);

  await page.locator("#toolSwitch").click();
  const drawer = page.getByRole("dialog", { name: "Tool drawer" });
  await drawer.locator('button[data-tool="transcribe"]').click();
  await expect(page).toHaveURL("/transcribe");
  await checkRoute(page, "transcribe", transcribe);

  await page.locator("#tx-pickBtn").focus();
  await page.goBack();
  await expect(page).toHaveURL(url => url.pathname === "/voice");
  await checkRoute(page, "voice", voice);
  await expect(page.locator("#toolSwitch")).toBeFocused();
});

test("@design @desktop leaving for a guide or another tool preserves a draft", async ({ page }) => {
  await page.goto("/voice#text=" + marker);
  await expect(page.locator("#v-reader")).toHaveText(marker);

  await page.getByRole("button", { name: "How it works" }).click();
  // The limits and download size sit below the steps, not only in the page source.
  await expect(page.locator("#tool-guide dl")).toBeVisible();
  await expect(page.locator("#tool-guide dl")).toContainText("Quick voices download separately");
  await page.locator("#tool-guide .guide-links > summary").click();
  const opened = page.waitForEvent("popup");
  await page.locator("#tool-guide .guide-links a").first().click();
  const guide = await opened;
  await expect(guide.locator("h1").first()).toHaveText(/\S/);
  expect(guide.url()).not.toContain(marker);
  await guide.close();
  await expect(page.locator("#v-reader")).toHaveText(marker);
  await page.keyboard.press("Escape");

  await page.locator("#toolSwitch").click();
  await page.getByRole("dialog", { name: "Tool drawer" }).locator('button[data-tool="transcribe"]').click();
  await expect(page).toHaveURL("/transcribe");
  await expect(page.locator("#toolSwitch")).toBeFocused();
  await page.goBack();
  await expect(page).toHaveURL("/voice");
  await expect(page.locator("#v-reader")).toHaveText(marker);
});

async function switchTo(page, id) {
  await page.locator("#toolSwitch").press("Enter");
  await page.locator(`#toolDrawer button.dr-item[data-tool="${id}"]`).first().press("Enter");
  await expect(page.locator(`main[data-panel="${id}"]`)).toBeVisible();
}

test("@design task history restores the whole head, help, and exactly one heading", async ({ page }) => {
  const task = "/free-text-to-speech";
  const transcribe = await directMetadata(page, "/transcribe");
  const voice = await directMetadata(page, "/voice");
  await page.goto(task);
  const help = page.getByRole("button", { name: "How it works" });
  await help.click();
  await expect(page.locator("#tool-guide ol")).toBeVisible();
  await expect(page.locator(`#tool-guide a[href="${task}"]`)).toHaveCount(0);
  await page.keyboard.press("Escape");
  const initial = await page.evaluate(routeMetadata, { marker });
  const heading = page.getByRole("heading", { level: 1 });
  await expect(heading).toHaveCount(1);
  await switchTo(page, "transcribe");
  await checkRoute(page, "transcribe", transcribe);
  await expect(heading).toHaveCount(1);
  await expect(page.locator('meta[name="twitter:title"]')).toHaveCount(0);
  await help.click();
  await page.goBack();
  await expect(page.locator("#tx-help")).toBeHidden();
  await checkRoute(page, "voice", initial);
  await expect(heading).toHaveCount(1);
  await expect(page.locator("#search-hero")).toBeVisible();
  await page.goForward();
  await checkRoute(page, "transcribe", transcribe);
  await switchTo(page, "voice");
  await checkRoute(page, "voice", voice);
  await expect(page.locator("#search-hero")).toBeHidden();
  await expect(page.locator("#search-page")).toBeHidden();
  await expect(heading).toHaveCount(1);
  await page.locator("#td-actions").press("Enter");
  await expect(page.locator("#td-commands")).toBeVisible();
  await page.goBack();
  await expect(page.locator("#td-commands")).toBeHidden();
  await checkRoute(page, "transcribe", transcribe);
});

test("@design a late guide cannot overwrite help or metadata after Back", async ({ page }) => {
  const voice = await directMetadata(page, "/voice");
  await page.goto("/voice");
  const held = Promise.withResolvers();
  await page.route("**/guides/transcribe.json", route => held.resolve(route));
  await switchTo(page, "transcribe");
  const route = await held.promise;
  await page.goBack();
  await checkRoute(page, "voice", voice);
  const finished = page.waitForResponse(route.request().url());
  await route.continue();
  await (await finished).finished();
  await page.getByRole("button", { name: "How it works" }).click();
  await expect(page.locator("#tool-guide ol")).toBeVisible();
  await checkRoute(page, "voice", voice);
});

test("@design a missing guide leaves the right address and a way to reopen help", async ({ page }) => {
  const voice = await directMetadata(page, "/voice");
  await page.goto("/voice");
  await page.route("**/guides/transcribe.json", route => route.fulfill({ status: 503 }));
  await switchTo(page, "transcribe");
  await page.getByRole("button", { name: "How it works" }).click();
  const fallback = page.locator('#tool-guide a[href="/transcribe"]');
  await expect(fallback).toBeVisible();
  await expect(fallback).toHaveAttribute("target", "_blank");
  await expect(page).toHaveTitle(/Speech to Text/);
  const address = new URL("/transcribe", page.url()).href;
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", address);
  await expect(page.locator('link[type="text/markdown"]')).toHaveAttribute("href", address + ".md");
  await page.goBack();
  await checkRoute(page, "voice", voice);
});
