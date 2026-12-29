import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { test, expect, rpc, download } from "./fixture.mjs";
import { SCENES, SEEING_WORKER, STUB_WORKER, clipEnds, near, openColours, pictureColour } from "./helpers/moments.mjs";
import { videoStats } from "./helpers/video.mjs";
import { momentsFromList } from "../../scripts/parity/moments-list.mjs";

async function routeMomentsWorker(page) {
  if (process.env.QA_MODEL_CACHE === "1") return;
  await page.context().route(/\/edit-video-runtime\/moments-worker\.js(?:\?|$)/, route =>
    route.fulfill({
      contentType: "text/javascript",
      body: STUB_WORKER,
      headers: {
        "access-control-allow-origin": "*",
        "cross-origin-resource-policy": "cross-origin",
        "cross-origin-embedder-policy": "require-corp",
      },
    }),
  );
}

const savedList = async (page, panel) =>
  momentsFromList(await download(page, panel.getByRole("button", { name: "Save list", exact: true }), /-moments\.csv$/));

test("Find Video Moments runs the sample, ranks scenes, searches by query, supports keyboard and fits mobile", { tag: ["@find-moments", "@required"] }, async ({ page }) => {
  await routeMomentsWorker(page);
  await page.goto("/find-moments");
  const panel = page.locator('main[data-panel="find-moments"]');
  await expect(panel.getByRole("button", { name: "Choose a video", exact: true })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Try a sample", exact: true })).toBeVisible();

  await panel.getByRole("button", { name: "Try a sample", exact: true }).click();
  await expect(panel.locator("article.fm-card").first()).toBeVisible({ timeout: 30_000 });
  const query = panel.locator(".fm-query");
  await expect(query).toBeVisible();
  await expect(query).toHaveAttribute("placeholder", "Try “red sneaker”");
  await expect(query).toHaveValue("");
  await expect(panel.getByRole("button", { name: "Best moments" })).toHaveAttribute("aria-pressed", "true");
  // The player already shows the picked moment, not the start of the video.
  const [best] = await savedList(page, panel);
  await expect.poll(() => panel.locator(".fm-video").evaluate(node => node.currentTime)).toBeCloseTo(best.peakSec, 1);

  // No nested buttons inside interactive roles or buttons.
  expect(await panel.locator('button button, [role="button"] button').count()).toBe(0);

  // Query search using .fm-query input.
  await query.fill("red sneaker");
  await panel.getByRole("button", { name: "Find", exact: true }).click();
  await expect(panel.locator(".fm-summary")).toHaveText(/^\d+ moments? found$/);

  // The paused player shows the picture on the first card, and Play starts at the clip's beginning.
  const video = panel.locator(".fm-video"), at = () => video.evaluate(node => node.currentTime);
  const [first] = await savedList(page, panel);
  expect(first.peakSec).toBeGreaterThan(first.start);
  await expect.poll(at).toBeCloseTo(first.peakSec, 1);
  const played = video.evaluate(node => new Promise(done => node.addEventListener("play", () => done(node.currentTime), { once: true })));
  await panel.getByRole("button", { name: "Play", exact: true }).click();
  expect(await played).toBeLessThan(first.peakSec);
  await panel.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(panel.locator("article.fm-card").first()).toBeVisible();
  expect(first.peakSec).toBeGreaterThanOrEqual(0);
  expect(first.peakSec).toBeLessThan(3);
  const clip = await download(page, panel.getByRole("button", { name: "Save clip", exact: true }), /\.(mp4|webm)$/);
  const stats = await videoStats(page, clip);
  // Saving settles the clip on its cuts, so read the list after it.
  const { start, end } = (await savedList(page, panel))[0];
  expect(Math.abs(stats.duration - (end - start)), "within one sample video frame").toBeLessThan(1 / 12);
  expect(Math.abs(stats.sound - stats.duration)).toBeLessThan(1 / 12);
  // An exact clip is shorter than one with extra seconds, so ask for a share of it.
  expect(stats.speech, "the sample's tones are still audible").toBeGreaterThan(stats.duration / 4);
  expect(stats.contrast).toBeGreaterThan(5);

  // Keyboard access: choose a moment. The save buttons above the list act on it and hold still.
  const firstMain = panel.locator("article.fm-card .fm-card-main").first();
  await firstMain.focus();
  await expect(firstMain).toBeFocused();
  const saveFrameBtn = panel.getByRole("button", { name: "Save frame", exact: true });
  const before = await saveFrameBtn.boundingBox();
  await page.keyboard.press("Enter");
  await expect(firstMain).toHaveAttribute("aria-pressed", "true");
  await expect(saveFrameBtn).toBeEnabled();
  expect((await saveFrameBtn.boundingBox()).y).toBe(before.y);

  // A search picks Exact by itself. A choice made by hand then stays through the next search.
  const exact = panel.getByRole("button", { name: "Exact clip, only the scene" });
  await expect(exact).toHaveAttribute("aria-pressed", "true");
  await panel.getByRole("button", { name: "Best moments" }).click();
  await expect(exact).toHaveAttribute("aria-pressed", "false");

  // Clip window selector switches cleanly.
  await panel.getByRole("button", { name: "Clip window plus or minus 5 seconds" }).click();
  await expect(panel.getByRole("button", { name: "Clip window plus or minus 5 seconds" })).toHaveAttribute("aria-pressed", "true");
  await query.fill("red sneaker");
  await panel.getByRole("button", { name: "Find", exact: true }).click();
  await expect(panel.locator(".fm-summary")).not.toContainText("best");
  await expect(exact).toHaveAttribute("aria-pressed", "false");

  await page.setViewportSize({ width: 320, height: 700 });
  // Copy says Copied without moving the key beside it.
  const copy = panel.locator(".fm-exports .fm-copy"), list = panel.getByRole("button", { name: "Save list", exact: true });
  const x = (await list.boundingBox()).x;
  await copy.click();
  await expect(copy).not.toHaveText("Copy timestamps");
  expect((await list.boundingBox()).x).toBe(x);

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(2);

  // A personal upload can have the same name as the generated sample.
  await panel.locator('input[accept="video/*"]').setInputFiles({
    name: "Sample video.mp4", mimeType: "video/mp4", buffer: await readFile("public/examples/story.mp4"),
  });
  await expect(query).toHaveAttribute("placeholder", "Describe what you’d see", { timeout: 30_000 });
  await expect(query).toHaveValue("");
});

test("Dropping a photo on the results takes the drop screen away", { tag: ["@find-moments", "@site"] }, async ({ page }) => {
  await routeMomentsWorker(page);
  await page.goto("/find-moments");
  const panel = page.locator('main[data-panel="find-moments"]');
  await panel.getByRole("button", { name: "Try a sample", exact: true }).click();
  await expect(panel.locator("article.fm-card").first()).toBeVisible({ timeout: 30_000 });
  const drag = type => panel.locator(".fm").evaluate(async (node, type) => {
    if (!window.photo) {
      const canvas = Object.assign(document.createElement("canvas"), { width: 64, height: 64 });
      canvas.getContext("2d").fillRect(0, 0, 64, 64);
      window.photo = new DataTransfer();
      window.photo.items.add(new File([await new Promise(done => canvas.toBlob(done))], "holiday.png", { type: "image/png" }));
    }
    node.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: window.photo }));
  }, type);
  await drag("dragenter");
  await expect(page.locator("#dropzone")).toHaveClass(/show/);
  await drag("dragover");
  await drag("drop");
  await expect(page.locator("#dropzone")).not.toHaveClass(/show/);
  await expect(panel.locator(".fm-ref-chip")).toContainText("holiday.png");
  await expect(panel.locator(".fm")).toBeVisible();
});

test("Find Video Moments opens inside the hosted MCP chat panel", { tag: ["@find-moments", "@required", "@directory-acceptance"] }, async ({ page, request }) => {
  const { resources } = await rpc(request, "resources/list", {}, { "User-Agent": "Claude-local-QA" });
  const { contents } = await rpc(request, "resources/read", { uri: resources[0].uri }, { "User-Agent": "Claude-local-QA" });
  const call = await rpc(request, "tools/call", { name: "find_moments", arguments: {} }, { "User-Agent": "Claude-local-QA" });
  expect(call.isError).not.toBe(true);
  await page.setContent(contents[0].text, { waitUntil: "domcontentloaded" });
  await expect(page.locator("#toolSwitch")).toBeVisible({ timeout: 15_000 });
});

test("Cancelling during video search setup discards the prepared frames", { tag: ["@find-moments", "@site"] }, async ({ page }) => {
  // Hold init after the weights arrive. A real video can seek and draw, but
  // neither the full audio read nor inference should start before ready.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "deviceMemory", { value: 8 });
    Object.defineProperty(navigator, "maxTouchPoints", { value: 0 });
    window.scanLog = [];
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (...args) {
      if (this.canvas.width === 224) window.scanLog.push("frame");
      return draw.apply(this, args);
    };
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function () {
      window.scanLog.push("audio");
      return read.call(this);
    };
    window.Worker = class extends Worker {
      postMessage(message, ...args) {
        if (message?.type === "init") {
          this.dispatchEvent(new MessageEvent("message", { data: { type: "progress", stage: "model_session" } }));
          return;
        }
        window.scanLog.push(message.type);
        super.postMessage(message, ...args);
      }
      terminate() {
        window.scanLog.push("stop");
        super.terminate();
      }
    };
  });
  await page.goto("/find-moments");
  const panel = page.locator('main[data-panel="find-moments"]');
  await panel.locator('input[type=file]').first().setInputFiles("public/examples/story.mp4");
  const frames = Array(5).fill("frame");
  await expect.poll(() => page.evaluate(() => window.scanLog)).toEqual(frames);
  await panel.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.scanLog)).toEqual([...frames, "stop"]);
  await expect(panel.locator(".fm")).toHaveCount(0);
});

test("the seek bar stays usable between markers and saving a frame leaves playback alone", { tag: ["@find-moments", "@site", "@mobile"] }, async ({ page }) => {
  await routeMomentsWorker(page);
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto("/find-moments");
  const panel = page.locator('main[data-panel="find-moments"]');
  const button = name => panel.getByRole("button", { name, exact: true });
  await button("Try a sample").click();
  const scrub = panel.getByRole("slider", { name: "Seek video" });
  const player = panel.locator(".fm-video");
  await expect(scrub).toBeAttached({ timeout: 30_000 });
  await scrub.scrollIntoViewIfNeeded();
  // Check the whole centerline. On a small screen three overlapping 44 px
  // marker buttons used to intercept nearly every attempt to seek.
  const visible = await scrub.evaluate(input => {
    const { x, y, width, height } = input.getBoundingClientRect();
    return Array.from({ length: 20 }, (_, i) => document.elementFromPoint(x + width * (i + 0.5) / 20, y + height / 2) === input);
  });
  expect(visible.every(Boolean)).toBe(true);
  await scrub.tap();
  await expect.poll(() => player.evaluate(v => v.currentTime / v.duration)).toBeCloseTo(0.5, 1);
  await expect(player).toHaveJSProperty("paused", true);
  await scrub.press("Home");
  await expect(player).toHaveJSProperty("currentTime", 0);
  await scrub.press("End");
  await expect.poll(() => player.evaluate(v => v.currentTime / v.duration)).toBeCloseTo(1, 2);
  await scrub.press("Home");
  await button("Play").click();
  await expect.poll(() => player.evaluate(v => v.currentTime)).toBeGreaterThan(0);
  const before = await player.evaluate(v => v.currentTime);
  const image = await download(page, button("Save frame"), /\.png$/);
  expect(image.toString("ascii", 1, 4)).toBe("PNG");
  await expect(player).toHaveJSProperty("paused", false);
  await expect.poll(() => player.evaluate(v => v.currentTime)).toBeGreaterThan(before);
});

test("a dropped reference image leaves the same video and the clear button in reach", { tag: ["@find-moments", "@site", "@mobile"] }, async ({ page }) => {
  await routeMomentsWorker(page);
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto("/find-moments");
  const panel = page.locator('main[data-panel="find-moments"]');
  const button = name => panel.getByRole("button", { name, exact: true });
  await button("Try a sample").click();
  const video = panel.locator(".fm-video");
  await expect(video).toBeVisible({ timeout: 30_000 });
  const src = await video.evaluate(v => v.src);
  const image = await download(page, button("Save frame"), /\.png$/);
  const drop = many => video.evaluate((v, { data, many }) => {
    const files = new DataTransfer();
    files.items.add(new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], "reference".repeat(18) + ".png", { type: "image/png" }));
    if (many) files.items.add(new File(["other"], "another.png", { type: "image/png" }));
    for (const type of ["dragenter", "dragover", "drop"]) {
      v.dispatchEvent(new DragEvent(type, { dataTransfer: files, bubbles: true, cancelable: true }));
    }
  }, { data: image.toString("base64"), many });
  await drop(true);
  await expect(panel.getByText("Choose one file at a time.")).toBeVisible();
  await expect(button("Best moments")).toHaveAttribute("aria-pressed", "true");
  await drop(false);
  await expect(button("Clear reference photo")).toBeVisible();
  await expect(panel.getByText("Choose one file at a time.")).toHaveCount(0);
  await expect(page.locator("#dropzone")).not.toHaveClass(/\bshow\b/);
  await expect(video).toHaveJSProperty("src", src);
  const clear = button("Clear reference photo");
  await clear.scrollIntoViewIfNeeded();
  await expect(clear).toBeInViewport({ ratio: 1 });
  await clear.tap();
  await expect(button("Best moments")).toHaveAttribute("aria-pressed", "true");
  await expect(video).toHaveJSProperty("src", src);
});

// How far apart two pictures are, 0 to 255, seen small.
const pictureGap = (page, png) => page.evaluate(async data => {
  const small = source => {
    const canvas = document.createElement("canvas");
    canvas.width = 320;
    canvas.height = 180;
    const g = canvas.getContext("2d");
    g.drawImage(source, 0, 0, 320, 180);
    return g.getImageData(0, 0, 320, 180).data;
  };
  const saved = await createImageBitmap(new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))]));
  const a = small(document.querySelector(".fm-video")), b = small(saved);
  return a.reduce((sum, value, i) => sum + Math.abs(value - b[i]), 0) / a.length;
}, png.toString("base64"));

test("Save frame saves the picture on screen after a seek away from the moment", { tag: ["@find-moments", "@site"] }, async ({ page }) => {
  await routeMomentsWorker(page);
  await page.goto("/find-moments");
  const panel = page.locator('main[data-panel="find-moments"]');
  await panel.getByRole("button", { name: "Try a sample", exact: true }).click();
  const scrub = panel.getByRole("slider", { name: "Seek video" });
  await expect(scrub).toBeAttached({ timeout: 30_000 });
  const video = panel.locator(".fm-video"), saved = [];
  for (const share of [100, 500, 900]) {
    await scrub.evaluate((input, value) => {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }, share);
    await expect(video).toHaveJSProperty("seeking", false);
    const png = await download(page, panel.getByRole("button", { name: "Save frame", exact: true }), /\.png$/);
    expect(await pictureGap(page, png)).toBeLessThan(3);
    saved.push(png);
  }
  expect(await pictureGap(page, saved[0]), "the scenes really differ").toBeGreaterThan(10);
});

// Two copies of the small example, rotated by its display matrix. The first
// picture is at 1.5 s on the file's clock, and the codec reorders B-frames.
async function delayedPortrait(offset = 1.5) {
  const m = await import("mediabunny");
  const input = new m.Input({ source: new m.BufferSource(await readFile("public/examples/story.mp4")), formats: m.ALL_FORMATS });
  try {
    const video = await input.getPrimaryVideoTrack(), duration = await video.computeDuration();
    const source = new m.EncodedVideoPacketSource(await video.getCodec());
    const decoderConfig = await video.getDecoderConfig();
    const output = new m.Output({ format: new m.Mp4OutputFormat(), target: new m.BufferTarget() });
    output.addVideoTrack(source, { rotation: 90 });
    await output.start();
    for (const start of [offset, offset + duration]) {
      for await (const packet of new m.EncodedPacketSink(video).packets()) {
        await source.add(packet.clone({ timestamp: start + packet.timestamp }), { decoderConfig });
      }
    }
    source.close();
    await output.finalize();
    return { name: "Portrait.mp4", mimeType: "video/mp4", buffer: Buffer.from(output.target.buffer) };
  } finally {
    input.dispose();
  }
}

test("a rotated video starting late keeps the same zero, shape and clip boundaries when saved", { tag: ["@find-moments", "@site"] }, async ({ page }) => {
  await routeMomentsWorker(page);
  await page.goto("/find-moments");
  const panel = page.locator('main[data-panel="find-moments"]');
  const button = name => panel.getByRole("button", { name, exact: true });
  await panel.locator('input[type=file]').first().setInputFiles(await delayedPortrait());
  const clock = panel.locator(".fm-clock");
  // The player rests on the first card's picture.
  await expect(clock).toHaveText(/^0:0\d \/ 0:09$/, { timeout: 30_000 });
  const thumb = panel.locator(".fm-thumb").first();
  await expect.poll(() => thumb.evaluate(el => el.naturalWidth / el.naturalHeight)).toBeCloseTo(9 / 16, 1);
  await expect(thumb).toHaveCSS("object-fit", "contain");
  // The player's box is upright too, not a strip in a wide one.
  const box = await panel.locator(".fm-video-box").boundingBox();
  expect(box.width / box.height).toBeCloseTo(9 / 16, 1);
  const scrub = panel.getByRole("slider", { name: "Seek video" });
  await scrub.press("End");
  await expect(clock).toHaveText("0:09 / 0:09");
  await scrub.press("Home");
  await expect(clock).toHaveText("0:00 / 0:09");
  expect(await panel.locator(".fm-video").evaluate(v => v.duration)).toBeGreaterThan(9.49);
  const hit = (await savedList(page, panel)).find(m => m.start > 0);
  expect(hit).toBeTruthy();
  await panel.locator(".fm-card-main").nth(hit.rank - 1).click();
  await button("Pause").click();
  const bytes = await download(page, button("Save clip"), /\.(mp4|webm)$/);
  const m = await import("mediabunny");
  const clip = new m.Input({ source: new m.BufferSource(bytes), formats: m.ALL_FORMATS });
  try {
    const video = await clip.getPrimaryVideoTrack();
    expect(await video.getDisplayWidth() / await video.getDisplayHeight()).toBeCloseTo(9 / 16, 2);
    expect(await video.getFirstTimestamp(), "no earlier picture hidden before zero").toBeCloseTo(0, 3);
    expect(Math.abs(await video.computeDuration() - (hit.end - hit.start))).toBeLessThan(1 / 24);
    expect(await clip.getPrimaryAudioTrack()).toBeNull();
  } finally {
    clip.dispose();
  }
});

test("playing a moment stops where the clip stops", { tag: ["@find-moments", "@site"] }, async ({ page }) => {
  await routeMomentsWorker(page);
  await page.goto("/find-moments");
  const panel = page.locator('main[data-panel="find-moments"]');
  const button = name => panel.getByRole("button", { name, exact: true });
  await panel.locator('input[type=file]').first().setInputFiles(await delayedPortrait(0));
  const video = panel.locator(".fm-video"), cards = panel.locator(".fm-card-main");
  await expect(cards.first()).toBeVisible({ timeout: 30_000 });
  const length = await video.evaluate(v => v.duration);
  const seconds = text => text.split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
  const ends = (await panel.locator(".fm-time").allTextContents()).map(text => seconds(text.split(" – ")[1]));
  // Not a clip at the very end, where any player stops.
  const hit = ends.findIndex(end => end < length - 1), end = ends[hit];
  expect(hit).toBeGreaterThanOrEqual(0);
  await cards.nth(hit).click();
  const at = () => video.evaluate(v => v.currentTime);
  await expect(video).toHaveJSProperty("paused", false);
  await expect(video).toHaveJSProperty("paused", true, { timeout: 30_000 });
  // It rests on the clip's last picture. The card shows tenths.
  await expect.poll(at).toBeLessThan(end + 0.05);
  expect(await at()).toBeGreaterThan(end - 0.1);
  await button("Play").click();
  await expect.poll(at).toBeGreaterThan(end + 0.4);
});

test("@find-moments a delayed frame respects a new seek and cannot download after switching tools", async ({ page }) => {
  await routeMomentsWorker(page);
  await page.goto("/find-moments");
  const panel = page.locator('main[data-panel="find-moments"]');
  await panel.locator('input[type=file]').first().setInputFiles("public/examples/story.mp4");
  const frame = panel.getByRole("button", { name: "Save frame", exact: true });
  await expect(frame).toBeEnabled({ timeout: 30_000 });
  await page.evaluate(() => {
    const encode = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
      return encode.call(this, blob => {
        window.releaseFrame = () => {
          window.releaseFrame = null;
          callback(blob);
        };
      }, ...args);
    };
    window.saves = [];
    document.addEventListener("click", event => {
      if (event.target.download) window.saves.push(event.target.download);
    }, true);
  });
  const prepare = async () => {
    await frame.click();
    await page.waitForFunction(() => !!window.releaseFrame);
  };
  await prepare();
  await page.locator("#toolSwitch").click();
  await page.locator('.dr-item[data-tool="transcribe"]').click();
  await expect(panel).toBeHidden();
  await page.evaluate(() => window.releaseFrame());
  await page.locator("#toolSwitch").click();
  await page.locator('.dr-item[data-tool="find-moments"]').click();
  expect(await page.evaluate(() => window.saves)).toEqual([]);
  await prepare();
  const at = await panel.locator("input[type=range]").first().evaluate(scrub => {
    scrub.value = "875";
    scrub.dispatchEvent(new Event("input", { bubbles: true }));
    return document.querySelector(".fm-video").currentTime;
  });
  const download = page.waitForEvent("download");
  await page.evaluate(() => window.releaseFrame());
  expect((await download).suggestedFilename()).toMatch(/^story-frame-.*\.png$/);
  expect(await panel.locator(".fm-video").evaluate(v => v.currentTime)).toBeCloseTo(at, 2);
  expect(await page.evaluate(() => window.saves.length)).toBe(1);
});

test("a delayed clip excludes the frame exactly at its end", { tag: ["@find-moments"] }, async ({ page }) => {
  // 115202 / 57600 + 3.5 is a fraction of a tick later than the frame
  // timestamp (115202 + 3.5 * 57600) / 57600. Even one more frame matters.
  const { buffer } = await delayedPortrait(115202 / 57600);
  const { build } = await import("esbuild");
  const { outputFiles } = await build({
    entryPoints: ["src/tools/find-moments/media.js"], bundle: true, write: false, format: "esm",
  });
  await page.route("**/qa-shifted.mjs", r => r.fulfill({ contentType: "text/javascript", body: outputFiles[0].text }));
  await page.route("**/qa-shifted.mp4", r => r.fulfill({ contentType: "video/mp4", body: buffer }));
  await page.goto("/health");
  const bytes = Buffer.from(await page.evaluate(async () => {
    const { trimMomentClip } = await import("/qa-shifted.mjs");
    const file = await (await fetch("/qa-shifted.mp4")).blob();
    const clip = await trimMomentClip(file, 1.5, 3.5);
    return Array.from(new Uint8Array(await clip.blob.arrayBuffer()));
  }));
  const m = await import("mediabunny");
  const clip = new m.Input({ source: new m.BufferSource(bytes), formats: m.ALL_FORMATS });
  try {
    const video = await clip.getPrimaryVideoTrack();
    expect(await video.getFirstTimestamp()).toBeCloseTo(0, 3);
    expect((await video.computePacketStats()).packetCount).toBe(48);
    expect(await video.computeDuration()).toBeCloseTo(2, 3);
  } finally {
    clip.dispose();
  }
});

test("an exact clip holds its scene and no picture from the next one", { tag: ["@find-moments", "@site"] }, async ({ page }) => {
  const { panel, button } = await openColours(page);
  await panel.locator(".fm-query").fill("blue");
  await button("Find").click();
  const [, [from, to, blue]] = SCENES;
  await expect(panel.locator(".fm-time")).toHaveText(["0:02.2 – 0:05.3"]);
  const clip = await clipEnds(page, await download(page, button("Save clip"), /-moment-1-0m02s\.mp4$/));
  expect(near(clip.first, blue), "first picture " + clip.first).toBe(true);
  expect(near(clip.last, blue), "last picture " + clip.last).toBe(true);
  expect(Math.abs(clip.picture - (to - from))).toBeLessThan(1 / 25);
  expect(Math.abs(clip.sound - clip.picture)).toBeLessThan(0.05);
});

/** The key shows its tick and words, not only an empty key with the right attribute. */
async function saysSaved(key) {
  const { opacity, ...seen } = await key.evaluate(node => {
    const mark = getComputedStyle(node, "::after"), g = document.createElement("canvas").getContext("2d");
    g.fillStyle = mark.color;
    g.fillRect(0, 0, 1, 1);
    return { saved: "saved" in node.dataset, shown: mark.visibility, tall: parseFloat(mark.height) > 20, opacity: g.getImageData(0, 0, 1, 1).data[3] };
  });
  expect(seen).toEqual({ saved: true, shown: "visible", tall: true });
  expect(opacity).toBeGreaterThan(200);
}

test("one key saves every found clip, counts them and can be cancelled", { tag: ["@find-moments", "@site"] }, async ({ page }) => {
  const { panel, button, buffer } = await openColours(page);
  const names = [], files = [];
  page.on("download", d => { names.push(d.suggestedFilename()); files.push(d.path()); });
  await button("Exact clip, only the scene").click();
  const count = await panel.locator(".fm-card").count();
  expect(count).toBeGreaterThan(1);
  const all = panel.locator(".fm-all"), frame = button("Save frame");
  await expect(all).toHaveText(`Save all ${count} clips`);
  // Playwright scrolls to what it presses. Do that first, so only a move of the keys shows.
  await all.scrollIntoViewIfNeeded();
  const before = [await all.boundingBox(), await frame.boundingBox()];
  await all.click();
  await expect(all).toHaveText(`Saving 1 of ${count}…`);
  await expect(button("Cancel")).toBeVisible();
  await expect(button("Save clip")).toBeHidden();
  expect([await all.boundingBox(), await frame.boundingBox()]).toEqual(before);
  await expect(all).toHaveText(`Save all ${count} clips`, { timeout: 30_000 });
  await saysSaved(all);
  expect([await all.boundingBox(), await frame.boundingBox()]).toEqual(before);
  await expect.poll(() => names.length).toBe(count);
  expect(new Set(names).size).toBe(count);
  // Each file is one scene, from its first picture to its last.
  const seen = [], source = await clipEnds(page, buffer);
  for (const path of files) {
    const clip = await clipEnds(page, await readFile(await path));
    const scene = SCENES.findIndex(([, , colour]) => near(clip.first, colour));
    expect(scene, "first picture " + clip.first).toBeGreaterThanOrEqual(0);
    expect(near(clip.last, SCENES[scene][2]), "last picture " + clip.last).toBe(true);
    expect(Math.abs(clip.picture - (SCENES[scene][1] - SCENES[scene][0]))).toBeLessThan(1 / 25);
    // The last scene ends with the video, whose own sound is a little longer than its picture.
    const tail = scene === SCENES.length - 1 ? source.sound - source.picture : 0;
    expect(Math.abs(clip.sound - clip.picture - tail), JSON.stringify({ clip, source })).toBeLessThan(0.05);
    seen.push(scene);
  }
  expect(new Set(seen).size).toBe(count);

  // Hold the next clip back, cancel, and nothing more is saved.
  await page.evaluate(() => {
    const flush = VideoEncoder.prototype.flush;
    VideoEncoder.prototype.flush = function () { return new Promise(done => { window.release = done; }).then(() => flush.call(this)); };
  });
  await expect(all).not.toHaveAttribute("data-saved");
  await all.click();
  await button("Cancel").click();
  await page.evaluate(() => window.release?.());
  await expect(button("Save clip")).toBeVisible();
  await expect(all).toHaveText(`Save all ${count} clips`);
  expect(names.length).toBe(count);

  // A clip that cannot be made is named, and the others are still saved.
  await openColours(page);
  await button("Exact clip, only the scene").click();
  await expect(all).toHaveText(`Save all ${count} clips`);
  await page.evaluate(() => {
    const key = document.querySelector(".fm-all"), encode = VideoEncoder.prototype.encode;
    VideoEncoder.prototype.encode = function (...args) {
      if (key.textContent.startsWith("Saving 1 ")) throw new DOMException("The encoder stopped", "OperationError");
      return encode.apply(this, args);
    };
  });
  await all.click();
  await expect(all).toHaveText(`Save all ${count} clips`, { timeout: 30_000 });
  await saysSaved(all);
  await expect(panel.locator(".fm-saves .fm-clip-note")).toHaveText("Could not save #1. Try Save frame or Copy timestamps.");
  await expect.poll(() => names.length).toBe(count * 2 - 1);

  // One clip needs no second key.
  await panel.locator(".fm-query").fill("blue");
  await button("Find").click();
  await expect(panel.locator(".fm-card")).toHaveCount(1);
  await expect(all).toBeHidden();
});

test("a found clip opens in Add Captions and Reframe, and the results are still there on the way back", { tag: ["@find-moments", "@site"] }, async ({ page }) => {
  const { panel, button } = await openColours(page);
  await panel.locator(".fm-query").fill("blue");
  await button("Find").click();
  await expect(panel.locator(".fm-time")).toHaveText(["0:02.2 – 0:05.3"]);
  // Each clip once, as soon as the next tool reads it. A clip without speech, like this one, is
  // read by Add Captions but never played, so waiting for a player would wait for ever.
  await page.evaluate(() => {
    window.given = [];
    const known = new WeakSet(), note = file => {
      if (!(file instanceof File) || !file.name.includes("-moment-") || known.has(file)) return;
      known.add(file);
      window.given.push(file);
    };
    for (const way of ["slice", "stream", "arrayBuffer"]) {
      const read = Blob.prototype[way];
      Blob.prototype[way] = function (...args) { note(this); return read.apply(this, args); };
    }
    const make = URL.createObjectURL;
    URL.createObjectURL = blob => { note(blob); return make.call(URL, blob); };
  });
  for (const [label, id] of [["Add captions", "add-captions"], ["Reframe", "reframe-video"]]) {
    await button(label).click();
    const next = page.locator(`main[data-panel="${id}"]`);
    await expect(next).toBeVisible({ timeout: 30_000 });
    await expect(next.locator(".filename")).toContainText("Colours-moment-1-0m02s.mp4");
    await expect.poll(() => page.evaluate(() => window.given.length)).toBeGreaterThan(0);
    const data = await page.evaluate(async () => {
      const file = window.given.pop(), bytes = new Uint8Array(await file.arrayBuffer());
      window.given = [];
      return btoa(bytes.reduce((all, b) => all + String.fromCharCode(b), ""));
    });
    const [from, to, blue] = SCENES[1], clip = await clipEnds(page, Buffer.from(data, "base64"));
    expect(near(clip.first, blue) && near(clip.last, blue), JSON.stringify(clip)).toBe(true);
    expect(Math.abs(clip.picture - (to - from))).toBeLessThan(1 / 25);
    await page.goBack();
    await expect(panel).toBeVisible();
    await expect(panel.locator(".fm-time")).toHaveText(["0:02.2 – 0:05.3"]);
    await expect(button(label)).toBeEnabled();
  }
});

// The same scenes with pictures left out, as phones and screen recorders do: the clip's last picture
// stays on for 0.2 or 1.3 seconds, or the next scene comes late. The second scene is pictures 132 to
// 317. With B-frames, the length written for the last picture before a key frame is too short, so
// Chrome takes it as over and goes on to the next scene when it is asked for a time inside it.
const UNEVEN = {
  held: "(not(mod(n,3))+lt(mod(n,17),4)+eq(n,305))*(1-between(n,306,317))+eq(n,318)",
  long: "(not(mod(n,3))+lt(mod(n,17),4)+eq(n,240))*(1-between(n,241,317))+eq(n,318)",
  late: "(not(mod(n,4))+lt(mod(n,13),3)+eq(n,317))*(1-between(n,318,325))",
};
function unevenScenes(file, keep) {
  const flat = SCENES.map(([from, to, hex], i) => `color=c=${hex.replace("#", "0x")}:s=160x90:r=60:d=${(to - from).toFixed(1)}[s${i}]`).join(";");
  execFileSync("ffmpeg", ["-v", "error", "-filter_complex", `${flat};[s0][s1][s2][s3]concat=n=4,drawbox=x='mod(t*180\\,140)':y=70:w=16:h=12:color=white:t=fill,select='${keep}'`,
    "-fps_mode", "vfr", "-c:v", "libx264", "-bf", "3", "-force_key_frames", "2.2,5.3,7.4", "-pix_fmt", "yuv420p", file]);
  return readFile(file);
}
for (const [name, keep] of Object.entries(UNEVEN)) {
  test(`after an exact clip from an uneven video (${name}), Save frame keeps the clip's own scene`, { tag: ["@find-moments", "@site"] }, async ({ page }, info) => {
    const { panel, button } = await openColours(page, await unevenScenes(info.outputPath(name + ".mp4"), keep));
    const blue = SCENES[1][2], video = panel.locator(".fm-video");
    await panel.locator(".fm-query").fill("blue");
    await button("Find").click();
    await expect(panel.locator(".fm-time")).toHaveText([name === "late" ? "0:02.2 – 0:05.4" : "0:02.2 – 0:05.3"]);
    // Once pressed in the instant it stops, once after it has settled.
    await video.evaluate(v => v.addEventListener("pause", () => [...document.querySelectorAll("button")].find(b => b.textContent === "Save frame").click(), { once: true }));
    const atOnce = await download(page, panel.locator(".fm-card-main"), /\.png$/);
    expect(near(await pictureColour(page, atOnce), blue), "saved at once").toBe(true);
    await expect(video).toHaveJSProperty("paused", true);
    expect(near(await pictureColour(page), blue), "on screen").toBe(true);
    // For two seconds a second press counts as part of the first.
    await expect(button("Save frame")).not.toHaveAttribute("data-saved", /./, { timeout: 5000 });
    const settled = await download(page, button("Save frame"), /\.png$/);
    expect(near(await pictureColour(page, settled), blue), "saved after it settled").toBe(true);
    await button("Play").click();
    await expect.poll(() => video.evaluate(v => v.currentTime)).toBeGreaterThan(5.7);
    await button("Pause").click();
    const clip = await clipEnds(page, await download(page, button("Save clip"), /-moment-1-0m02s\.mp4$/));
    expect(near(clip.first, blue) && near(clip.last, blue), JSON.stringify(clip)).toBe(true);
  });
}

/**
 * Six new pictures for each slide, or as many as asked, then nothing new until the next one. The last slide stays on until
 * 14 s, when the sound ends. A quiet tone runs all the way, louder from 3 to
 * 4 s and from 11 to 12 s.
 */
function heldSlides(file, count = 6) {
  const flat = SCENES.map(([from, to, hex], i) => `color=c=${hex.replace("#", "0x")}:s=160x90:r=30:d=${(to - from).toFixed(1)}[s${i}]`).join(";");
  const keep = SCENES.map(([from]) => `between(n,${Math.round(from * 30)},${Math.round(from * 30) + count - 1})`).join("+");
  const codecs = file.endsWith(".webm") ? ["-c:v", "libvpx-vp9", "-crf", "24", "-b:v", "0", "-deadline", "realtime", "-cpu-used", "6", "-enc_time_base", "1:1000", "-c:a", "libopus"]
    : ["-c:v", "libx264", "-preset", "veryfast", "-g", "30", "-bf", "3", "-force_key_frames", SCENES.slice(1).map(([from]) => from).join(), "-c:a", "aac"];
  execFileSync("ffmpeg", ["-v", "error", "-filter_complex", `${flat};[s0][s1][s2][s3]concat=n=4,drawbox=x='mod(t*180\\,140)':y=70:w=16:h=12:color=white:t=fill,select='${keep}'[v]`,
    "-f", "lavfi", "-i", "aevalsrc='sin(2*PI*440*t)*(0.05+0.35*(between(t,3,4)+between(t,11,12)))':s=48000:d=14", "-map", "[v]", "-map", "0:a", "-fps_mode", "vfr", "-pix_fmt", "yuv420p", ...codecs, file]);
  return readFile(file);
}

/** What someone sees in a saved clip as it starts and after each seek, how full its sound is from the start, and when the loud tone comes. */
const watch = (page, bytes, seeks) => page.evaluate(async ([data, seeks]) => {
  const file = Uint8Array.from(atob(data), c => c.charCodeAt(0)), video = document.createElement("video");
  const g = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  // A player with nothing to show leaves the magenta.
  const colour = () => {
    g.fillStyle = "#f0f";
    g.fillRect(0, 0, 160, 90);
    g.drawImage(video, 0, 0, 160, 90);
    return [...g.getImageData(80, 30, 1, 1).data].slice(0, 3);
  };
  const on = name => new Promise((done, fail) => { video.addEventListener(name, done, { once: true }); video.addEventListener("error", () => fail(Error("cannot play")), { once: true }); });
  video.muted = video.playsInline = true;
  document.body.append(video);
  const loaded = on("loadeddata");
  video.src = URL.createObjectURL(new Blob([file], { type: "video/mp4" }));
  await loaded;
  const played = [], wall = performance.now();
  await video.play();
  // By a clock of our own: a player that skips the beginning says a later time.
  const started = video.currentTime - (performance.now() - wall) / 1000;
  while (video.currentTime < 1.2) {
    await new Promise(requestAnimationFrame);
    // Chrome can be a moment late in handing over the very first picture of any video.
    if (video.currentTime > 0.1) played.push(colour());
  }
  video.pause();
  const sought = [];
  for (const time of seeks) {
    const done = on("seeked");
    video.currentTime = time;
    await done;
    await new Promise(requestAnimationFrame);
    sought.push(colour());
  }
  video.remove();
  const sound = await new OfflineAudioContext(1, 1, 48000).decodeAudioData(file.buffer), wave = sound.getChannelData(0);
  const level = (from, seconds) => Math.hypot(...wave.slice(from * 48000, (from + seconds) * 48000)) / Math.sqrt(seconds);
  return { started, played, sought, opening: level(0, 0.01) / level(0.2, 0.1), tone: wave.findIndex(v => Math.abs(v) > 0.1) / 48000 };
}, [bytes.toString("base64"), seeks]);

test("a slide that stays on for long is found, shown and saved with all its sound", { tag: ["@find-moments", "@site"] }, async ({ page }, info) => {
  const { panel, button } = await openColours(page, await heldSlides(info.outputPath("slides.mp4")), SEEING_WORKER);
  const [from, to, blue] = SCENES[1], video = panel.locator(".fm-video");
  await panel.locator(".fm-query").fill("blue");
  await button("Find").click();
  await expect(panel.locator(".fm-time")).toHaveText(["0:02.2 – 0:05.3"]);
  // The player waits on the picture that is on the card, not on the next slide.
  await expect(video).toHaveJSProperty("seeking", false);
  expect(near(await pictureColour(page), blue), "on screen").toBe(true);
  expect(near(await pictureColour(page, await download(page, button("Save frame"), /\.png$/)), blue), "saved frame").toBe(true);
  const card = await panel.locator(".fm-card img").getAttribute("src");
  expect(near(await pictureColour(page, Buffer.from(card.split(",")[1], "base64")), blue), "card").toBe(true);
  const exact = await clipEnds(page, await download(page, button("Save clip"), /-moment-1-0m02s\.mp4$/));
  expect(near(exact.first, blue) && near(exact.last, blue), JSON.stringify(exact)).toBe(true);
  expect(Math.abs(exact.picture - (to - from)), JSON.stringify(exact)).toBeLessThan(0.05);
  expect(Math.abs(exact.sound - (to - from)), JSON.stringify(exact)).toBeLessThan(0.05);
  // With two seconds on each side the whole slide is still in it.
  await button("Clip window plus or minus 2 seconds").click();
  await expect(panel.locator(".fm-time")).toHaveText(["0:00.5 – 0:06.5"]);
});

for (const type of ["mp4", "webm"]) {
  test(`a clip that starts while a slide stays on shows it from the first moment (${type})`, { tag: ["@find-moments", "@site"] }, async ({ page }, info) => {
    const { panel, button } = await openColours(page, await heldSlides(info.outputPath("slides." + type)), SEEING_WORKER);
    const [red, blue, green, yellow] = SCENES.map(([, , hex]) => hex), time = panel.locator(".fm-time");
    const saved = async () => {
      const bytes = await download(page, button("Save clip"), /-moment-\d+-0m\d\ds\.mp4$/);
      return { bytes, ...await clipEnds(page, bytes) };
    };
    // Best moments: this one lies wholly in the last slide, long after its last new picture.
    const starts = (await time.allTextContents()).map(text => Number(/^0:(\d+(?:\.\d)?)/.exec(text)[1])), late = starts.findIndex(start => start > 8 && start < 11);
    expect(late, "a clip inside the last slide: " + starts).toBeGreaterThanOrEqual(0);
    await panel.locator(".fm-card-main").nth(late).click();
    const last = await saved(), inLast = await watch(page, last.bytes, [last.sound - 0.2, 0.1]);
    expect([...inLast.played, ...inLast.sought].every(rgb => near(rgb, yellow)), JSON.stringify(inLast)).toBe(true);
    expect(Math.abs(last.picture - last.sound), JSON.stringify(last)).toBeLessThan(0.05);
    expect(Math.abs(inLast.tone - (11 - starts[late])), JSON.stringify(inLast)).toBeLessThan(0.05);

    // Two seconds around the blue slide: the red one is already on, and the green one comes after it.
    await panel.locator(".fm-query").fill("blue");
    await button("Find").click();
    await expect(time).toHaveText(["0:02.2 – 0:05.3"]);
    await button("Clip window plus or minus 2 seconds").click();
    await expect(time).toHaveText(["0:00.5 – 0:06.5"]);
    await expect(button("Save clip")).not.toHaveAttribute("data-saved", /./, { timeout: 5000 });
    const clip = await saved(), seen = await watch(page, clip.bytes, [3, 5.2, 0.6, 1.5, 0]);
    expect(seen.played.every(rgb => near(rgb, red)), "while it plays " + JSON.stringify(seen)).toBe(true);
    expect(seen.sought.map((rgb, i) => near(rgb, [blue, green, red, red, red][i])), "after a seek " + JSON.stringify(seen)).toEqual(Array(5).fill(true));
    expect(Math.abs(clip.picture - 6), JSON.stringify(clip)).toBeLessThan(0.05);
    expect(Math.abs(clip.sound - 6), JSON.stringify(clip)).toBeLessThan(0.05);
    expect(Math.min(seen.opening, inLast.opening), "sound at the very start").toBeGreaterThan(0.8);
    // Two pictures at one time make Safari's engine start later, and skip what is said until then.
    for (const { stamps } of [last, clip]) {
      expect(stamps[0]).toBe(0);
      expect(stamps.every((at, i) => !i || at > stamps[i - 1]), "picture times " + stamps).toBe(true);
    }
    expect(Math.max(seen.started, inLast.started), "where Play starts").toBeLessThan(0.1);
    expect(Math.min(seen.played.length, inLast.played.length), "pictures seen while it plays").toBeGreaterThan(10);
    expect(Math.abs(seen.tone - 2.5), "tone at " + seen.tone).toBeLessThan(0.05);
  });
}

test("an exact clip is listed, played and saved with the same ends, even while its cuts are being found", { tag: ["@find-moments", "@site"] }, async ({ page }) => {
  // Finding a cut starts by asking whether the video can be decoded. Hold that answer back.
  await page.addInitScript(() => {
    const ask = VideoDecoder.isConfigSupported.bind(VideoDecoder);
    VideoDecoder.isConfigSupported = async config => { await window.held; return ask(config); };
  });
  const hold = () => page.evaluate(() => { window.held = new Promise(done => { window.release = done; }); });
  const { panel, button } = await openColours(page);
  const search = async words => { await panel.locator(".fm-query").fill(words); await button("Find").click(); };
  const [from, to, blue] = SCENES[1], time = panel.locator(".fm-time"), video = panel.locator(".fm-video");
  const at = () => video.evaluate(v => v.currentTime), paused = yes => expect(video).toHaveJSProperty("paused", yes, { timeout: 30_000 });
  const picture = () => video.evaluate(v => {
    const g = document.createElement("canvas").getContext("2d");
    g.drawImage(v, 0, 0, 1, 1);
    return [...g.getImageData(0, 0, 1, 1).data].slice(0, 3);
  });
  // Stopped at the cut, on the last picture of its own scene and not the first of the next.
  const restsAtEnd = async end => {
    await expect.poll(async () => { const t = await at(); return t > end - 0.05 && t < end; }, { timeout: 30_000 }).toBe(true);
    await paused(true);
    await expect(video).toHaveJSProperty("seeking", false);
    const shown = await picture();
    expect(near(shown, blue), "resting picture " + shown).toBe(true);
    const png = await download(page, button("Save frame"), /\.png$/);
    const saved = await page.evaluate(async bytes => {
      const g = document.createElement("canvas").getContext("2d");
      g.drawImage(await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: "image/png" })), 0, 0, 1, 1);
      return [...g.getImageData(0, 0, 1, 1).data].slice(0, 3);
    }, [...png]);
    expect(near(saved, blue), "saved picture " + saved).toBe(true);
  };
  await hold();
  await search("blue");
  await expect(button("Exact clip, only the scene")).toHaveAttribute("aria-pressed", "true");
  await expect(time, "a guess, halfway between two scanned pictures").toHaveText(["0:02 – 0:05"]);
  await panel.locator(".fm-card-main").click();
  await paused(false);
  // The list asked for now has to wait for the real ends.
  const list = savedList(page, panel);
  await paused(true);
  expect(await at(), "holds at the guess").toBeLessThan(to);
  await page.evaluate(() => window.release());
  const [moment] = await list;
  expect(moment.start).toBeCloseTo(from, 1);
  expect(moment.end).toBeCloseTo(to, 1);
  await expect(time).toHaveText(["0:02.2 – 0:05.3"]);
  // Then it plays on, stops at the real cut, and the next press carries on.
  await restsAtEnd(moment.end);
  await button("Play").click();
  await expect.poll(at).toBeGreaterThan(moment.end + 0.4);
  await button("Pause").click();

  // The cuts of the next search are found while its clip plays. It moves to the real start.
  await hold();
  await search("blue again");
  await expect(time).toHaveText(["0:02 – 0:05"]);
  await video.evaluate(v => { v.playbackRate = 0.1; });
  await button("Play").click();
  await paused(false);
  expect(await at()).toBeLessThan(moment.start);
  // Note each time the panel moves the player from here on. The event of its first jump, to the
  // guess, can still be on its way.
  await video.evaluate(v => {
    const { get, set } = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "currentTime");
    window.moves = [];
    Object.defineProperty(v, "currentTime", { configurable: true, get, set(t) { window.moves.push(t); set.call(this, t); } });
  });
  await page.evaluate(() => window.release());
  await expect.poll(() => page.evaluate(() => window.moves)).toEqual([expect.closeTo(moment.start, 2)]);
  // It arrives there, and shows the scene.
  await expect(video).toHaveJSProperty("seeking", false);
  expect(await at()).toBeGreaterThanOrEqual(moment.start - 0.01);
  const shown = await picture();
  expect(near(shown, blue), "picture " + shown).toBe(true);
  await video.evaluate(v => { v.playbackRate = 1; });
  await restsAtEnd(moment.end);

  const clip = await clipEnds(page, await download(page, button("Save clip"), /-moment-1-0m02s\.mp4$/));
  expect(near(clip.first, blue) && near(clip.last, blue), JSON.stringify(clip)).toBe(true);
  expect(Math.abs(clip.picture - (moment.end - moment.start))).toBeLessThan(1 / 25);
});

test("each slide of a saved clip comes up on time while it plays, up to the last one", { tag: ["@find-moments", "@site"] }, async ({ page }, info) => {
  const { panel, button } = await openColours(page, await heldSlides(info.outputPath("slides.webm"), 1), SEEING_WORKER);
  const [red, blue, green] = SCENES.map(([, , hex]) => hex);
  await panel.locator(".fm-query").fill("blue");
  await button("Find").click();
  await button("Clip window plus or minus 2 seconds").click();
  await expect(panel.locator(".fm-time")).toHaveText(["0:00.5 – 0:06.5"]);
  const bytes = await download(page, button("Save clip"), /-moment-1-0m00s\.mp4$/), { stamps } = await clipEnds(page, bytes);
  expect(Math.max(...stamps.map((at, i) => (stamps[i + 1] ?? 6) - at)), "longest wait for a picture").toBeLessThan(0.27);
  // The player is left alone: a seek would bring up a picture that playing misses.
  const seen = await page.evaluate(async data => {
    const video = document.createElement("video"), g = document.createElement("canvas").getContext("2d", { willReadFrequently: true }), seen = [];
    video.muted = video.playsInline = true;
    document.body.append(video);
    video.src = URL.createObjectURL(new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))], { type: "video/mp4" }));
    await video.play();
    while (!video.ended) {
      await new Promise(requestAnimationFrame);
      g.drawImage(video, 0, 0, 160, 90);
      seen.push([video.currentTime, [...g.getImageData(80, 30, 1, 1).data].slice(0, 3)]);
    }
    video.remove();
    return seen;
  }, bytes.toString("base64"));
  // Clear of each change by a quarter of a second, on both sides.
  for (const [from, to, hex] of [[0.25, 1.45, red], [1.95, 4.55, blue], [5.05, 5.95, green]]) {
    const part = seen.filter(([at]) => at > from && at < to);
    expect(part.length, `pictures from ${from}`).toBeGreaterThan(5);
    expect(part.filter(([, rgb]) => !near(rgb, hex)), `not the right slide from ${from} to ${to}`).toEqual([]);
  }
});

for (const [name, picture, sound] of [["together", 1.5, 1.5], ["sound first", 1.5, 0.9]]) {
  test(`a video that starts late (${name}) saves the scene and the sound its card gives`, { tag: ["@find-moments", "@site"] }, async ({ page }, info) => {
    const early = info.outputPath("early.mp4"), late = info.outputPath("late.mp4");
    await heldSlides(early, 60);
    execFileSync("ffmpeg", ["-v", "error", "-itsoffset", String(picture), "-i", early, "-itsoffset", String(sound), "-i", early, "-map", "0:v", "-map", "1:a", "-c", "copy", late]);
    const { panel, button } = await openColours(page, await readFile(late), SEEING_WORKER);
    const blue = SCENES[1][2], from = 2.2 + picture - sound, card = seconds => "0:0" + seconds.toFixed(1);
    await expect(panel.locator(".fm-clock")).toHaveText(/ \/ 0:1[34]$/); // Not 0:15, which counts the empty time too.
    await panel.locator(".fm-query").fill("blue");
    await button("Find").click();
    await expect(panel.locator(".fm-time")).toHaveText([`${card(from)} – ${card(from + 3.1)}`]);
    expect(near(await pictureColour(page), blue), "on screen").toBe(true);
    const bytes = await download(page, button("Save clip"), /-moment-1-0m02s\.mp4$/), clip = await clipEnds(page, bytes);
    expect(near(clip.first, blue) && near(clip.last, blue), JSON.stringify(clip)).toBe(true);
    expect(Math.abs(clip.picture - 3.1), JSON.stringify(clip)).toBeLessThan(0.05);
    const heard = await watch(page, bytes, []);
    expect(Math.abs(heard.tone - (3 - from)), "loud tone at " + heard.tone).toBeLessThan(0.05);
  });
}
