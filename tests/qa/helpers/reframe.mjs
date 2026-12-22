// Shared steps for Reframe Video browser runs, on the website and in a chat card.
// The built-in sample (src/tools/reframe-video/sample.js) is drawn: a person in teal on the
// left, one in amber on the right, a speaker change at 3.44 s and 5.88 s and a camera cut to
// the person in amber at 7.92 s. Shirt colors say who a picture shows.
import { readFile } from "node:fs/promises";
import { expect } from "@playwright/test";
import { videoStats } from "./video.mjs";

export const SAMPLE_NOTE = "This sample's scenes were found ahead of time. Your own video is checked on this device.";
export const VERTICAL_NAME = /-vertical\.(?:mp4|webm)$/;
// A 4.75 s 800 x 450 drawing with sound that the site already serves. It has no faces.
export const WIDE_CLIP = "public/examples/story.mp4";
// The first run can download about 23 MB, then looks at every scene on the CPU.
export const REFRAME_READY = 300_000;
export const REFRAME_SAVE = 120_000;
const TEAL = [47, 143, 131], AMBER = [217, 150, 43];

export async function reframeReady(panel, timeout = REFRAME_READY) {
  await expect(panel.locator(".rf")).toBeVisible({ timeout });
  await expect(panel.locator("progress")).toBeHidden();
}

// Runs in the page, so it uses nothing from outside: how much of the picture is each shirt, and
// the spread of gray levels (0 for a blank picture).
function look(source, shirts) {
  const w = 90, h = 160, size = { width: source.width, height: source.height };
  if (!source.width || !source.height) return { teal: 0, amber: 0, mean: 0, contrast: 0, ...size };
  const g = new OffscreenCanvas(w, h).getContext("2d");
  g.drawImage(source, 0, 0, w, h);
  const px = g.getImageData(0, 0, w, h).data, gray = [], near = [0, 0];
  for (let i = 0; i < px.length; i += 4) {
    gray.push((px[i] + px[i + 1] + px[i + 2]) / 3);
    shirts.forEach((c, n) => { if (Math.hypot(px[i] - c[0], px[i + 1] - c[1], px[i + 2] - c[2]) < 40) near[n]++; });
  }
  const n = gray.length, mean = gray.reduce((a, b) => a + b) / n;
  return { teal: near[0] / n, amber: near[1] / n, mean, contrast: Math.sqrt(gray.reduce((a, b) => a + (b - mean) ** 2, 0) / n), ...size };
}
const SHIRTS = [TEAL, AMBER];

/** What a canvas in the panel shows now. */
export const canvasLook = canvas => canvas.evaluate(look, SHIRTS);

/** "left", "right", "both" or "nobody", from the shirts. */
export function who({ teal, amber }) {
  const left = teal > 0.03, right = amber > 0.03;
  return left && right ? "both" : left ? "left" : right ? "right" : "nobody";
}

/** Give the first scene of the sample to the person on the right, by tapping their face. */
export async function chooseRight(panel) {
  const button = name => panel.getByRole("button", { name, exact: true });
  await button("Show framing").click();
  await button("Follow the person on the right").click();
  await expect(panel.locator(".rf-note")).toHaveText("This scene now follows the person on the right.");
  await button("Show framing").click();
}

/**
 * Reopen a saved video twice: videoStats uses the browser's own player, and Mediabunny reads
 * the tracks and decodes the picture at each time asked for.
 */
export async function savedVideo(page, bytes, times) {
  const stats = await videoStats(page, bytes);
  await page.route("**/qa-video-reader.mjs", async route => route.fulfill({ contentType: "text/javascript", body: await readFile("node_modules/mediabunny/dist/bundles/mediabunny.min.mjs") }));
  // Sent as text, so `look` can go along.
  const tracks = await page.evaluate(`(${readTracks})(${JSON.stringify({ data: bytes.toString("base64"), times, shirts: SHIRTS })}, ${look})`);
  return { ...stats, ...tracks, bytes: bytes.length };
}
async function readTracks({ data, times, shirts }, look) {
  const m = await import("/qa-video-reader.mjs");
  const input = new m.Input({ source: new m.BufferSource(Uint8Array.from(atob(data), c => c.charCodeAt(0))), formats: m.ALL_FORMATS });
  try {
    const all = await input.getTracks(), video = await input.getPrimaryVideoTrack(), audio = await input.getPrimaryAudioTrack();
    const sink = new m.CanvasSink(video), looks = [];
    for (const t of times) looks.push(look((await sink.getCanvas(t)).canvas, shirts));
    return {
      kinds: all.map(track => track.type).sort(), videoCodec: await video.getCodec(), audioCodec: await audio?.getCodec(),
      videoEnd: await video.computeDuration(), audioEnd: await audio?.computeDuration(),
      size: [await video.getDisplayWidth(), await video.getDisplayHeight()], frames: (await video.computePacketStats()).packetCount, looks,
    };
  } finally { input.dispose(); }
}

/** The saved sample: 9:16, ten seconds, sound, a picture throughout and the right person in it. */
export function checkReframed(saved, people, { size = [720, 1280], length = 10 } = {}) {
  expect(saved.bytes).toBeGreaterThan(50_000);
  expect(saved.kinds).toEqual(["audio", "video"]);
  expect(saved.size).toEqual(size);
  expect([saved.width, saved.height], "size in the browser's player").toEqual(size);
  for (const [name, seconds] of Object.entries({ player: saved.duration, picture: saved.videoEnd, sound: saved.audioEnd }))
    expect(Math.abs(seconds - length), `${name} lasts ${seconds} s`).toBeLessThan(0.2);
  expect(saved.speech, "silent video").toBeGreaterThan(2);
  for (const shot of saved.looks) {
    expect(shot.mean, "black picture").toBeGreaterThan(15);
    expect(shot.contrast, "blank picture").toBeGreaterThan(5);
  }
  if (people) expect(saved.looks.map(who), "who the saved video shows").toEqual(people);
}
