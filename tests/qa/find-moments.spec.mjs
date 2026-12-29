import { readFile } from "node:fs/promises";
import { test, expect, rpc, download } from "./fixture.mjs";
import { videoStats } from "./helpers/video.mjs";

const STUB_WORKER = `
let frameCursor = 0;
self.onmessage = (event) => {
  const { id, type, count } = event.data || {};
  const dim = 512;
  if (type === "init") {
    frameCursor = 0;
    self.postMessage({ id, result: { ready: true, dim } });
    return;
  }
  if (type === "encodeFrames") {
    const n = count || 1;
    const embeddings = new Float32Array(n * dim);
    for (let i = 0; i < n; i++) {
      const idx = frameCursor++;
      embeddings[i * dim + (idx % 4)] = 1;
    }
    self.postMessage({ id, result: { embeddings, count: n, dim } }, [embeddings.buffer]);
    return;
  }
  if (type === "encodeText") {
    const embeddings = new Float32Array(dim);
    embeddings[1] = 1;
    self.postMessage({ id, result: { embeddings, count: 1, dim } }, [embeddings.buffer]);
    return;
  }
  if (type === "encodeImage") {
    const embedding = new Float32Array(dim);
    embedding[0] = 1;
    self.postMessage({ id, result: { embedding, dim } }, [embedding.buffer]);
  }
};
`;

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

  // No nested buttons inside interactive roles or buttons.
  expect(await panel.locator('button button, [role="button"] button').count()).toBe(0);

  // Query search using .fm-query input.
  await query.fill("red sneaker");
  await panel.getByRole("button", { name: "Find", exact: true }).click();
  await expect(panel.locator(".fm-summary")).toHaveText(/^\d+ moments? found$/);

  // The paused player shows the picture on the first card, and Play starts at the clip's beginning.
  const video = panel.locator(".fm-video"), at = () => video.evaluate(node => node.currentTime);
  const first = JSON.parse(await download(page, panel.getByRole("button", { name: "Save JSON", exact: true }), /\.json$/)).moments[0];
  expect(first.peakSec).toBeGreaterThan(first.start);
  await expect.poll(at).toBeCloseTo(first.peakSec, 1);
  const played = video.evaluate(node => new Promise(done => node.addEventListener("play", () => done(node.currentTime), { once: true })));
  await panel.getByRole("button", { name: "Play", exact: true }).click();
  expect(await played).toBeLessThan(first.peakSec);
  await panel.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(panel.locator("article.fm-card").first()).toBeVisible();
  const result = JSON.parse(await download(page, panel.getByRole("button", { name: "Save JSON", exact: true }), /\.json$/));
  expect(result.query).toBe("red sneaker");
  expect(result.moments[0].peakSec).toBeGreaterThanOrEqual(0);
  expect(result.moments[0].peakSec).toBeLessThan(3);
  const clip = await download(page, panel.getByRole("button", { name: "Save clip", exact: true }), /\.(mp4|webm)$/);
  const stats = await videoStats(page, clip);
  const { start, end } = result.moments[0];
  expect(Math.abs(stats.duration - (end - start)), "within one sample video frame").toBeLessThan(1 / 12);
  expect(Math.abs(stats.sound - stats.duration)).toBeLessThan(1 / 12);
  expect(stats.speech, "the sample's tones are still audible").toBeGreaterThan(1);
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

  // Clip window selector switches cleanly.
  await panel.getByRole("button", { name: "Clip window plus or minus 5 seconds" }).click();
  await expect(panel.getByRole("button", { name: "Clip window plus or minus 5 seconds" })).toHaveAttribute("aria-pressed", "true");

  await page.setViewportSize({ width: 320, height: 700 });
  // Copy says Copied without moving the key beside it.
  const copy = panel.locator(".fm-copy"), json = panel.getByRole("button", { name: "Save JSON", exact: true });
  const x = (await json.boundingBox()).x;
  await copy.click();
  await expect(copy).not.toHaveText("Copy timestamps");
  expect((await json.boundingBox()).x).toBe(x);

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(2);

  // A personal upload can have the same name as the generated sample.
  await panel.locator('input[accept="video/*"]').setInputFiles({
    name: "Sample video.mp4", mimeType: "video/mp4", buffer: await readFile("public/examples/story.mp4"),
  });
  await expect(query).toHaveAttribute("placeholder", "Describe a moment", { timeout: 30_000 });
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
  await expect(clock).toHaveText("0:00 / 0:09", { timeout: 30_000 });
  const thumb = panel.locator(".fm-thumb").first();
  await expect.poll(() => thumb.evaluate(el => el.naturalWidth / el.naturalHeight)).toBeCloseTo(9 / 16, 1);
  await expect(thumb).toHaveCSS("object-fit", "contain");
  const scrub = panel.getByRole("slider", { name: "Seek video" });
  await scrub.press("End");
  await expect(clock).toHaveText("0:09 / 0:09");
  await scrub.press("Home");
  await expect(clock).toHaveText("0:00 / 0:09");
  const data = JSON.parse(await download(page, button("Save JSON"), /\.json$/));
  expect(data.durationSec).toBeCloseTo(9.5, 2);
  const hit = data.moments.find(m => m.start > 0);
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
