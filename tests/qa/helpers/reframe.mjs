// Shared steps for Reframe Video browser runs, on the website and in a chat card.
// The built-in sample (src/tools/reframe-video/sample.js) is drawn: a person in teal on the
// left, one in amber on the right, a speaker change at 3.44 s and 5.88 s and a camera cut to
// the person in amber at 7.92 s. Shirt colors say who a picture shows.
import { readFile } from "node:fs/promises";
import { expect } from "@playwright/test";
import { browserVideoStats, withVideoFile } from "./video.mjs";

export const SAMPLE_NOTE = "This sample is already checked. Your own video is checked on this device.";
export const VERTICAL_NAME = /-vertical\.(?:mp4|webm)$/;
// A 4.75 s 800 x 450 drawing with sound that the site already serves. It has no faces.
export const WIDE_CLIP = "public/examples/story.mp4";
// The first run can download about 23 MB, then looks at every scene on the CPU.
export const REFRAME_READY = 300_000;
export const REFRAME_SAVE = 120_000;
const TEAL = [47, 143, 131], AMBER = [217, 150, 43];

// A finished video stays on screen, inert, until the next one replaces it, so seeing the
// editor is not enough: it must be ready to use.
export async function reframeReady(panel, timeout = REFRAME_READY) {
  await expect(panel.locator(".output:not([inert]) .rf")).toBeVisible({ timeout });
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

/** Give the first section of the sample to the person on the right using the speaker chip. */
export async function chooseRight(panel) {
  const button = name => panel.getByRole("button", { name, exact: true });
  await button("Person on right").click();
  await expect(panel.locator(".rf-note")).toHaveText("Section 1 now follows the person on the right.");
}

// Mediabunny for the page, under a name the site does not use.
const readerPath = "**/qa-video-reader.mjs";
async function withReader(page, read) {
  const serve = async route => route.fulfill({ contentType: "text/javascript", body: await readFile("node_modules/mediabunny/dist/bundles/mediabunny.min.mjs") });
  await page.route(readerPath, serve);
  try { return await read(); } finally { await page.unroute(readerPath, serve); }
}

/**
 * Reopen a saved video twice: videoStats uses the browser's own player, and Mediabunny reads
 * the tracks and decodes the picture at each time asked for.
 */
export async function savedVideo(page, bytes, times) {
  return withVideoFile(page, bytes, async input => {
    const stats = await browserVideoStats(input);
    const inspect = await page.evaluateHandle(`(${look})`);
    try {
      const tracks = await withReader(page, () => input.evaluate(readTracks, { times, shirts: SHIRTS, look: inspect }));
      return { ...stats, ...tracks, bytes: bytes.length };
    } finally { await inspect.dispose(); }
  });
}
async function readTracks(node, { times, shirts, look }) {
  const m = await import("/qa-video-reader.mjs");
  const input = new m.Input({ source: new m.BlobSource(node.files[0]), formats: m.ALL_FORMATS });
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

// ---- A long video ----
// The sample repeated 17 times and then its first 3 seconds: 2:53 and 69 sections, from 2 to
// 3.4 s each. Its packets are copied, so it takes no time to make and holds nobody real.
export const LONG_NAME = "long-sample", LONG_SECTIONS = 69;
const ROUNDS = 17, TAIL = 3;
export const LONG_LENGTH = ROUNDS * 10 + TAIL;

/** Before the page opens: keeps the sample when the tool makes it, and knows the long video's scenes. */
export const rememberSample = page => page.addInitScript(name => {
  Object.defineProperty(File.prototype, "_reframeAnalysis", {
    configurable: true,
    get() { return this.name.startsWith(name) ? window.longAnalysis : undefined; },
    set(value) {
      window.sampleVideo = { file: this, analysis: value };
      Object.defineProperty(this, "_reframeAnalysis", { value, configurable: true, writable: true });
    },
  });
}, LONG_NAME);

/**
 * Give the tool the long video, once its own sample is open. `known` says where its scenes are,
 * as the sample does, so it opens without the models. Otherwise the tool has to look. `panel`
 * may be in a chat card's frame.
 */
export async function chooseLong(page, panel, { known = true } = {}) {
  await withReader(page, () => panel.evaluate(repeatSample, { name: LONG_NAME, rounds: ROUNDS, tail: TAIL, known }));
  await panel.locator('input[type="file"]').evaluate(input => {
    const list = new DataTransfer();
    list.items.add(window.longVideo);
    input.files = list.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function repeatSample(_, { name, rounds, tail, known }) {
  const m = await import("/qa-video-reader.mjs"), { file, analysis } = window.sampleVideo;
  const round = analysis.duration, length = rounds * round + tail, mp4 = file.type === "video/mp4";
  const input = new m.Input({ source: new m.BlobSource(file), formats: m.ALL_FORMATS });
  const output = new m.Output({ format: mp4 ? new m.Mp4OutputFormat() : new m.WebMOutputFormat(), target: new m.BufferTarget() });
  try {
    const video = await input.getPrimaryVideoTrack(), audio = await input.getPrimaryAudioTrack(), copies = [];
    for (const track of [video, audio]) {
      const packets = [], decoderConfig = await track.getDecoderConfig(), codec = await track.getCodec();
      for await (const packet of new m.EncodedPacketSink(track).packets()) if (packet.timestamp >= 0 && packet.timestamp < round) packets.push(packet);
      const source = track === video ? new m.EncodedVideoPacketSource(codec) : new m.EncodedAudioPacketSource(codec);
      if (track === video) output.addVideoTrack(source); else output.addAudioTrack(source);
      copies.push(async () => {
        for (let i = 0; i <= rounds; i++) for (const packet of packets) {
          const timestamp = i * round + packet.timestamp;
          if (timestamp < length - 1e-3) await source.add(packet.clone({ timestamp }), { decoderConfig });
        }
        source.close();
      });
    }
    await output.start();
    await Promise.all(copies.map(copy => copy()));
    await output.finalize();
  } finally { input.dispose(); }
  window.longVideo = new File([output.target.buffer], name + (mp4 ? ".mp4" : ".webm"), { type: file.type });
  if (!known) return;
  const starts = Array.from({ length: rounds + 1 }, (_, i) => i * round), shots = analysis.shots.length;
  window.longAnalysis = {
    ...analysis, duration: length,
    shots: starts.flatMap((from, i) => analysis.shots.map(({ id, start, end }) => ({ id: id + i * shots, start: from + start, end: Math.min(length, from + end) }))).filter(shot => shot.start < length),
    tracks: starts.flatMap((from, i) => analysis.tracks.map(track => ({
      ...track, id: track.id + "-" + i, shot: track.shot + i * shots, frames: track.frames.map(frame => ({ ...frame, t: from + frame.t })).filter(frame => frame.t < length),
    }))).filter(track => track.frames.length),
    audio: { ...analysis.audio, vad: starts.flatMap(() => analysis.audio.vad).slice(0, Math.round(length / analysis.audio.hop)) },
  };
}

/** Where the section strip is, what it shows, and anything that makes the page itself scroll sideways. */
export const stripState = panel => panel.locator(".rf-strip").evaluate(strip => {
  const box = strip.getBoundingClientRect(), sections = [...strip.querySelectorAll(".rf-seg")], boxes = sections.map(node => node.getBoundingClientRect());
  const active = sections.findIndex(node => node.getAttribute("aria-selected") === "true"), needle = strip.querySelector(".rf-needle").getBoundingClientRect();
  const wide = [document.documentElement, document.body, ...document.querySelectorAll("main, .studio, .rf, .rf-deck, .rf-line, .rf-inspector")]
    .filter(node => node.scrollWidth > node.clientWidth + 1).map(node => `${node.className || node.tagName}: ${node.scrollWidth} > ${node.clientWidth}`);
  return {
    long: strip.classList.contains("rf-long"), sections: sections.length, left: strip.scrollLeft, most: strip.scrollWidth - strip.clientWidth, width: box.width,
    narrowest: Math.min(...boxes.map(b => b.width)), shortest: Math.min(...boxes.map(b => b.height)),
    // How far the chosen section and the needle are inside the strip. Below zero is out of sight.
    active, before: boxes[active].left - box.left, after: box.right - boxes[active].right, needle: needle.left + needle.width / 2 - box.left,
    inView: boxes.filter(b => b.left >= box.left - 1 && b.right <= box.right + 1).length,
    top: box.top, wide, pageX: scrollX,
  };
});

// ---- A steady analysis ----

/**
 * Stands in for the analysis workers: a download, then `look` ms for each picture and `score` ms
 * for each face in the speaker check. Two people sit in the picture and take turns every 4 s.
 */
export const steadyWorker = pace => `(${steady})(${JSON.stringify(pace)});`;
function steady({ look, score, load }) {
  const FPS = 25, wait = ms => new Promise(done => setTimeout(done, ms)), people = [["a", 0.24], ["b", 0.74]];
  let video;
  const frames = () => Math.floor(video.duration * FPS), box = x => ({ x: video.width * (x - 0.05), y: video.height * 0.3, w: video.width * 0.1, h: video.width * 0.13 });
  const sound = () => ({ hop: 1 / FPS, vad: Array.from({ length: frames() }, () => 1) });
  const steps = {
    async init({ video: about, role, port }) {
      video = about;
      if (role === "helper" || !port) for (let i = 1, total = 23e6; i <= 20; i++) {
        await wait(load / 20);
        postMessage({ message: { type: "progress", fraction: i / 20, transfer: { received: total * i / 20, total } } });
      }
      return { backend: "wasm" };
    },
    async detectFrame() { await wait(look); return { faces: 2 }; },
    async score({ startFrame, frames, trackCrops }) {
      await wait(score);
      return trackCrops.map(({ trackId }) => ({
        trackId, scores: Float32Array.from({ length: frames }, (_, i) => (Math.floor((startFrame + i) / FPS / 4) % 2 ? "b" : "a") === trackId ? 0.95 : 0.03),
      }));
    },
    listen: () => ({ audio: sound(), graphs: {} }),
    initAsd: ({ ranges }) => ({ audio: sound(), spoken: ranges }),
    finishPass1() {
      const { width, height, duration, fps, hasAudio, hasSound, out } = video, n = frames(), whole = { shotId: 0, start: 0, end: duration };
      return {
        analysis: {
          width, height, duration, fps, hasAudio, hasSound, out, speakerChecked: false, shots: [{ id: 0, start: 0, end: duration }], audio: { hop: 1 / FPS, vad: [] },
          tracks: people.map(([id, x]) => ({ id, shot: 0, kind: "person", score: 0.98, frames: Array.from({ length: n }, (_, i) => ({ t: i / FPS, faceBox: box(x), personBox: { x: width * (x - 0.12), y: height * 0.25, w: width * 0.24, h: height * 0.75 } })) })),
        },
        multiFaceRanges: [{ ...whole, tracks: people.map(([trackId]) => ({ trackId })) }],
        trackBoxesByShot: { 0: Object.fromEntries(people.map(([id, x]) => { const { x: left, y, w, h } = box(x); return [id, { first: 0, boxes: Float32Array.from({ length: 4 * n }, (_, i) => [left, y, w, h][i % 4]) }]; })) },
      };
    },
  };
  let last = Promise.resolve();
  onmessage = ({ data: { id, type, ...data } }) => { last = last.then(async () => postMessage({ id, result: await steps[type]?.(data) })); };
}

const WORKER = /\/edit-video-runtime\/reframe-worker\.js(?:\?|$)/;
// Another worker in place of the one that holds the models.
export const replaceWorker = (page, body) => page.context().route(WORKER, route => route.fulfill({ contentType: "text/javascript", body,
  headers: { "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin", "cross-origin-embedder-policy": "require-corp" } }));

export async function open(page) {
  await page.goto("/reframe-video");
  const panel = page.locator('main[data-panel="reframe-video"]');
  const button = name => panel.getByRole("button", { name, exact: true });
  await expect(button("Choose a video")).toBeVisible();
  return {
    panel, button, note: panel.locator(".rf-note"), clock: panel.locator(".timecode"), stage: panel.getByRole("img", { name: "Vertical preview" }),
    guide: panel.locator(".rf-wide canvas"), choose: files => panel.locator('input[type="file"]').setInputFiles(files),
  };
}
export async function openSample(page) {
  const ui = await open(page);
  await ui.button("Try a sample").click();
  await reframeReady(ui.panel, 60_000);
  await expect.poll(async () => who(await canvasLook(ui.stage)), { message: "the preview has painted" }).toBe("left");
  return ui;
}
