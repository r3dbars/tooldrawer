// Correcting captions a sentence at a time, checking the words on the video, then saving them.
// Timed words stand in for the transcriber, so nothing here downloads a model.
import { readFile } from "node:fs/promises";
import { ALL_FORMATS, BufferSource, Input } from "mediabunny";
import { test, expect, download } from "./fixture.mjs";
import { videoStats } from "./helpers/video.mjs";

// "Springfeild" is the mistake to fix. The second sentence starts at 0:02 and ends at 3.9 s.
const WORDS = [
  ["We", 0.2, 0.4], ["met", 0.45, 0.7], ["in", 0.75, 0.9], ["Springfeild.", 0.95, 1.6],
  ["Now", 2.1, 2.35], ["the", 2.4, 2.55], ["counterrevolutionaries", 2.6, 3.4], ["sing.", 3.45, 3.9],
].map(([text, start, end]) => ({ text, start, end }));

// Record the words drawn on the preview and on the exported picture. One entry per painted frame.
function watchCaptions() {
  window.captions = { preview: [], saved: [] };
  const open = new Map();
  for (const type of [CanvasRenderingContext2D, OffscreenCanvasRenderingContext2D]) {
    const draw = type.prototype.fillText;
    type.prototype.fillText = function (text, ...rest) {
      const where = this.canvas instanceof OffscreenCanvas ? "saved" : this.canvas.closest(".cc-stage") && "preview";
      if (where) {
        if (!open.has(where)) {
          open.set(where, []);
          queueMicrotask(() => { window.captions[where].push(open.get(where).join(" ")); open.delete(where); });
        }
        open.get(where).push(text);
      }
      return draw.call(this, text, ...rest);
    };
  }
}

async function openCaptions(page, words = WORDS) {
  await page.addInitScript(watchCaptions);
  await page.goto("/add-captions");
  const panel = page.locator('main[data-panel="add-captions"]'), cc = panel.locator(".cc");
  await panel.locator('input[type="file"]').setInputFiles([
    { name: "clip.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ words })) },
    { name: "clip.mp4", mimeType: "video/mp4", buffer: await readFile("public/examples/story.mp4") },
  ]);
  const button = name => cc.getByRole("button", { name, exact: true });
  await expect(button("Edit text")).toBeVisible();
  await expect.poll(() => cc.locator(".cc-stage video").evaluate(v => v.readyState)).toBeGreaterThan(1);
  const transcript = cc.locator(".cc-transcript");
  return {
    cc, button, sentences: transcript.locator("textarea"),
    timestamp: time => transcript.getByRole("button", { name: time }),
    time: () => cc.locator(".cc-stage video").evaluate(v => v.currentTime),
  };
}

// Select the wrong characters and type over them, one key at a time like a person.
async function correct(page, field, wrong, right) {
  await field.focus();
  await field.evaluate((node, text) => {
    const at = node.value.indexOf(text);
    if (at < 0) throw Error("Not in this sentence: " + text);
    node.setSelectionRange(at, at + text.length);
  }, wrong);
  await page.keyboard.type(right);
  await expect(field, "typing keeps the cursor in the sentence").toBeFocused();
}

// `act` makes the video draw something. Wait until a frame shows `text`.
async function showsOnVideo(page, text, act) {
  await page.evaluate(() => { window.captions.preview = []; });
  await act();
  await expect.poll(() => page.evaluate(() => [...new Set(window.captions.preview)].join("\n")),
    { message: "words on the video" }).toContain(text);
}

// Lists anything a person could not see or read. A short sentence must show whole. A long one may
// scroll, with the end that is being typed in view.
const hidden = (cc, typing = false) => cc.evaluate((root, typing) => {
  const wide = document.documentElement.clientWidth, problems = [];
  if (document.documentElement.scrollWidth > wide) problems.push("page scrolls sideways");
  const keys = [...root.querySelectorAll("button")].filter(b => /^(Style|Edit text|Save video)$/.test(b.textContent.trim()));
  for (const node of [root.querySelector(".cc-stage"), ...keys, ...root.querySelectorAll(".cc-transcript :is(button,textarea)")]) {
    const { left, right, width } = node.getBoundingClientRect(), name = node.value || node.textContent || node.className;
    if (!width || left < 0 || right > wide + 0.5) problems.push("off screen: " + name);
    if (node.tagName !== "TEXTAREA") continue;
    if (width < 160) problems.push("too narrow to read: " + name);
    if (node.scrollWidth > node.clientWidth + 1) problems.push("cut off sideways: " + name);
    const below = node.scrollHeight - node.clientHeight - (typing ? node.scrollTop : 0);
    if (below > 4) problems.push("cut off below: " + name);
  }
  return problems;
}, typing);

for (const [device, use] of [
  ["@mobile 320", { viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true }],
  ["@desktop", { viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false }],
]) test.describe(device, () => {
  test.use(use);
  test("@add-captions sentences are readable, correct the video and survive a style change", async ({ page }) => {
    const { cc, button, sentences, timestamp, time } = await openCaptions(page);
    const press = target => use.hasTouch ? target.tap() : target.click();
    const [first, second] = [sentences.nth(0), sentences.nth(1)];
    // Classic shows the phrase as written, so punctuation and capitals can be checked.
    await press(button("Style"));
    await press(button("Classic"));
    await press(button("Edit text"));

    await expect(sentences).toHaveCount(2);
    await expect(first).toHaveValue("We met in Springfeild.");
    await expect(second).toHaveValue("Now the counterrevolutionaries sing.");
    await expect.poll(() => hidden(cc)).toEqual([]);

    // Choosing a sentence holds the video on it, still in sight.
    await press(second);
    await expect.poll(time).toBeGreaterThan(2);
    expect(await time()).toBeLessThan(4);
    await expect(cc.locator(".cc-stage video")).toHaveJSProperty("paused", true);
    await expect(cc.locator(".cc-stage")).toBeInViewport({ ratio: 0.45 }); // with the page scrolled to its end on a laptop
    await press(first);
    await expect.poll(time).toBeLessThan(1.7);

    await showsOnVideo(page, "We met in Springfield!", () => correct(page, first, "eild.", "ield!"));
    await correct(page, second, "Now", "Now,");
    const corrected = ["We met in Springfield!", "Now, the counterrevolutionaries sing."];
    await expect(first).toHaveValue(corrected[0]);
    await expect(second).toHaveValue(corrected[1]);

    await press(button("Style"));
    await press(button("Karaoke"));
    await expect(button("Karaoke")).toHaveAttribute("aria-pressed", "true");
    await press(button("Edit text"));
    await expect(first).toHaveValue(corrected[0]);
    await expect(second).toHaveValue(corrected[1]);
    await showsOnVideo(page, "Now,", () => press(timestamp(/0:02/)));
    await expect.poll(time).toBeGreaterThan(2);
    await showsOnVideo(page, corrected[0], () => press(timestamp(/0:00/)));

    // A sentence that outgrows its box stays readable at the cursor.
    await correct(page, second, "sing.", "sing about internationalization every single morning before breakfast and again after supper.");
    await expect.poll(() => hidden(cc, true)).toEqual([]);
  });
});

test("@add-captions @mobile the caption and active line stay above a simulated keyboard", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { cc, button, sentences } = await openCaptions(page);
  await button("Edit text").click();
  await sentences.first().click();
  await page.evaluate(() => {
    Object.defineProperty(visualViewport, "height", { configurable: true, value: 400 });
    visualViewport.dispatchEvent(new Event("resize"));
  });
  const visible = () => cc.evaluate(root => {
    const stage = root.querySelector(".cc-stage").getBoundingClientRect();
    const field = root.querySelector("textarea:focus")?.getBoundingClientRect();
    const list = root.querySelector(".cc-transcript").getBoundingClientRect();
    return stage.top >= 0 && stage.height > 70 && field?.top >= Math.max(stage.bottom, list.top)
      && field.bottom <= Math.min(list.bottom, visualViewport.height);
  });
  await expect.poll(visible).toBe(true);
  await sentences.last().focus();
  await expect.poll(visible).toBe(true);
  await sentences.last().press("Enter");
  await page.evaluate(() => {
    delete visualViewport.height;
    visualViewport.dispatchEvent(new Event("resize"));
  });
  await expect(button("Style")).toBeVisible();
  await expect(button("Save video")).toBeEnabled();
});

test("@add-captions checking an edited word stays before the next overlapping sentence", async ({ page }) => {
  const { cc, button, sentences, time } = await openCaptions(page, [
    { text: "Wait.", start: 0.4, end: 0.7 },
    { text: "Next.", start: 0.435, end: 1 },
  ]);
  await button("Edit text").click();
  await sentences.first().fill("Café!");
  await expect.poll(time).toBeGreaterThanOrEqual(0.4);
  expect(await time()).toBeLessThan(0.435);
  await expect(cc.locator(".cc-now mark")).toHaveText("Café!");
  await expect.poll(() => page.evaluate(() => window.captions.preview.at(-1))).toBe("CAFÉ!");
});

test("@add-captions replay stops on the chosen line and normal playback continues", async ({ page }) => {
  const { cc, button, time } = await openCaptions(page);
  await button("Edit text").click();
  await button("Play caption at 0:00").click();
  await expect.poll(time).toBeGreaterThan(1.6);
  await expect(cc.locator("video")).toHaveJSProperty("paused", true);
  expect(await time()).toBeLessThan(2.1);
  await button("Play").click();
  await expect.poll(time).toBeGreaterThan(2.1);
});

test("@add-captions a silent clip needs timed words and saves captions without an audio track", async ({ page }) => {
  const buffer = await readFile("public/examples/story.mp4");
  // Remove the audio track without shifting the picture's byte offsets.
  const track = buffer.lastIndexOf("trak", buffer.indexOf("soun"));
  expect(track).toBeGreaterThan(0);
  buffer.write("free", track);
  const clip = { name: "silent.mp4", mimeType: "video/mp4", buffer };
  const times = { name: "words.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ words: WORDS })) };
  const workers = [];
  page.context().on("request", req => {
    if (/edit-video-runtime\/worker\.js/.test(req.url())) workers.push(req.url());
  });
  await page.goto("/add-captions");
  const panel = page.locator('main[data-panel="add-captions"]'), pick = panel.locator('input[type="file"]');
  const button = name => panel.getByRole("button", { name, exact: true });
  await pick.setInputFiles(clip);
  await expect(panel.locator(".readout")).toContainText("This video has no sound.");
  await pick.setInputFiles([times, clip]);
  await expect(button("Save video")).toBeEnabled();
  await button("Start over").click();
  await pick.setInputFiles([clip, times]);
  await button("Classic").click();
  const bytes = await download(page, button("Save video"), /silent-captioned\.(mp4|webm)$/);
  const saved = new Input({ source: new BufferSource(bytes), formats: ALL_FORMATS });
  try {
    expect(await saved.getPrimaryAudioTrack()).toBeNull();
    expect(await saved.computeDuration()).toBeCloseTo(4.75, 1);
  } finally {
    saved.dispose();
  }
  const [talking, after] = await darkBelow(page, bytes, [1.2, 4.5]);
  expect(talking).toBeGreaterThan(0.05);
  expect(after).toBeLessThan(0.01);
  expect(workers).toEqual([]);
});

test("@add-captions the saved video has the corrected sentences", async ({ page }) => {
  const { button, sentences } = await openCaptions(page);
  await button("Style").click();
  await button("Classic").click();
  await button("Edit text").click();
  await correct(page, sentences.nth(0), "in Springfeild.", "at Springfield!");
  await correct(page, sentences.nth(1), "Now", "Now,");
  // An added word has no time of its own. It must still reach the video.
  await correct(page, sentences.nth(1), " sing.", " can sing.");
  await expect(sentences.nth(1)).toHaveValue("Now, the counterrevolutionaries can sing.");

  const bytes = await download(page, button("Save video"), /clip-captioned\.(mp4|webm)$/);
  // Each Classic frame is a whole phrase, so the phrases in order are the transcript.
  const phrases = await page.evaluate(() => window.captions.saved.filter((text, i, all) => text !== all[i - 1]));
  expect(phrases.join(" ")).toBe("We met at Springfield! Now, the counterrevolutionaries can sing.");

  const stats = await videoStats(page, bytes);
  expect([stats.width, stats.height]).toEqual([800, 450]);
  expect(stats.duration).toBeCloseTo(4.75, 1);
  expect(stats.speech, "silent video").toBeGreaterThan(1);
  // The sample is pale below the radio. Classic's dark box is there while someone talks, then gone.
  const [talking, after] = await darkBelow(page, bytes, [1.2, 4.5]);
  expect(talking, "caption in the saved picture").toBeGreaterThan(0.05);
  expect(after, "caption left on after the last word").toBeLessThan(0.01);
});

// Reopen the saved file and measure how much of the lower quarter is dark at each time.
function darkBelow(page, bytes, times) {
  return page.evaluate(async ({ data, times }) => {
    const video = document.createElement("video");
    video.muted = true;
    const url = URL.createObjectURL(new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))]));
    const event = (name, start) => new Promise((resolve, reject) => {
      video.addEventListener(name, resolve, { once: true });
      video.addEventListener("error", () => reject(Error("The saved video does not open")), { once: true });
      start();
    });
    try {
      await event("loadeddata", () => { video.src = url; });
      const g = new OffscreenCanvas(400, 60).getContext("2d"), shares = [];
      for (const time of times) {
        await event("seeked", () => { video.currentTime = time; });
        g.drawImage(video, 0, video.videoHeight * 0.74, video.videoWidth, video.videoHeight * 0.24, 0, 0, 400, 60);
        const px = g.getImageData(0, 0, 400, 60).data;
        let dark = 0;
        for (let i = 0; i < px.length; i += 4) dark += px[i] + px[i + 1] + px[i + 2] < 240;
        shares.push(dark / (px.length / 4));
      }
      return shares;
    } finally {
      video.removeAttribute("src");
      URL.revokeObjectURL(url);
    }
  }, { data: bytes.toString("base64"), times });
}

test("@add-captions a long caption list fades out until its end, and the line being edited stays clear of the fade", async ({ page }) => {
  await page.goto("/add-captions");
  const panel = page.locator('main[data-panel="add-captions"]'), list = panel.locator(".cc-transcript");
  const words = Array.from({ length: 24 }, (_, i) => ({ text: i % 2 ? "kite." : "Red", start: 0.1 + i * 0.18, end: 0.25 + i * 0.18 }));
  await panel.locator('input[type="file"]').setInputFiles([
    { name: "clip.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(words)) },
    { name: "clip.mp4", mimeType: "video/mp4", buffer: await readFile("public/examples/story.mp4") },
  ]);
  await panel.getByRole("button", { name: "Edit text", exact: true }).click();
  await expect(list).toHaveClass(/has-more/);
  const lines = list.locator("textarea");
  for (let i = 0; i < await lines.count(); i++) {
    await lines.nth(i).focus();
    await expect.poll(() => list.evaluate(box => {
      const row = document.activeElement.closest(".cc-row").getBoundingClientRect(), { top, bottom } = box.getBoundingClientRect();
      return row.top >= top - 1 && row.bottom <= bottom - (box.classList.contains("has-more") ? 39 : -1);
    }), { message: "line " + (i + 1) }).toBe(true);
  }
  await list.evaluate(box => { box.scrollTop = box.scrollHeight; });
  await expect(list).not.toHaveClass(/has-more/);
});
