// Shared steps for Edit Video browser runs, on the website and in a chat card.
// The built-in sample is a spoken update with two "ums" and a two-second pause
// (src/tools/edit-video/sample.js), so both cleanup buttons have work to do.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "@playwright/test";

// The first run can download about 580 MB, then reads the words on the CPU. A card has one thread.
export const EDIT_VIDEO_READY = 900_000;
// Encoding the short sample after Save video.
export const EDIT_VIDEO_SAVE = 120_000;
export const SAVED_NAME = /-edited\.(?:mp4|webm)$/;

// A card loads the editor's code from tooldrawer.app. Serve this build's copy, with the headers
// the local Worker really sends, so a card run never tests what production has. Models are not
// covered here: see routeModels.
export function routeVideoRuntime(page, request) {
  return page.route(/^https:\/\/tooldrawer\.app\/(?:edit-video-runtime\/|(?:edit-video|media-tools)-local-)/, async route => {
    const { pathname, search } = new URL(route.request().url());
    try {
      await route.fulfill({ response: await request.get(pathname + search) });
    } catch {
      // The page closed mid-request. While it is open, the tool reports the failed load.
      await route.abort().catch(() => {});
    }
  });
}

// Only the File made by Try a sample has prepared word times. Give the
// picker the same bytes in a new File so it must run real speech analysis.
export async function reopenVideoSample(panel) {
  const file = await panel.locator(".ev-stage video, .cc-stage video").first().evaluateHandle(async video => {
    const blob = await (await fetch(video.src)).blob();
    return new File([blob], blob.type === "video/mp4" ? "Sample video.mp4" : "Sample video.webm", { type: blob.type });
  });
  try {
    await panel.getByRole("button", { name: "Start over", exact: true }).click();
    await panel.locator("input[type=file]").evaluate((input, file) => {
      const transfer = new DataTransfer();
      transfer.items.add(file);
      input.files = transfer.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }, file);
  } finally {
    await file.dispose();
  }
}

// Press every cleanup control on a loaded result and check each one changed the edit. Leaves
// the fillers and long pauses cut. Returns the length of the original in seconds.
export async function cleanUp(panel) {
  const button = name => panel.getByRole("button", { name, exact: true });
  const note = panel.locator(".ev-note"), cut = panel.locator(".ev-text .cut");
  await expect(note).toHaveText(/^Found \d+ fillers? and \d+ long pauses?\.$/);
  await expect(cut).toHaveCount(0);
  await expect(button("Undo")).toBeDisabled();
  await expect(button("Redo")).toBeDisabled();
  await button("Remove fillers").click();
  await expect(note).toHaveText(/^Removed \d+ fillers?\. Now \d+:\d\d\.\d \(was \d+:\d\d\.\d\)\.$/);
  const fillers = await cut.count();
  expect(fillers, "Remove fillers crosses words out").toBeGreaterThan(0);
  await button("Shorten pauses").click();
  await expect(note).toHaveText(/^Shortened \d+ pauses?\. Now \d+:\d\d\.\d \(was \d+:\d\d\.\d\)\.$/);
  const both = await cut.count();
  expect(both, "Shorten pauses adds to the edit").toBeGreaterThan(fillers);
  await button("Undo").click();
  await expect(cut).toHaveCount(fillers);
  await button("Redo").click();
  await expect(cut).toHaveCount(both);
  await expect(button("Redo")).toBeDisabled();
  await expect(button("Save video")).toBeEnabled();
  const video = panel.locator(".ev-stage video").first();
  await expect.poll(() => video.evaluate(v => v.duration), { message: "the preview opened the video" }).toBeGreaterThan(0);
  return video.evaluate(v => v.duration);
}

// What the panel says once a save finished, in seconds, including tenths.
export async function savedLength(panel) {
  const note = panel.locator(".ev-note");
  await expect(note).toHaveText(/ is \d+:\d\d\.\d long\.$/, { timeout: EDIT_VIDEO_SAVE });
  const [, minutes, seconds] = (await note.textContent()).match(/ is (\d+):(\d\d\.\d) long\.$/);
  return Number(minutes) * 60 + Number(seconds);
}

// Base64 of a 75 MiB file already fills Chromium's 100 MiB DevTools pipe.
// A detached file input gives both decoders the same bytes without touching the editor.
export async function withVideoFile(page, bytes, read) {
  const dir = await mkdtemp(join(tmpdir(), "td-video-"));
  try {
    const path = join(dir, Buffer.from(bytes.subarray(4, 8)).toString("latin1") === "ftyp" ? "saved.mp4" : "saved.webm");
    await writeFile(path, bytes);
    const input = await page.evaluateHandle(() => Object.assign(document.createElement("input"), { type: "file" }));
    try {
      await input.setInputFiles(path);
      return await read(input);
    } finally { await input.dispose(); }
  } finally { await rm(dir, { recursive: true, force: true }); }
}

// Reopen a saved video with the browser's own decoders, apart from the editor. `quiet` is the
// longest silence between the first and last sound, `contrast` the spread of gray levels in the
// middle frame (0 for a blank one). Decoding needs no network.
export function videoStats(page, bytes) {
  return withVideoFile(page, bytes, browserVideoStats);
}

export function browserVideoStats(input) {
  return input.evaluate(async node => {
    const file = node.files[0], mp4 = file.name.endsWith(".mp4");
    const video = document.createElement("video");
    video.muted = true;
    video.preload = "auto";
    const url = URL.createObjectURL(file);
    const event = (name, start) => new Promise((resolve, reject) => {
      video.addEventListener(name, resolve, { once: true });
      video.addEventListener("error", () => reject(Error("The saved video does not open")), { once: true });
      start();
    });
    try {
      await event("loadeddata", () => { video.src = url; });
      const { duration, videoWidth: width, videoHeight: height } = video;
      await event("seeked", () => { video.currentTime = duration / 2; });
      const canvas = new OffscreenCanvas(64, 64), g = canvas.getContext("2d");
      g.drawImage(video, 0, 0, 64, 64);
      const px = g.getImageData(0, 0, 64, 64).data, gray = [];
      for (let i = 0; i < px.length; i += 4) gray.push((px[i] + px[i + 1] + px[i + 2]) / 3);
      const mean = gray.reduce((a, b) => a + b) / gray.length;
      const contrast = Math.sqrt(gray.reduce((a, b) => a + (b - mean) ** 2, 0) / gray.length);
      const sound = await new OfflineAudioContext(1, 1, 48000).decodeAudioData(await file.arrayBuffer());
      const pcm = sound.getChannelData(0), step = 960; // 20 ms
      let last = -1, quiet = 0, loud = 0;
      for (let i = 0; i + step <= pcm.length; i += step) {
        let sum = 0;
        for (let j = i; j < i + step; j++) sum += pcm[j] ** 2;
        if (Math.sqrt(sum / step) < 0.005) continue;
        if (last >= 0) quiet = Math.max(quiet, (i - last) / 48000 - 0.02);
        last = i;
        loud++;
      }
      return { mp4, duration, width, height, contrast, sound: sound.duration, speech: loud * 0.02, quiet };
    } finally {
      video.removeAttribute("src");
      URL.revokeObjectURL(url);
    }
  });
}

// The saved file is the edit: shorter than the original, as long as the panel says, with a
// picture, speech and no trace of the two-second pause.
export function checkEdited(stats, { original, shown }) {
  expect(stats.duration, "shorter than the original").toBeLessThan(original - 1);
  expect(stats.duration).toBeGreaterThan(3);
  // One tenth for the displayed length, plus the container and audio padding.
  expect(Math.abs(stats.duration - shown), "length the panel names").toBeLessThan(0.35);
  expect(Math.abs(stats.sound - stats.duration), "sound and picture end together").toBeLessThan(0.25);
  expect(Math.min(stats.width, stats.height)).toBeGreaterThan(100);
  expect(stats.contrast, "blank picture").toBeGreaterThan(5);
  expect(stats.speech, "silent video").toBeGreaterThan(2);
  expect(stats.quiet, "the long pause is still there").toBeLessThan(1.5);
}
