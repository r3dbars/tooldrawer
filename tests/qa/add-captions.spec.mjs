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
  await expect(panel.getByText("This video has no sound. Choose one where someone is talking.")).toBeVisible();
  await input.setInputFiles([video, { ...video, name: "second.mp4" }]);
  await expect(panel.getByText("Choose one video at a time.")).toBeVisible();
  // The words file is named only to someone who chose one.
  await input.setInputFiles([words(Buffer.from("[]"))]);
  await expect(panel.getByText("Choose one video, optionally with its timed words JSON file.")).toBeVisible();
  await input.setInputFiles([video, words(Buffer.from("{"))]);
  await expect(panel.getByText(/Could not read timed words.*valid JSON/)).toBeVisible();
  await input.setInputFiles([video, words(Buffer.alloc(4_000_001))]);
  await expect(panel.getByText(/timed words JSON file up to 4 MB/)).toBeVisible();
  await input.setInputFiles([video, words(Buffer.from(JSON.stringify([{ text: "Hello", start: 0.2, end: 1.1 }])))]);
  await expect(panel.getByRole("button", { name: "Save video", exact: true })).toBeEnabled();
});

test("@add-captions a long video name leaves room for result controls at 320px with large text", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/add-captions");
  await page.addStyleTag({ content: `
    .studio .filename, .studio .filename + button, .studio .transport .cap { font-size: 28px !important }
  ` });
  const panel = page.locator('main[data-panel="add-captions"]');
  const name = "fieldrecording".repeat(12) + ".mp4";
  await panel.locator('input[type="file"]').setInputFiles([
    { name: "words.json", mimeType: "application/json", buffer: Buffer.from('[{"text":"Hello","start":0.2,"end":1.1}]') },
    { name, mimeType: "video/mp4", buffer: await readFile("public/examples/story.mp4") },
  ]);
  const save = panel.getByRole("button", { name: "Save video", exact: true });
  const reset = panel.getByRole("button", { name: "Start over", exact: true });
  await expect(save).toBeEnabled();
  const filename = panel.locator(".filename");
  await expect(filename).toHaveText(name);
  await page.evaluate(() => document.fonts.ready.then(() => {}));
  expect(await filename.evaluate(el => el.clientWidth > 0 && el.scrollWidth > el.clientWidth &&
    getComputedStyle(el).textOverflow === "ellipsis")).toBe(true);
  for (const key of [save, reset]) {
    await expect(key).toBeVisible();
    const box = await key.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(320);
    expect(box.height).toBeGreaterThanOrEqual(44);
    await key.click({ trial: true });
  }
  await reset.click();
  await expect(panel.getByRole("button", { name: "Try a sample" })).toBeVisible();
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

test("@add-captions @mobile a sideways phone shows whole words in the style samples", async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto("/add-captions");
  const panel = page.locator('main[data-panel="add-captions"]');
  await panel.getByRole("button", { name: "Try a sample", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Save video", exact: true })).toBeEnabled({ timeout: 60_000 });
  await expect(panel.locator(".cc-tall")).toBeVisible();
  const faces = await panel.locator(".cc-face").evaluateAll(list => list.map(face => face.getBoundingClientRect().height));
  expect(faces).toHaveLength(6);
  for (const height of faces) expect(height).toBeGreaterThan(32);
});

test("@add-captions @mobile on a sideways phone a wide video stays beside its styles, and turning it back stacks them", async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  const { panel } = await openWide(page);
  const boxes = () => panel.evaluate(root => [".cc-stage", ".cc-grid"].map(name => {
    const { left, right, top, bottom } = root.querySelector(name).getBoundingClientRect();
    return { left, right, top, bottom };
  }));
  await expect(panel.locator(".cc-tall")).toBeVisible();
  await panel.getByRole("button", { name: "Editorial", exact: true }).click();
  const [stage, grid] = await boxes();
  expect(stage.right).toBeLessThan(grid.left);
  expect(stage.top).toBeGreaterThanOrEqual(0);
  expect(stage.bottom).toBeLessThanOrEqual(390);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(panel.locator(".cc-tall")).toHaveCount(0);
  const [above, below] = await boxes();
  expect(above.bottom).toBeLessThan(below.top);
});

test("@add-captions the words drag up or down, by hand or by keyboard, and the saved video matches", async ({ page }) => {
  const { panel, button, words } = await openWide(page);
  const stage = panel.locator(".cc-stage"), video = panel.locator(".cc video");
  // The middle of the words, from the top of the picture.
  const start = await middle(page);
  expect(start).toBeGreaterThan(0.8);
  const box = await stage.boundingBox(), x = box.x + box.width / 2;
  await page.mouse.move(x, box.y + box.height * start);
  await page.mouse.down();
  await page.mouse.move(x, box.y + box.height * 0.4, { steps: 6 });
  await page.mouse.move(x, box.y + box.height * 0.25, { steps: 4 });
  await page.mouse.up();
  await expect(video).toHaveJSProperty("paused", true);
  expect(await middle(page)).toBeCloseTo(0.25, 1);
  await words.press("ArrowDown");
  const shown = await middle(page);
  expect(shown).toBeCloseTo(0.27, 1);
  await expect(words).toHaveAttribute("aria-valuenow", String(Math.round(100 - 100 * shown)));
  // The place is an edit, so leaving asks first.
  await button("Start over").click();
  await page.getByRole("button", { name: "Keep editing" }).click();
  const save = button("Save video");
  const bytes = await download(page, save, /clip-captioned\.(mp4|webm)$/);
  expect(await middle(page, bytes), "the saved words sit where the preview showed them").toBeCloseTo(shown, 2);
  await expect(panel.locator(".cc-note")).toHaveText("");
  // A new place makes a new file.
  await words.press("End");
  await expect.poll(() => save.getAttribute("data-saved"), { timeout: 10_000 }).toBeNull();
  const top = await middle(page);
  expect(top).toBeLessThan(0.15);
  expect(await middle(page, await download(page, save, /clip-captioned\.(mp4|webm)$/))).toBeCloseTo(top, 2);
  // A tap on the picture, or on the words, still plays.
  await stage.click({ position: { x: 20, y: 20 } });
  await expect(video).toHaveJSProperty("paused", false);
  await stage.click({ position: { x: 20, y: 20 } });
  await expect(video).toHaveJSProperty("paused", true);
});

test("@add-captions @mobile a finger on the words moves them, and beside them it scrolls the page", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 640 });
  const { panel } = await openWide(page);
  const cdp = await page.context().newCDPSession(page);
  const box = async () => { const b = await panel.locator(".cc-stage").boundingBox(); return b; };
  const swipe = async (x, from, to) => {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: from }] });
    for (let i = 1; i <= 8; i++) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: from + (to - from) * i / 8 }] });
      await page.waitForTimeout(20);
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForTimeout(300);
  };
  await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
  let stage = await box();
  const start = await middle(page), scroll = () => page.evaluate(() => scrollY);
  await swipe(stage.x + stage.width / 2, stage.y + stage.height * start, stage.y + stage.height * 0.3);
  expect(await scroll(), "the page stays still").toBe(0);
  const moved = await middle(page);
  expect(moved).toBeCloseTo(0.3, 1);
  await swipe(stage.x + 16, stage.y + stage.height * 0.9, stage.y + stage.height * 0.9 - 120);
  expect(await scroll(), "the page scrolls").toBeGreaterThan(40);
  expect(await middle(page)).toBeCloseTo(moved, 2);
  await expect(panel.locator(".cc video")).toHaveJSProperty("paused", true);
});

// A wide clip with one short timed caption in Classic.
async function openWide(page) {
  await page.goto("/add-captions");
  const panel = page.locator('main[data-panel="add-captions"]');
  await panel.locator('input[type="file"]').setInputFiles([
    { name: "clip.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify([{ text: "Hello", start: 0.2, end: 0.7 }, { text: "there.", start: 0.8, end: 4.5 }])) },
    { name: "clip.mp4", mimeType: "video/mp4", buffer: await readFile("public/examples/story.mp4") },
  ]);
  const button = name => panel.getByRole("button", { name, exact: true });
  await expect(button("Save video")).toBeEnabled();
  await button("Classic").click();
  await expect.poll(() => panel.locator(".cc video").evaluate(v => v.readyState > 1 && !v.seeking)).toBe(true);
  return { panel, button, words: panel.getByRole("slider", { name: "Caption position", exact: true }) };
}

// How far down the caption is, from 0 to 1: in the preview, or in a saved file at one second.
// It looks only at what the caption changed. The clip has dark parts of its own, such as
// the radio's speaker, so the saved frame is compared with the same frame of the clip.
function middle(page, bytes) {
  return page.evaluate(async data => {
    const width = 800, height = 450;
    const pixels = picture => {
      const g = new OffscreenCanvas(width, height).getContext("2d");
      g.fillStyle = "#fff";
      g.fillRect(0, 0, width, height);
      if (picture) g.drawImage(picture, 0, 0, width, height);
      return g.getImageData(0, 0, width, height).data;
    };
    const frame = async blob => {
      const video = document.createElement("video"), url = URL.createObjectURL(blob);
      video.muted = true;
      await new Promise((done, fail) => { video.onloadeddata = done; video.onerror = () => fail(Error("The video does not open")); video.src = url; });
      await new Promise(done => { video.onseeked = done; video.currentTime = 1; });
      const shown = pixels(video);
      URL.revokeObjectURL(url);
      return shown;
    };
    const [before, after] = data ? await Promise.all([
      fetch("/examples/story.mp4").then(r => r.blob()).then(frame),
      frame(new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))])),
    ]) : [pixels(), pixels(document.querySelector(".cc-frame canvas"))];
    const rows = [];
    for (let y = 0; y < height; y++) {
      let changed = 0;
      for (let i = 4 * y * width; i < 4 * (y + 1) * width; i += 4)
        changed += Math.abs(before[i] - after[i]) + Math.abs(before[i + 1] - after[i + 1]) + Math.abs(before[i + 2] - after[i + 2]) > 120;
      if (changed > 40) rows.push(y);
    }
    if (!rows.length) throw Error("No caption found");
    return (rows[0] + rows.at(-1) + 1) / 2 / height;
  }, bytes?.toString("base64"));
}
