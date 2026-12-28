import { readFile } from "node:fs/promises";
import { test, expect, download } from "./fixture.mjs";
import { EDIT_VIDEO_READY, videoStats } from "./helpers/video.mjs";

test("@add-captions a silent video can be retried with a timed words file", async ({ page }) => {
  const buffer = await readFile("public/examples/story.mp4");
  // Preserve every picture and byte offset while hiding the sound track.
  const sound = buffer.lastIndexOf("trak", buffer.indexOf("soun"));
  expect(sound).toBeGreaterThan(0);
  buffer.write("free", sound);
  await page.goto("/add-captions");
  const panel = page.locator('main[data-panel="add-captions"]');
  const input = panel.locator('input[type="file"]');
  const video = { name: "clip.mp4", mimeType: "video/mp4", buffer };
  const words = buffer => ({ name: "words.json", mimeType: "application/json", buffer });
  await input.setInputFiles(video);
  await expect(panel.getByText(/no audio track.*timed words JSON file together/)).toBeVisible();
  await input.setInputFiles([video, words(Buffer.from("{"))]);
  await expect(panel.getByText(/Could not read timed words.*valid JSON/)).toBeVisible();
  await input.setInputFiles([video, words(Buffer.alloc(4_000_001))]);
  await expect(panel.getByText(/timed words JSON file up to 4 MB/)).toBeVisible();
  await input.setInputFiles([video, words(Buffer.from(JSON.stringify([{ text: "Hello", start: 0.2, end: 1.1 }])))]);
  await expect(panel.getByRole("button", { name: "Save video", exact: true })).toBeEnabled();
});

test("@add-captions timed words follow the edited video without requesting a model", async ({ page }) => {
  const requests = [];
  page.on("request", req => {
    if (/huggingface\.co|models\.tooldrawer\.app|edit-video-runtime\/worker\.js/.test(req.url())) requests.push(req.url());
  });
  await page.goto("/add-captions");
  const panel = page.locator('main[data-panel="add-captions"]');
  const button = name => panel.getByRole("button", { name, exact: true });
  const video = { name: "clip.mp4", mimeType: "video/mp4", buffer: await readFile("public/examples/story.mp4") };
  const open = end => panel.locator('input[type="file"]').setInputFiles([{
    name: "clip.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ words: [{ text: "Hello", start: 0.3000004, end: 0.75 }, { text: "there.", start: 1.2, end }] })),
  }, video]);
  await open(30);
  await expect(panel.getByText(/Choose timed words for this video/)).toBeVisible();
  await open(1.8);
  // Chrome rounds a seek to 0.3000004 down to 0.3, just before "Hello".
  await expect.poll(() => panel.locator(".cc-frame").evaluate(frame => {
    const video = frame.querySelector("video"), layer = frame.querySelector("canvas");
    return video.readyState >= 2 && !video.seeking && video.paused &&
      layer.getContext("2d").getImageData(0, 0, layer.width, layer.height).data.some((v, i) => i % 4 === 3 && v);
  })).toBe(true);
  await button("Edit text").click();
  const sentence = panel.getByRole("textbox", { name: /Caption 1 at/ });
  await expect(sentence).toHaveValue("Hello there.");
  await sentence.press("End");
  await expect.poll(() => panel.locator("video").evaluate(v => v.currentTime)).toBeCloseTo(1.2, 1);
  await sentence.fill("");
  await expect(button("Save video")).toBeDisabled();
  await sentence.press("ControlOrMeta+z");
  await expect(sentence).toHaveValue("Hello there.");
  await button("Style").click();
  await button("Sky").click();
  await button("Start over").click();
  await page.getByRole("button", { name: "Keep editing" }).click();
  const stats = await videoStats(page, await download(page, button("Save video"), /clip-captioned\.(mp4|webm)$/));
  expect([stats.width, stats.height]).toEqual([800, 450]);
  expect(stats.duration).toBeCloseTo(4.75, 1);
  await button("Start over").click();
  await expect(button("Try a sample")).toBeVisible();
  expect(requests).toEqual([]);
});

test("@add-captions a same-name replacement uses its own speech after the prepared sample", { tag: "@required" }, async ({ page }) => {
  test.setTimeout(EDIT_VIDEO_READY);
  const speech = [];
  page.context().on("request", req => {
    if (/huggingface\.co\/.*cohere-transcribe/.test(req.url())) speech.push(req.url());
  });
  await page.goto("/add-captions");
  const panel = page.locator('main[data-panel="add-captions"]');
  const button = name => panel.getByRole("button", { name, exact: true });
  await expect(page.locator(".model-note")).toContainText("MB download");
  await button("Try a sample").click();
  await expect(panel.locator(".cc-note")).toContainText("comes with timed words");
  expect(speech).toEqual([]);
  await panel.locator('input[type="file"]').setInputFiles({
    name: "Sample video.mp4", mimeType: "video/mp4", buffer: await readFile("public/examples/story.mp4"),
  });
  await expect.poll(() => speech.length).toBeGreaterThan(0);
  await expect(panel.locator(".cc-note")).toHaveText("", { timeout: EDIT_VIDEO_READY });
  await button("Edit text").click();
  const text = await panel.locator(".cc-transcript textarea").evaluateAll(items => items.map(x => x.value).join(" "));
  expect(text).toMatch(/red kite flew across the sky/i);
  expect(text).not.toMatch(/podcast|closet|studio/i);
  expect(new Set(speech).size).toBe(speech.length);
  const count = speech.length;
  await button("Start over").click();
  await button("Try a sample").click();
  await expect(panel.locator(".cc-note")).toContainText("comes with timed words");
  await button("Edit text").click();
  await expect(panel.locator(".cc-transcript textarea").first()).toHaveValue("We started this podcast in a closet.");
  expect(speech).toHaveLength(count);
});

test.describe("mobile sample", () => {
  test.use({ isMobile: true, hasTouch: true, deviceScaleFactor: 2, viewport: { width: 360, height: 740 },
    userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36" });

  test("@mobile @add-captions no download or meter on an ordinary connection", async ({ page }) => {
    const requests = [];
    await page.context().route(/huggingface\.co|models\.tooldrawer\.app|edit-video-runtime\/worker\.js/, route => {
      requests.push(route.request().url());
      return route.abort();
    });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "connection", { value: { effectiveType: "4g", saveData: false } });
      window.sawDownload = false;
      new MutationObserver(() => {
        if (document.querySelector(".open-download:not([hidden]), .model-progress")) window.sawDownload = true;
      }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "class"] });
    });
    await page.goto("/add-captions");
    await expect(page.locator(".model-note")).toContainText("MB download");
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(1000);
    expect(requests).toEqual([]);
    expect(await page.evaluate(() => window.sawDownload)).toBe(false);
    const start = Date.now();
    await page.getByRole("button", { name: "Try a sample" }).click();
    await expect(page.locator(".cc-note")).toContainText("comes with timed words");
    await expect.poll(() => page.locator(".cc video").evaluate(v => v.readyState)).toBeGreaterThan(1);
    const elapsed = Date.now() - start;
    expect(requests).toEqual([]);
    expect(await page.evaluate(() => window.sawDownload)).toBe(false);
    await test.info().attach("sample.json", { contentType: "application/json",
      body: JSON.stringify({ previewMs: elapsed, modelRequests: requests.length, downloadMeter: false }) });
  });
});
