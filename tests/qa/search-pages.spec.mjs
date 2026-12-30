import { qaRunHeaders } from "../../scripts/loop/qa-run.mjs";
import { SEARCH_PATHS } from "../../src/search-paths.js";
import { TOOL_REGISTRY } from "../../src/tools/registry.js";
import { test, expect, download } from "./fixture.mjs";

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

for (const [path, [id]] of Object.entries(SEARCH_PATHS)) {
  test(`@site @search-pages ${path} opens the ${id} panel on a phone`, async ({ page }) => {
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(path + "?via=hn");
    const panel = page.locator("main:visible");
    await expect(panel).toHaveAttribute("data-panel", id);
    await expect(panel.getByRole("button").first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    expect(errors).toEqual([]);
  });
}

test("@site @search-pages guide links open the intended tool panel", async ({ page, baseURL }) => {
  await page.setExtraHTTPHeaders(qaRunHeaders());
  // Navigation needs no model weights.
  await page.route("**/*", route => new URL(route.request().url()).origin === baseURL
    ? route.continue() : route.abort());
  for (const [from, to, panel] of [
    ["/clean-voice-memo", "/transcribe", "transcribe"],
    ["/record-draft", "/voice", "voice"],
    ["/transparent-sticker", "/upscale", "upscale"],
    ["/video-dialogue", "/add-captions", "add-captions"],
    ["/meeting-action-items", "/identify-speakers-in-audio", "identify-speakers"],
    ["/shorten-podcast-pauses", "/local-subtitles", "transcribe"],
    ["/remove-filler-words", "/reframe-video", "reframe-video"],
  ]) {
    await page.goto(from + "?td_probe=audit");
    const link = page.locator(`#search-page a[href="${to}"]`);
    await expect(link).toHaveCount(1);
    await link.click();
    await expect(page).toHaveURL(url => url.pathname === to);
    await expect(page.locator("main:visible")).toHaveAttribute("data-panel", panel);
  }
});

test("@site @search-pages keyboard users can reach related guides and return to Help on a narrow screen", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto("/who-is-speaking");
  const help = page.getByRole("button", { name: "How it works" });
  await help.press("Enter");
  const dialog = page.getByRole("dialog", { name: "How it works" });
  const guides = dialog.locator(".guide-links");
  await expect(guides.locator("summary")).toBeVisible();
  // The steps above can hold links of their own.
  const summary = guides.locator("summary");
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press("Tab");
    if (await summary.evaluate(el => el === document.activeElement)) break;
  }
  await expect(summary).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(guides.locator('a[href="/who-is-speaking"]')).toHaveCount(0);
  await page.keyboard.press("Tab");
  const related = guides.locator('a[href="/identify-speakers-in-audio"]');
  await expect(related).toBeFocused();
  await expect(related).toBeInViewport();
  for (const link of await guides.getByRole("link").all()) {
    const box = await link.boundingBox();
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(help).toBeFocused();
});

test("@site @search-pages @upscale a transparent 128 px icon saves at 512 px", async ({ page }) => {
  await page.goto("/upscale-small-image");
  const panel = page.locator('main[data-panel="upscale"]:visible');
  const icon = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 128;
    const g = canvas.getContext("2d");
    g.fillStyle = "#008877";
    g.fillRect(32, 32, 64, 64);
    return canvas.toDataURL().split(",")[1];
  });
  await panel.locator('input[type="file"]').setInputFiles({
    name: "square.png", mimeType: "image/png", buffer: Buffer.from(icon, "base64"),
  });
  const save = panel.getByRole("button", { name: "Save PNG", exact: true });
  await expect(save).toBeEnabled({ timeout: 120_000 });
  const png = await download(page, save, /square-upscaled\.png$/);
  const result = await page.evaluate(async data => {
    const image = await createImageBitmap(await (await fetch("data:image/png;base64," + data)).blob());
    const g = new OffscreenCanvas(image.width, image.height).getContext("2d");
    g.drawImage(image, 0, 0);
    return [image.width, image.height, g.getImageData(0, 0, 1, 1).data[3], g.getImageData(256, 256, 1, 1).data[3]];
  }, png.toString("base64"));
  expect(result).toEqual([512, 512, 0, 255]);
});

test("@site @search-pages benchmark links to each working tool at narrow and desktop widths", async ({ page }) => {
  const response = await page.goto("/local-model-benchmarks.html?td_probe=audit");
  expect(response.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("local AI models");
  // The page measures speech and photo models. It has no video results.
  for (const { id } of TOOL_REGISTRY.filter(t => t.category === "images" || t.category === "audio")) {
    await expect(page.locator('main a[href="/' + id + '"]')).toBeVisible();
  }
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    // Links side by side must stay apart.
    const links = await page.locator("header a").evaluateAll(all => all.map(link => link.getBoundingClientRect().toJSON()));
    expect(links.length).toBeGreaterThan(1);
    links.slice(1).forEach((next, i) => {
      if (next.top < links[i].bottom && next.bottom > links[i].top) expect(next.left - links[i].right).toBeGreaterThanOrEqual(3);
    });
  }
});

test("@site model directory filters by task, license and text without sending queries", async ({ page }) => {
  await page.goto("/local-models.html");
  const cards = page.locator("article");
  await expect.poll(() => cards.count()).toBeGreaterThan(199);
  // A short first batch, with the rest one press away.
  await expect(page.locator("article:visible")).toHaveCount(25);
  await page.getByRole("button", {name:"Show more models"}).click();
  await expect(page.locator("article:visible")).toHaveCount(50);
  const requests = [];
  page.on("request", r => requests.push(r.url()));
  await page.getByRole("searchbox").fill("kokoro-82m-v1.0-onnx");
  await page.getByRole("combobox", {name:"Task",exact:true}).selectOption("text-to-speech");
  await page.getByRole("combobox", {name:"License tag",exact:true}).selectOption("apache-2.0");
  await expect(page.getByText(/11 errors in 265 words/)).toBeVisible();
  // The menus survive a reload. Search words never reach the address.
  expect(new URL(page.url()).search).toBe("?task=text-to-speech&license=apache-2.0");
  for (const width of [320,390,1280]) {
    await page.setViewportSize({width,height:844});
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await page.getByRole("searchbox").fill("fictional-query");
  await expect(page.getByText(/No matches/)).toBeVisible();
  expect(requests.some(url => url.includes("fictional-query"))).toBe(false);
  expect(page.url()).not.toContain("fictional-query");
  await page.reload();
  await expect(page.getByRole("combobox", {name:"Task",exact:true})).toHaveValue("text-to-speech");
  await expect(page.getByRole("combobox", {name:"License tag",exact:true})).toHaveValue("apache-2.0");
});
