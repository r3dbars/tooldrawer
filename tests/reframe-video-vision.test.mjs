// Reframe Video's analysis: sound features, shots, boxes, tracks, speaker scores,
// slides, and the order the worker does it all in, alone, with a helper and on a
// graphics card. The models and the card are stand-ins and every picture is made up
// here; nothing is downloaded.
import test from "node:test";
import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { FILES as RUNTIME_FILES, JSPI_FILES, ORT_FILES } from "../scripts/edit-video-runtime.mjs";
import { createCard, expectedOf, findCard, softwareGpu } from "../src/tools/reframe-video/accelerate.js";
import { CEPS, frameCount, mfcc, toInt16 } from "../src/tools/reframe-video/mfcc.js";
import { createBlocks, createShotDetector, FEATURES, findTransitions, joinFeatures, likeness, readPicture, toShots } from "../src/tools/reframe-video/shots.js";
import { createFaceDetector, createPersonObjectDetector, createPlanar, decodeFaces, decodeThings, faceInput, iou, nms, sigmoid, toPlanar } from "../src/tools/reframe-video/detectors.js";
import { assign, between, cropBoxes, frameRange, people, prominent, stitch, trackShots } from "../src/tools/reframe-video/tracker.js";
import { calibrate, createSpeakerModel, CROP_SPEC, pieceLength, runSileroVad, runsOf, soundFeatures, speechSpans, TALKSET_CROP } from "../src/tools/reframe-video/asd.js";
import { createBarFinder } from "../src/tools/reframe-video/bars.js";
import { createScreenFinder, gridOf, lumaOf, screenContent } from "../src/tools/reframe-video/screen.js";
import { createAnalysis, createFaceWatch, createLookPlan, describe, lookOf, patternOf, someoneFaceless, threadsFor } from "../src/tools/reframe-video/worker.js";
import { watchLoads } from "../src/tools/reframe-video/loads.js";
import { boxReader, putScores } from "../src/tools/reframe-video/analyze.js";
import { planVideo } from "../src/tools/reframe-video/planner.js";

const close = (a, b, by = 1e-6, note) => assert.ok(Math.abs(a - b) <= by, `${note ?? ""} ${a} is not within ${by} of ${b}`);
const tone = (hz, seconds, loud = 8000) => Int16Array.from({ length: seconds * 16000 }, (_, i) => Math.round(loud * Math.sin(2 * Math.PI * hz * i / 16000)));
const range = (n, make) => Array.from({ length: n }, (_, i) => make(i));
// The same made-up numbers every time.
const dice = (seed = 1) => () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const pixels = (n, roll) => Uint8ClampedArray.from({ length: 4 * n }, () => 256 * roll());

// ---- Black bars ----

// Pictures of 640x360, each painted by light(x, y, picture), from 0 to 255.
const activeOf = (pictures, light, video = { width: 1280, height: 720 }) => {
  const bars = createBarFinder();
  for (let n = 0; n < pictures; n++) {
    const rgba = new Uint8ClampedArray(640 * 360 * 4);
    for (let y = 0, p = 0; y < 360; y++) for (let x = 0; x < 640; x++, p += 4) rgba.fill(light(x, y, n), p, p + 3);
    bars.push(rgba, 640, 360);
  }
  return bars.active(video);
};
const within = (v, a, b) => v >= a && v < b;
// A lit picture between bars that carry the noise a saved video has.
const film = (x, y, n) => within(y, 40, 320) ? 60 + (x + y + n) % 100 : (x * 7 + y + n) % 12;

test("black bars on two opposite sides are left out, and nothing of the picture is", () => {
  assert.deepEqual(activeOf(3, film), { x: 0, y: 82, w: 1280, h: 556 });
  assert.deepEqual(activeOf(3, (x, y) => within(x, 80, 560) ? 120 : 0), { x: 162, y: 0, w: 956, h: 720 });
  assert.deepEqual(activeOf(3, (x, y) => within(x, 80, 560) && within(y, 30, 330) ? 120 : 0), { x: 162, y: 62, w: 956, h: 596 });
  // A fade to black, and a small logo in a bar.
  assert.deepEqual(activeOf(3, (x, y, n) => n === 1 ? 0 : film(x, y, n)), { x: 0, y: 82, w: 1280, h: 556 });
  assert.deepEqual(activeOf(2, (x, y, n) => within(x, 540, 610) && within(y, 335, 341) ? 220 : film(x, y, n)), { x: 0, y: 82, w: 1280, h: 556 });
  // Two people in a call, whose tiles end a line or two apart.
  assert.deepEqual(activeOf(2, (x, y) => within(x, 45, 280) && within(y, 90, 266) || within(x, 320, 635) && within(y, 91, 269) ? 140 : 0, { width: 640, height: 360 }),
    { x: 0, y: 92, w: 640, h: 173 });
});

test("a dark scene is not a bar", () => {
  const none = (light, pictures = 2) => assert.equal(activeOf(pictures, light), null);
  none(() => 0);
  none(() => 90);
  none((x, y) => within(y, 60, 360) ? 90 : 0); // One side only.
  none((x, y) => within(y, 3, 357) ? 90 : 0); // A line or two at the edge.
  none((x, y) => 200 * Math.exp(-((x - 320) ** 2 + (y - 180) ** 2) / 9000)); // One person in a spotlight.
  none((x, y) => Math.max(0, 120 * Math.sin(Math.PI * y / 360) - 40)); // Night, darker toward the top and the bottom.
  none((x, y) => within(x, 260, 380) && within(y, 100, 200) ? 150 : 0); // A lit window in the dark.
  // Bars in part of the video only, or with subtitles in them.
  none((x, y, n) => n === 29 ? 90 : film(x, y, n), 30);
  none((x, y, n) => n === 1 && within(x, 150, 490) && within(y, 330, 345) ? 230 : film(x, y, n));
});

// ---- Sound features ----

test("sound features have one row every 10 ms, and silence has the floor value", () => {
  assert.deepEqual([0, 300, 400, 401, 560, 561, 16000].map(frameCount), [1, 1, 1, 2, 2, 3, 99]);
  const quiet = mfcc(new Int16Array(16000));
  assert.equal(quiet.length, 99 * CEPS);
  for (let f = 0; f < 99; f++) {
    close(quiet[f * CEPS], Math.log(2 ** -52), 1e-4);
    // Every band is equal, so the cosine transform has nothing left to say.
    for (let c = 1; c < CEPS; c++) close(quiet[f * CEPS + c], 0, 1e-4);
  }
});

test("the first sound feature is the energy of the frame", () => {
  const frame = tone(1000, 0.025), got = mfcc(frame)[0];
  // Parseval: the spectrum's energy is the signal's, and half of it is kept.
  let sum = 0;
  for (let i = 0; i < 400; i++) sum += (frame[i] - (i ? 0.97 * frame[i - 1] : 0)) ** 2;
  close(got, Math.log(sum / 2), 0.01);
  // Ten times louder adds 2 ln 10 to the energy and leaves the shape alone.
  const soft = mfcc(tone(440, 0.5, 1000)), loud = mfcc(tone(440, 0.5, 10000));
  close(loud[10 * CEPS] - soft[10 * CEPS], 2 * Math.log(10), 0.01);
  for (let c = 1; c < 4; c++) close(loud[10 * CEPS + c], soft[10 * CEPS + c], 0.5);
  assert.ok(Math.abs(mfcc(tone(300, 0.1))[1] - mfcc(tone(5000, 0.1))[1]) > 10, "low and high tones differ");
});

test("sound features can run past the end of the sound", () => {
  const sound = tone(500, 1), whole = mfcc(sound), longer = mfcc(sound, 200);
  assert.equal(longer.length, 200 * CEPS);
  assert.deepEqual([...longer.subarray(0, 97 * CEPS)], [...whole.subarray(0, 97 * CEPS)]);
  close(longer[199 * CEPS], Math.log(2 ** -52), 1e-4);
  assert.ok(soundFeatures(sound, 3).length >= 4 * 75 * CEPS);
  assert.deepEqual([...toInt16([0, 1, -1, 2, 0.5])], [0, 32767, -32768, 32767, 16384]);
});

// ---- Shots ----

// Plain 100x100 pictures side by side, the way the reader sends them.
function atlas(colors) {
  const n = colors.length, out = new Uint8ClampedArray(n * 40000);
  for (let y = 0; y < 100; y++) for (let k = 0; k < n; k++) for (let x = 0; x < 100; x++) out.set([...colors[k], 255], ((y * n + k) * 100 + x) * 4);
  return out;
}

test("pictures are read as blue, green, red with a 64-step colour count", () => {
  const planar = new Float32Array(30000), { hist, blocks } = readPicture(atlas([[0, 0, 0], [255, 128, 0]]), 2, 1, planar);
  close(planar[0], 0);
  close(planar[10000], 128 / 255);
  close(planar[20000], 1);
  // b * 16 + g * 4 + r, with 128 in step 2 and 255 in step 3.
  assert.equal(hist.indexOf(1), 0 * 16 + 2 * 4 + 3);
  close(hist.reduce((a, b) => a + b), 1);
  assert.deepEqual([...blocks.slice(0, 3)], [255, 128, 0]);
});

test("the quick way to read a picture gives the numbers of the plain way", () => {
  const roll = dice(3), columns = 3, rgba = pixels(columns * 10000, roll);
  for (let index = 0; index < columns; index++) {
    const planar = new Float32Array(30001), { hist, blocks } = readPicture(rgba, columns, index, planar, 1);
    const want = new Float32Array(30001), counts = new Float32Array(64), sums = new Float64Array(300);
    for (let y = 0, i = 0; y < 100; y++) for (let x = 0; x < 100; x++, i++) {
      const at = ((y * columns + index) * 100 + x) * 4;
      let bin = 0;
      for (let c = 0; c < 3; c++) {
        const v = rgba[at + c];
        want[1 + (2 - c) * 10000 + i] = v / 255;
        bin += 4 ** c * Math.trunc(Math.fround(Math.fround(v / 255) * Math.fround(3.999)));
        sums[3 * (Math.floor(y / 10) * 10 + Math.floor(x / 10)) + c] += v;
      }
      counts[bin]++;
    }
    assert.deepEqual(planar, want);
    assert.deepEqual(hist, counts.map(n => n / 10000));
    assert.deepEqual([...blocks], [...sums].map(v => Math.round(v / 100)));
  }
});

test("small pictures are kept in one list, in order", () => {
  const blocks = createBlocks(), one = i => Uint8Array.from({ length: 300 }, (_, k) => (i * 7 + k) % 256);
  for (let i = 0; i < 2500; i++) blocks.push(one(i));
  for (const i of [0, 1023, 1024, 1535, 1536, 2499]) assert.deepEqual([...blocks.at(i)], [...one(i)], `picture ${i}`);
});

test("the colour count goes in the middle of the picture values", () => {
  const out = new Float32Array(FEATURES + 2);
  joinFeatures(Float32Array.from({ length: 832 }, (_, i) => i + 1), new Float32Array(64).fill(-1), out, 1);
  assert.equal(FEATURES, 896);
  assert.deepEqual([out[0], out[1], out[128], out[129], out[192], out[193], out[896], out[897]], [0, 1, 128, -1, -1, 129, 832, 0]);
});

const chance = (n, marks) => { const p = new Float32Array(3 * n); for (const [i, cut, fade] of marks) p.set([0, cut, fade], 3 * i); return p; };

test("cuts need 0.7 and fades 0.8, and a broken fade is joined", () => {
  assert.deepEqual(findTransitions(chance(40, [[5, 0.69, 0], [10, 0.7, 0], [20, 0, 0.79]])), [{ kind: "cut", start: 10, end: 10 }]);
  assert.deepEqual(findTransitions(chance(60, [[10, 0, 0.8], [19, 0, 0.9], [40, 0, 0.9]])),
    [{ kind: "fade", start: 10, end: 19 }, { kind: "fade", start: 40, end: 40 }]);
  // Two hot frames are one cut, at the surer one.
  assert.deepEqual(findTransitions(chance(20, [[7, 0.75, 0], [8, 0.99, 0]])), [{ kind: "cut", start: 8, end: 8 }]);
});

test("a flash is not a cut, but a fade between alike pictures is kept", () => {
  const picture = seed => Uint8Array.from({ length: 300 }, (_, i) => (i * seed * 37) % 251), same = picture(3), other = picture(11);
  const flash = range(20, i => i === 10 ? new Uint8Array(300).fill(255) : same), real = range(20, i => i < 10 ? same : other);
  const hot = chance(20, [[10, 0.95, 0]]), soft = chance(20, [[10, 0, 0.95]]);
  assert.deepEqual(findTransitions(hot, flash), []);
  assert.equal(findTransitions(hot, real).length, 1);
  assert.equal(findTransitions(soft, flash).length, 1);
});

test("shots cover the video on the frames' own times", () => {
  const times = range(100, i => +(i / 29.97).toFixed(4));
  const shots = toShots([{ kind: "cut", start: 30, end: 30 }, { kind: "fade", start: 60, end: 69 }], times, 3.4);
  assert.deepEqual(shots, [
    { id: 0, start: 0, end: times[30] },
    { id: 1, start: times[30], end: times[65], cleanTo: times[60] },
    { id: 2, start: times[65], end: 3.4, cleanFrom: times[70] },
  ]);
  // Fading in from black and out to it are not new shots.
  assert.deepEqual(toShots([{ kind: "fade", start: 0, end: 9 }, { kind: "fade", start: 90, end: 99 }], times, 3.4),
    [{ id: 0, start: 0, end: 3.4, cleanFrom: times[10], cleanTo: times[90] }]);
  assert.deepEqual(toShots([], [], 5), [{ id: 0, start: 0, end: 5 }]);
});

// A runtime whose models are plain functions, found by the first byte of the file.
function fakeOrt(models) {
  const log = { open: 0, created: [] };
  models = { ...models };
  class Tensor { constructor(type, data, dims) { Object.assign(this, { type, data, dims }); if (dims.reduce((a, b) => a * b, 1) !== data.length) throw Error("Wrong tensor size"); } }
  return { log, models, Tensor, InferenceSession: { async create(bytes) {
    const run = models[bytes[0]];
    if (!run) throw Error("no such model");
    log.open++;
    log.created.push(bytes[0]);
    return { run: async feed => models[bytes[0]](feed), release: async () => { log.open--; } };
  } } };
}
const out = (data, dims) => ({ data: Float32Array.from(data), dims });
// Reports a cut wherever the colour count, in the middle, changes.
const shotModels = seen => ({
  1: ({ x }) => ({ y: out(new Float32Array(x.dims[0] * 832), [x.dims[0], 832]) }),
  2: ({ x }) => {
    const n = x.dims[1], y = new Float32Array(3 * n), bin = i => x.data.subarray(i * 896 + 128, i * 896 + 192).indexOf(1);
    seen?.push(n);
    for (let i = 1; i < n; i++) if (bin(i) !== bin(i - 1)) y[3 * i + 1] = 1;
    return { y: out(y, [n, 3]) };
  },
});

test("a long video is read in overlapping windows without losing a cut at the seam", async () => {
  const seen = [], ort = fakeOrt(shotModels(seen)), finder = await createShotDetector(ort, [1], [2], {});
  const red = [255, 0, 0], blue = [0, 0, 255], cuts = new Set([4096, 5000]), total = 5100;
  const pair = { a: atlas(Array(10).fill(red)), b: atlas(Array(10).fill(blue)) };
  let color = red;
  for (let from = 0; from < total;) {
    // Batches end at each change, so one ready-made atlas does for all of them.
    let n = 1;
    if (cuts.has(from)) color = color === red ? blue : red;
    while (n < 10 && from + n < total && !cuts.has(from + n)) n++;
    await finder.push(color === red ? pair.a : pair.b, range(n, i => (from + i) / 25));
    from += n;
  }
  const shots = await finder.finish(total / 25);
  assert.deepEqual(shots.map(s => s.start), [0, 4096 / 25, 5000 / 25]);
  assert.deepEqual(seen, [4160, 5100 - 4032]);
  await finder.release();
  assert.equal(ort.log.open, 0);
});

// The page and the command send 25 pictures at a time, which does not divide into the steps of 8.
// Ten minutes at 30 pictures a second fills the window four times.
test("a video of any length is read 25 pictures at a time", async () => {
  const ort = fakeOrt(shotModels()), finder = await createShotDetector(ort, [1], [2], {}), total = 18000;
  const red = [255, 0, 0], blue = [0, 0, 255], cuts = [4096, 8192, 8256, 12300, 17990];
  const isBlue = i => cuts.filter(c => c <= i).length % 2 === 1, same = [red, blue].map(c => atlas(Array(25).fill(c)));
  for (let from = 0; from < total; from += 25) {
    const at = range(25, i => (from + i) / 30), blues = at.map((_, i) => isBlue(from + i));
    const picture = blues.every(b => b === blues[0]) ? same[+blues[0]] : atlas(blues.map(b => b ? blue : red));
    await finder.push(picture, at);
  }
  const shots = await finder.finish(total / 30);
  assert.deepEqual(shots.map(s => s.start), [0, ...cuts.map(c => c / 30)]);
  await finder.release();
});

// ---- Boxes ----

function faceOutput(padW, padH, faces) {
  const o = {};
  for (const s of [8, 16, 32]) {
    const cells = padW / s * (padH / s);
    for (const [name, size] of [["cls", 1], ["obj", 1], ["bbox", 4], ["kps", 10]]) o[`${name}_${s}`] = { data: new Float32Array(cells * size) };
  }
  for (const { s, r, c, cls = 1, obj = 1, w, h } of faces) {
    const i = r * padW / s + c;
    o["cls_" + s].data[i] = cls;
    o["obj_" + s].data[i] = obj;
    o["bbox_" + s].data.set([0.5, 0.25, Math.log(w / s), Math.log(h / s)], 4 * i);
    o["kps_" + s].data.set([-1, 0, 1, 0, 0, 1, -1, 2, 1, 2], 10 * i);
  }
  return o;
}

test("face boxes and eyes come out in source pixels", () => {
  const [face, ...rest] = decodeFaces(faceOutput(640, 384, [{ s: 16, r: 5, c: 10, w: 64, h: 80, cls: 0.81 }]), 640, 384, { scaleX: 3, scaleY: 3 });
  assert.equal(rest.length, 0);
  close(face.score, 0.9);
  // Centre (10.5 * 16, 5.25 * 16) = (168, 84), three times larger in the source.
  for (const [k, v] of Object.entries({ x: (168 - 32) * 3, y: (84 - 40) * 3, w: 192, h: 240 })) close(face.box[k], v, 1e-3, k);
  assert.deepEqual(face.eyes, [{ x: 9 * 16 * 3, y: 5 * 16 * 3 }, { x: 11 * 16 * 3, y: 5 * 16 * 3 }]);
  assert.equal(face.kps.length, 5);
});

test("weak faces are dropped and one face is reported once", () => {
  const found = decodeFaces(faceOutput(640, 384, [
    { s: 16, r: 5, c: 10, w: 64, h: 80, cls: 0.9 }, { s: 16, r: 5, c: 11, w: 64, h: 80 }, // the same face twice
    { s: 32, r: 8, c: 15, w: 64, h: 80, cls: 0.5, obj: 0.7 }, // under 0.6
    { s: 8, r: 30, c: 5, w: 30, h: 30, cls: 3, obj: 5 }, // out of range values count as 1
  ]), 640, 384);
  assert.deepEqual(found.map(f => f.score), [1, 1]);
  close(iou({ x: 0, y: 0, w: 10, h: 10 }, { x: 5, y: 0, w: 10, h: 10 }), 1 / 3);
  assert.equal(iou({ x: 0, y: 0, w: 10, h: 10 }, { x: 10, y: 0, w: 10, h: 10 }), 0);
  const box = { x: 0, y: 0, w: 10, h: 10 };
  assert.deepEqual(nms([{ box, score: 0.4 }, { box, score: 0.8 }], 0.3).map(d => d.score), [0.8]);
});

test("the face model sees the video's true shape, padded to 32", () => {
  assert.deepEqual(faceInput(1920, 1080), { w: 640, h: 360, padW: 640, padH: 384 });
  assert.deepEqual(faceInput(1080, 1080), { w: 640, h: 640, padW: 640, padH: 640 });
  assert.deepEqual(faceInput(2560, 1072), { w: 640, h: 268, padW: 640, padH: 288 });
});

test("people and things come out in source pixels, strongest first", () => {
  const logits = new Float32Array(4 * 80).fill(-9), boxes = Float32Array.from([0.5, 0.5, 0.2, 0.4, 0.1, 0.5, 0.4, 1, 0.5, 0.5, 0.1, 0.1, 0.5, 0.5, 0, 0]);
  logits[0] = 1; // a person
  logits[80 + 16] = 3; // a dog, partly outside the picture
  logits[160 + 2] = -2; // too unsure
  logits[240] = 5; // no size at all
  const found = decodeThings({ logits: { data: logits, dims: [1, 4, 80] }, pred_boxes: { data: boxes, dims: [1, 4, 4] } }, 1000, 500);
  assert.deepEqual(found.map(d => [d.classId, d.isPerson]), [[16, false], [0, true]]);
  close(found[1].score, sigmoid(1));
  for (const [k, v] of Object.entries({ x: 0, y: 0, w: 300, h: 500 })) close(found[0].box[k], v, 1e-3, k);
  for (const [k, v] of Object.entries({ x: 400, y: 150, w: 200, h: 200 })) close(found[1].box[k], v, 1e-3, k);
});

test("pixels are resized, padded and put in the order each model wants", async () => {
  const rgba = Uint8ClampedArray.from([0, 10, 20, 255, 100, 110, 120, 255]);
  assert.deepEqual([...toPlanar(rgba, 2, 1, { padW: 3, bgr: true })], [20, 120, 0, 10, 110, 0, 0, 100, 0]);
  assert.deepEqual([...toPlanar(rgba, 2, 1, { w: 4 })].slice(0, 4), [0, 25, 75, 100]);
  let fed;
  const ort = fakeOrt({ 5: feed => (fed = feed.pixel_values, { logits: out(new Float32Array(80), [1, 1, 80]), pred_boxes: out([0.5, 0.5, 1, 1], [1, 1, 4]) }) });
  const things = await createPersonObjectDetector(ort, [5], {});
  const [all] = await things.detect(new Uint8ClampedArray(640 * 360 * 4).fill(255), 640, 360, { width: 1920, height: 1080 });
  assert.deepEqual(fed.dims, [1, 3, 640, 640]);
  close(fed.data[0], 1);
  close(all.box.w, 1920, 1e-3);
});

test("one array serves every picture of a size, with the numbers of a new one", () => {
  const roll = dice(5);
  for (const [w, h, options] of [
    [64, 36, { w: 64, h: 36, padW: 64, padH: 64, bgr: true }], // only the order changes
    [64, 36, { w: 64, h: 64, scale: 1 / 255 }], [64, 36, { w: 21, h: 40, padW: 32, padH: 40 }], [3, 5, { w: 11, h: 2 }],
  ]) {
    const make = createPlanar(w, h, options), { padW = options.w, padH = options.h, scale = 1, bgr } = options, G = padW * padH;
    let last;
    for (let k = 0; k < 3; k++) {
      const rgba = pixels(w * h, roll), want = new Float32Array(3 * G);
      const place = (i, size, from) => { const at = Math.min(from - 1, Math.max(0, (i + 0.5) * from / size - 0.5)), lo = Math.floor(at); return [lo, Math.min(from - 1, lo + 1), at - lo]; };
      for (let y = 0; y < options.h; y++) for (let x = 0; x < options.w; x++) for (let c = 0; c < 3; c++) {
        const [x0, x1, kx] = place(x, options.w, w), [y0, y1, ky] = place(y, options.h, h), at = (px, py) => rgba[(py * w + px) * 4 + (bgr ? 2 - c : c)];
        const top = at(x0, y0) + (at(x1, y0) - at(x0, y0)) * kx, low = at(x0, y1) + (at(x1, y1) - at(x0, y1)) * kx;
        want[c * G + y * padW + x] = (top + (low - top) * ky) * scale;
      }
      const got = make(rgba);
      assert.deepEqual(got, want);
      if (last) assert.equal(got, last, "no new array for each picture");
      last = got;
    }
  }
});

test("every picture's tensors are let go, also when a run fails", async () => {
  let live = 0, broken = false;
  class Tensor { constructor(type, data, dims) { live++; Object.assign(this, { type, data, dims }); } dispose() { live--; } }
  const answers = { 3: () => faceOutput(640, 384, []), 5: () => ({ logits: { data: new Float32Array(80).fill(-9), dims: [1, 1, 80] }, pred_boxes: { data: new Float32Array(4) } }) };
  const ort = { Tensor, InferenceSession: { create: async ([id]) => ({ release() {}, run: async () => {
    if (broken) throw Error("no");
    const all = answers[id]();
    for (const one of Object.values(all)) { live++; one.dispose = () => live--; }
    return all;
  } }) } };
  const picture = new Uint8ClampedArray(640 * 360 * 4), models = [await createFaceDetector(ort, [3], {}), await createPersonObjectDetector(ort, [5], {})];
  for (const model of models) {
    broken = false;
    for (let i = 0; i < 3; i++) await model.detect(picture, 640, 360);
    assert.equal(live, 0);
    broken = true;
    await assert.rejects(model.detect(picture, 640, 360));
    assert.equal(live, 0);
  }
});

// ---- Tracks ----

const W = 1920, H = 1080;
const faceAt = (x, y = 300, size = 150) => ({ box: { x: x - size / 2, y, w: size, h: size * 1.2 }, score: 0.92, eyes: [{ x: x - 30, y: y + 70 }, { x: x + 30, y: y + 70 }] });
const bodyAt = (x, y = 240) => ({ box: { x: x - 230, y, w: 460, h: 800 }, score: 0.9 });
const sampleAt = (i, { faces = [], bodies = [], objects = [], looked = i % 2 === 0 }) => ({ t: i / 5, looked, faces, bodies: looked ? bodies : [], objects: looked ? objects : [] });
const oneShot = end => [{ id: 0, start: 0, end }];
const track = (samples, shots) => trackShots(samples, shots, { width: W, height: H });

test("pairing takes the cheapest whole answer and refuses what is not allowed", () => {
  assert.deepEqual(assign([[1, 2], [1.1, 9]], 5).sort(), [[0, 1], [1, 0]]);
  assert.deepEqual(assign([[1, 9, 9], [9, 9, 9]], 5), [[0, 0]]);
  assert.deepEqual(assign([], 5), []);
});

test("a face joins the body it sits on", () => {
  const n = ({ box: { x, y, w, h }, ...d }) => ({ ...d, box: [x, y, x + w, y + h].map(v => v / H) });
  const joined = people([n(faceAt(500)), n(faceAt(1400))], [n(bodyAt(1400)), n(bodyAt(500)), n(bodyAt(960))]);
  assert.equal(joined.length, 3);
  close(joined[0].body.box[0], (500 - 230) / H);
  close(joined[1].body.box[0], (1400 - 230) / H);
  assert.equal(joined[2].face, null);
});

test("two people become two steady tracks at 25 frames a second", () => {
  const { tracks, ranges, boxes } = track(range(20, i => sampleAt(i, { faces: [faceAt(500 + 4 * i), faceAt(1400)], bodies: [bodyAt(500 + 4 * i), bodyAt(1400)] })), oneShot(4));
  assert.equal(tracks.length, 2);
  assert.deepEqual(ranges, [{ shotId: 0, start: 0, end: 4, tracks: tracks.map(t => ({ trackId: t.id })) }]);
  const left = tracks.find(t => t.frames[0].faceBox.x < 900), { frames } = left;
  assert.equal(frames.length, 100);
  frames.forEach((f, i) => { close(f.t, i / 25); assert.equal(f.asdScore, null); assert.equal(f.eyes.length, 2); assert.ok(f.personBox); });
  // Halfway between two sightings, in source pixels.
  close(frames[12].faceBox.x, 500 + 4 * 12 / 5 - 75, 0.01);
  close(frames[12].eyes[0].y, 370, 0.01);
  assert.equal(left.kind, "person");
  assert.ok(!left.id.includes("+"));
  assert.equal(boxes[0][left.id].boxes.length, 400);
});

test("one person is not worth asking who speaks, and keeps the times that were read", () => {
  const { tracks, ranges } = track(range(20, i => sampleAt(i, { faces: [faceAt(900)], bodies: [bodyAt(900)] })), oneShot(4));
  assert.deepEqual([tracks.length, ranges.length, tracks[0].frames.length], [1, 0, 20]);
});

test("no track crosses a cut, and mixed pictures in a dissolve are left out", () => {
  const samples = range(30, i => sampleAt(i, { faces: [faceAt(900)], bodies: [bodyAt(900)] }));
  const shots = [{ id: 0, start: 0, end: 2 }, { id: 1, start: 2, end: 4.5, cleanTo: 4 }, { id: 2, start: 4.5, end: 6, cleanFrom: 5 }];
  const { tracks } = track(samples, shots);
  assert.deepEqual(tracks.map(t => t.shot), [0, 1, 2]);
  assert.equal(new Set(tracks.map(t => t.id)).size, 3);
  assert.deepEqual(tracks.map(t => [t.frames[0].t, t.frames.at(-1).t]), [[0, 1.8], [2, 3.8], [5, 5.8]]);
});

test("a turned head keeps its person through the body, without an invented face", () => {
  const { tracks } = track(range(40, i => {
    const away = i >= 10 && i < 25;
    return sampleAt(i, { faces: away ? [faceAt(1400)] : [faceAt(500), faceAt(1400)], bodies: [bodyAt(500), bodyAt(1400)], looked: away || i % 2 === 0 });
  }), oneShot(8));
  assert.equal(tracks.length, 2);
  const turned = tracks.find(t => t.frames[0].personBox.x < 900);
  assert.equal(turned.frames.length, 200);
  assert.ok(turned.frames.every(f => f.personBox));
  assert.ok(turned.frames.filter(f => f.t > 1.85 && f.t < 4.95).every(f => f.faceBox === null && f.eyes === null));
  assert.ok(turned.frames.filter(f => f.t >= 5).every(f => f.faceBox));
});

test("a face missed once is bridged, and someone lost for longer comes back as the same person", () => {
  const missed = track(range(20, i => sampleAt(i, { faces: i === 7 ? [] : [faceAt(900)], looked: false })), oneShot(4)).tracks;
  assert.equal(missed.length, 1);
  assert.ok(missed[0].frames.every(f => f.faceBox));
  const hidden = track(range(40, i => sampleAt(i, { faces: i >= 10 && i < 26 ? [] : [faceAt(900)], looked: true })), oneShot(8)).tracks;
  assert.equal(hidden.length, 1);
  assert.ok(!hidden[0].frames.some(f => f.t > 2.1 && f.t < 4.9));
  assert.equal(stitch([{ hits: 3, look: {}, points: [{ t: 0, head: [0, 0, 1, 1] }] }, { hits: 3, look: {}, points: [{ t: 9, head: [0, 0, 1, 1] }] }]).length, 2);
});

test("someone filmed from behind is kept between the searches for bodies, then given their face", () => {
  const { tracks } = track(range(20, i => sampleAt(i, { faces: i >= 11 ? [faceAt(900)] : [], bodies: [bodyAt(900)] })), oneShot(4));
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].frames[0].faceBox, null);
  assert.ok(tracks[0].frames.at(-1).faceBox);
});

test("only the faces that matter in a shot are asked about", () => {
  const face = (trackId, height, x = 960, seen = 10) => ({ trackId, boxes: Float32Array.from(range(10, i => i < seen ? [x - height / 2, 100, height, height] : Array(4).fill(NaN)).flat()) });
  const ask = (...faces) => [...prominent(faces, { width: W, height: H })];
  assert.deepEqual(ask(face("a", 200), face("b", 190)), ["a", "b"]);
  // At most four: large, often in view and near the middle come first.
  assert.deepEqual(ask(face("edge", 200, 120), face("brief", 200, 960, 3), face("a", 200), face("b", 210), face("c", 205)), ["b", "c", "a", "edge"]);
  assert.deepEqual(ask(face("a", 200), face("behind", 39), face("b", 41)), ["a", "b"], "far smaller than the tallest");
  assert.deepEqual(ask(face("a", 60), face("tiny", 16), face("b", 17)), ["a", "b"], "too small to read a mouth");
  assert.deepEqual(ask(face("never", 0, 960, 0)), []);
  // Those left out are still followed. They only get no scores.
  const row = [200, 550, 900, 1250, 1600], { tracks, ranges, boxes } = track(range(20, i => sampleAt(i, { faces: row.map(x => faceAt(x)) })), oneShot(4));
  assert.deepEqual([tracks.length, ranges[0].tracks.length, Object.keys(boxes[0]).length], [5, 4, 5]);
  const crowd = track(range(20, i => sampleAt(i, { faces: [faceAt(900), faceAt(300, 300, 28)] })), oneShot(4));
  assert.deepEqual([crowd.tracks.length, crowd.ranges.length], [2, 0], "one guest and a passer-by need no speaker check");
});

test("a single stray box is nobody, and things only count where nobody is", () => {
  assert.equal(track(range(20, i => sampleAt(i, { faces: i === 5 ? [faceAt(900)] : [], looked: true })), oneShot(4)).tracks.length, 0);
  const cup = { box: { x: 800, y: 400, w: 300, h: 300 }, score: 0.8, classId: 41 };
  const alone = track(range(10, i => sampleAt(i, { objects: [cup] })), oneShot(2)).tracks;
  assert.deepEqual(alone.map(t => [t.kind, t.id, t.frames.length]), [["object", "s0o1", 10]]);
  assert.equal(alone[0].frames[3].faceBox, null);
  assert.deepEqual(track(range(10, i => sampleAt(i, { objects: [cup], faces: [faceAt(300)] })), oneShot(2)).tracks.map(t => t.kind), ["person"]);
});

test("crop boxes shrug off a jump of one frame and leave gaps empty", () => {
  const frames = range(50, i => ({ t: i / 25, faceBox: i >= 40 ? null : { x: i === 20 ? 700 : 500, y: 100, w: 100, h: 120 } }));
  const boxes = cropBoxes(frames, 0, 50), read = boxReader({ first: 0, boxes });
  assert.deepEqual(read(20 / 25), { x: 500, y: 100, w: 100, h: 120 });
  assert.equal(read(45 / 25), null);
  assert.equal(read(9), null);
  assert.equal(read(-1), null);
  assert.deepEqual(frameRange({ start: 1.01, end: 2 }), { first: 26, count: 24 });
  assert.equal(between([], 1, 1, 1, p => [p.v]), null);
});

// ---- Speakers ----

test("a raw score of zero is exactly one half", () => {
  assert.equal(calibrate(0), 0.5);
  assert.ok(calibrate(4) > 0.98 && calibrate(-4) < 0.02);
  close(calibrate(1.5) + calibrate(-1.5), 1);
});

test("the crop is the one the weights were trained on", () => {
  assert.deepEqual({ ...TALKSET_CROP }, { sideFactor: 0.7, yShiftFactor: 0.2, padValue: 110, size: 112 });
  assert.deepEqual({ ...CROP_SPEC }, { scale: 0.7, drop: 0.2, pad: 110 });
});

// The encoder passes on the first pixel of each picture. The scorer turns it into a
// score. It takes many looks of one length at once.
const speakerModels = fed => ({
  7: ({ mfcc: sound, faces }) => {
    const n = faces.dims[1], audio = new Float32Array(n * 128), video = new Float32Array(n * 128);
    fed.push({ n, first: sound.data[0], sound: sound.dims });
    for (let i = 0; i < n; i++) video[i * 128] = faces.data[i * 12544];
    return { audio: out(audio, [1, n, 128]), video: out(video, [1, n, 128]) };
  },
  8: ({ audio, video }) => {
    const [looks, n] = video.dims;
    assert.deepEqual(audio.dims, video.dims);
    fed.spans.push([looks, n]);
    return { logits: out(range(2 * looks * n, i => i % 2 ? video.data[(i >> 1) * 128] : 100), [looks * n, 2]) };
  },
});

test("speaker scores line up with their pictures across pieces and gaps", async () => {
  const n = 260, crops = new Uint8Array(n * 12544), present = new Uint8Array(n).fill(1), features = Float32Array.from({ length: 400 * 52 }, (_, i) => Math.floor(i / 52));
  for (let i = 0; i < n; i++) crops[i * 12544] = i < 130 ? 104 : 96;
  present.fill(0, 240, 250);
  present.fill(0, 253, 260);
  const all = [];
  for (const [options, pieces] of [
    // Some pictures at a time with 9 more on each side, and the sound of the same moment.
    // Short pieces keep a graphics card's memory down.
    [{ reader: "card" }, [[59, 50], [68, 50 + 41], [68, 50 + 91], [68, 50 + 141], [49, 50 + 191]]],
    [{ piece: 100 }, [[109, 50], [118, 50 + 91], [49, 50 + 191]]],
    [{ piece: 200 }, [[209, 50], [49, 50 + 191]]],
  ]) {
    const fed = Object.assign([], { spans: [] }), ort = fakeOrt(speakerModels(fed)), card = options.reader && fakeOrt({ 7: ort.models[7] });
    if (card) delete ort.models[7]; // Only the card can read then.
    const model = await createSpeakerModel(ort, { front: [7], back: [8] }, {}, { ...options, ...(card && { reader: card }) });
    const scores = await model.scoreWindow(features, { crops, present }, 50);
    close(scores[0], calibrate(4));
    close(scores[129], calibrate(4));
    close(scores[130], calibrate(-4));
    assert.ok(range(20, i => scores[240 + i]).every(Number.isNaN), "no face, and too short a run");
    assert.deepEqual(fed.map(f => [f.n, f.first]), pieces);
    assert.deepEqual(fed[0].sound, [1, pieces[0][0] * 4, 13]);
    // Every picture gets all 24 looks, and each length of look goes through once.
    assert.equal(fed.spans.reduce((sum, [looks, length]) => sum + looks * length, 0), 240 * 24);
    assert.equal(new Set(fed.spans.map(([, length]) => length)).size, fed.spans.length);
    all.push(scores);
  }
  assert.deepEqual(all[0], all[1]);
  assert.deepEqual(all[0], all[2]);
  assert.deepEqual(runsOf([0, 1, 1, 0, 1]), [{ from: 1, to: 3 }, { from: 4, to: 5 }]);
});

test("looks scored together add up to the very numbers of looks scored alone", async () => {
  // Each score depends on its place in the look and on the look's own pictures.
  const score = (video, from, n, i) => Math.fround(Math.sin(video[from * 128] * 0.37 + i * 1.7 + n) * 3 + video[(from + i) * 128] / 97);
  const roll = dice(11), T = 137, crops = new Uint8Array(T * 12544);
  for (let i = 0; i < T; i++) crops[i * 12544] = 256 * roll();
  const ort = fakeOrt({ ...speakerModels(Object.assign([], { spans: [] })), 8: ({ video: { data, dims: [looks, n] } }) => ({ logits: out(range(2 * looks * n, k => k % 2 ? score(data, Math.floor((k >> 1) / n) * n, n, (k >> 1) % n) : 0.1), [looks * n, 2]) }) });
  const got = await (await createSpeakerModel(ort, { front: [7], back: [8] }, {})).score(new Float32Array(T * 52), crops, 0);
  const video = new Float32Array(T * 128), want = new Float32Array(T);
  for (let i = 0; i < T; i++) video[i * 128] = crops[i * 12544];
  for (const span of [1, 2, 3, 4, 5, 6]) for (const share of [0, 0.25, 0.5, 0.75]) {
    const size = span * 25;
    for (let next = Math.round(share * size) || size; next < T + size; next += size) {
      const from = Math.max(0, next - size), n = Math.min(T, next) - from;
      for (let i = 0; i < n; i++) want[from + i] += (score(video, from, n, i) - Math.fround(0.1)) / 24;
    }
  }
  assert.deepEqual(got, want);
});

test("long pieces are only for computers that say they have the memory", () => {
  const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/143.0.0.0 Safari/537.36";
  assert.equal(pieceLength({ deviceMemory: 8, userAgent: mac }), 200);
  assert.deepEqual([{ deviceMemory: 4, userAgent: mac }, { userAgent: mac }, { deviceMemory: 8, userAgent: "Mozilla/5.0 (Linux; Android 15) Chrome/143.0.0.0 Mobile" }, undefined].map(n => pieceLength(n)), [100, 100, 100, 100]);
  assert.equal(pieceLength({ deviceMemory: 8, userAgent: mac }, true), 100, "a tablet that passes for one");
});

test("a tablet keeps to two threads and short pieces, though its worker looks like a computer", async t => {
  // What an iPad's worker sees: a Mac with room to spare, and no word of a touch screen.
  const seen = { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15", platform: "MacIntel", hardwareConcurrency: 8, deviceMemory: 8 };
  assert.equal("maxTouchPoints" in seen, false);
  assert.deepEqual([threadsFor(true, true, seen), threadsFor(false, true, seen), threadsFor(true, false, seen), threadsFor(true, true, { ...seen, hardwareConcurrency: 1 })], [2, 4, 1, 1]);
  const real = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: seen });
  t.after(() => Object.defineProperty(globalThis, "navigator", real));
  const video = { ...VIDEO, duration: 10 };
  // The face is away for a moment, and 9 more pictures are read on each side of a cut.
  for (const [small, pieces] of [[true, [21, 109, 118, 24]], [false, [21, 209, 24]]]) {
    // `gpu: true` with `small` cannot come from the page. The worker would still refuse.
    const { run, asked, tight, fed } = job({ hasCard: untouched }), found = await firstPass(run, { video, small, gpu: small });
    await run({ type: "initAsd", pcm: new Int16Array(160000), ranges: found.multiFaceRanges });
    fed.length = 0;
    await run({ type: "score", shotId: 0, startFrame: 0, frames: 250, trackCrops: cropsOf(found, 250).slice(0, 1) });
    assert.deepEqual([asked, tight, fed.map(f => f.n)], [[false], [small], pieces], `small ${small}`);
  }
});

test("Silero lets go of every step's tensors, also when a run fails", async () => {
  let live = 0, calls = 0;
  const wrap = models => {
    const ort = fakeOrt(models);
    const Base = ort.Tensor;
    ort.Tensor = class extends Base {
      constructor(type, data, dims) { super(type, data, dims); live++; }
      dispose() { if (!this.dropped) { this.dropped = true; live--; } }
    };
    return ort;
  };
  const pcm = new Int16Array(2048).fill(9000);
  const nextState = (ort, state) => new ort.Tensor("float32", Float32Array.from(state.data, v => v + 1), [2, 1, 128]);
  const ort = wrap({ 9: ({ state }) => ({ output: { data: [0.9] }, stateN: nextState(ort, state) }) });
  await runSileroVad(ort, [9], pcm, {});
  assert.equal(live, 0);
  assert.equal(ort.log.open, 0);
  const broken = wrap({ 9: ({ state }) => {
    if (++calls === 2) throw Error("no");
    return { output: { data: [0.1] }, stateN: nextState(broken, state) };
  } });
  await assert.rejects(runSileroVad(broken, [9], pcm, {}));
  assert.equal(live, 0);
  assert.equal(broken.log.open, 0);
});

test("shot features let go of every window's tensors", async () => {
  let live = 0;
  const models = shotModels();
  const counted = {};
  for (const [id, run] of Object.entries(models)) counted[id] = feed => {
    const out = run(feed);
    for (const tensor of Object.values(out)) {
      live++;
      tensor.dispose = () => { if (!tensor.dropped) { tensor.dropped = true; live--; } };
    }
    return out;
  };
  const ort = fakeOrt(counted);
  const Base = ort.Tensor;
  ort.Tensor = class extends Base {
    constructor(type, data, dims) { super(type, data, dims); live++; }
    dispose() { if (!this.dropped) { this.dropped = true; live--; } }
  };
  const finder = await createShotDetector(ort, [1], [2], {});
  await finder.push(atlas([[255, 0, 0], [0, 0, 255]]), [0, 0.04]);
  await finder.finish(1);
  assert.equal(live, 0);
  await finder.release();
  assert.equal(ort.log.open, 0);
});

test("voice is read in overlapping steps and given every 40 ms", async () => {
  const inputs = [];
  const ort = fakeOrt({ 9: ({ input, state, sr }) => {
    inputs.push(input.data);
    assert.equal(sr.data[0], 16000n);
    return { output: out([Math.max(...input.data.subarray(64)) > 0.1 ? 0.9 : 0.1], [1, 1]), stateN: { ...state, data: state.data.map(v => v + 1) } };
  } });
  const pcm = new Int16Array(32000);
  pcm.fill(16384, 16000);
  const { hop, vad } = await runSileroVad(ort, [9], pcm, {});
  assert.deepEqual([hop, vad.length, inputs.length], [0.04, 50, 63]);
  assert.ok(vad.slice(0, 24).every(v => v < 0.5) && vad.slice(26).every(v => v > 0.5));
  assert.deepEqual([...inputs[1].subarray(0, 64)], [...new Float32Array(64)]);
  assert.equal(inputs[40][0], 0.5);
  assert.equal(ort.log.open, 0);
  const floats = await runSileroVad(ort, [9], Float32Array.from(pcm, v => v / 32768), {});
  assert.deepEqual(floats.vad, vad);
  // Others get a turn between two parts, and the answer stays the same.
  let turns = 0;
  const long = new Int16Array(100000).fill(9000), whole = await runSileroVad(ort, [9], long, {});
  assert.deepEqual(await runSileroVad(ort, [9], long, {}, undefined, work => { turns++; return work(); }), whole);
  assert.equal(turns, 6, "open, four parts, close");
  // The caller can report how the model started.
  let opened = 0;
  assert.deepEqual(await runSileroVad(ort, [9], long, {}, undefined, undefined, create => { opened++; return create(); }), whole);
  assert.equal(opened, 1);
});

test("only the parts of a shot with a voice are scored", () => {
  const vad = (...spans) => { const all = Array(500).fill(0.1); for (const [from, to] of spans) all.fill(0.9, from * 25, to * 25); return all; };
  assert.deepEqual(speechSpans(vad(), 0, 20), []);
  assert.deepEqual(speechSpans(vad([3, 5], [6.6, 9], [18.6, 19]), 0, 20), [{ start: 2.5, end: 9.5 }, { start: 18.1, end: 20 }]);
  // A shot that has no long silence is scored whole, so that its looks stay put.
  assert.deepEqual(speechSpans(vad([1.5, 9]), 0, 10), [{ start: 0, end: 10 }]);
  assert.deepEqual(speechSpans(vad([0, 20]), 4, 8.4), [{ start: 4, end: 8.4 }]);
  assert.deepEqual(speechSpans(vad([0, 3]), 4, 8), [], "the voice belongs to another shot");
  assert.deepEqual(speechSpans([], 0, 5), []);
});

// ---- Slides ----

// 640x360 pictures drawn from a function of position.
function picture(at) {
  const rgba = new Uint8ClampedArray(640 * 360 * 4);
  for (let y = 0, p = 0; y < 360; y++) for (let x = 0; x < 640; x++, p += 4) { const v = at(x, y); rgba[p] = rgba[p + 1] = rgba[p + 2] = v; rgba[p + 3] = 255; }
  return rgba;
}
const noise = (x, y, i) => ((x * 73856093 ^ y * 19349663 ^ i * 83492791) >>> 3) % 97;
// White page, lines of text on its left half, and a moving camera picture in a corner.
const slide = (i, webcam) => picture((x, y) => webcam && x >= 520 && x < 620 && y >= 260 && y < 340 ? 20 + noise(x >> 2, y >> 2, i)
  : x > 40 && x < 330 && y > 40 && y < 300 && y % 20 < 10 && (x >> 2) % 2 ? 20 : 250);
// A busy room that never sits perfectly still.
const room = i => picture((x, y) => 60 + noise(x >> 3, y >> 3, 0) + noise(x >> 4, y >> 4, i) / 8);
const person = (id, box, n = 10) => ({ id, shot: 0, kind: "person", frames: range(n, i => ({ t: i / 5, faceBox: box, personBox: null })) });
const small = { x: 1650, y: 830, w: 90, h: 110 };
const judge = (make, tracks = []) => {
  const finder = createScreenFinder();
  for (let i = 0; i < 12; i++) finder.push(make(i), 640, 360, i / 5);
  return finder.content({ id: 0, start: 0, end: 3 }, tracks, { width: W, height: H });
};

test("a slide is a screen, and a moving interview is not", () => {
  assert.deepEqual(judge(i => slide(i, false)), { screen: {} });
  assert.equal(judge(room, [person("a", faceAt(900).box)]), undefined);
  // A tripod shot of a busy room is still too, but has no plain areas.
  assert.equal(judge(() => room(0), [person("a", faceAt(900).box)]), undefined);
  // Someone large in front of a page is a talk.
  assert.equal(judge(i => slide(i, false), [person("a", { x: 1300, y: 300, w: 200, h: 240 })]), undefined);
  // Too little to go on.
  assert.equal(screenContent({ grids: [], tracks: [], width: W, height: H }), undefined);
});

test("a small moving face in a corner is a webcam with its own frame", () => {
  const { screen, webcam } = judge(i => slide(i, true), [person("cam", small)]);
  assert.ok(screen);
  assert.equal(webcam.trackId, "cam");
  // The camera picture covers 1560..1860 by 780..1020 in the source.
  close(webcam.rect.x, 1560, 12);
  close(webcam.rect.y, 780, 12);
  close(webcam.rect.x + webcam.rect.w, 1860, 12);
  close(webcam.rect.y + webcam.rect.h, 1020, 12);
  // A photograph on the page, a face in the middle, and two faces are not webcams.
  assert.deepEqual(judge(i => slide(i, false), [person("photo", small)]), { screen: {} });
  assert.deepEqual(judge(i => slide(i, true), [person("mid", { ...small, x: 900 })]), { screen: {} });
  assert.deepEqual(judge(i => slide(i, true), [person("a", small), person("b", { ...small, x: 100 })]), { screen: {} });
});

test("the picture is measured in 16 by 9 cells", () => {
  const luma = lumaOf(picture(() => 100), 640, 360), { flags, jump } = gridOf(luma, luma);
  assert.deepEqual([luma.length, luma[0], flags.length, flags[0], jump], [57600, 100, 144, 3, 0]);
  close(gridOf(lumaOf(picture(() => 200), 640, 360), luma).jump, 100);
  assert.throws(() => lumaOf(new Uint8Array(4), 1, 1), /size/);
});

// ---- The whole job ----

test("the search for bodies starts when a known face goes missing, and gives up", () => {
  const watch = createFaceWatch(), face = [faceAt(900)];
  assert.equal(watch(0, face, true), false);
  assert.equal(watch(0.2, [], false), false, "seen only once");
  watch(0.4, face, false);
  watch(0.6, face, false);
  assert.equal(watch(0.8, [], false), true);
  assert.equal(watch(4.4, [], false), true);
  assert.equal(watch(5, [], false), false);
  watch(5.2, face, false);
  watch(5.4, face, false);
  assert.equal(watch(5.6, [], true), false, "a cut starts over");
  // A walking face that moves past its old box stays known instead of triggering body search.
  const walk = createFaceWatch();
  assert.equal(walk(0, [faceAt(400)], true), false);
  assert.equal(walk(0.2, [faceAt(540)], false), false);
  assert.equal(walk(0.4, [faceAt(680)], false), false);
  assert.equal(walk(0.6, [], false), true, "a walking face that hides still triggers body search");
});

test("the colours of a box add up to one", () => {
  const look = lookOf(picture(() => 255), 640, 360, { x: -10, y: 5, w: 100, h: 50 });
  close(look.reduce((a, b) => a + b), 1);
  close(look[15], 1 / 3);
});

test("somebody without a visible face matters unless they are small beside the faces", () => {
  assert.equal(someoneFaceless([bodyAt(900)], []), true);
  assert.equal(someoneFaceless([{ ...bodyAt(900), score: 0.4 }], []), false, "not sure enough");
  assert.equal(someoneFaceless([bodyAt(500)], [faceAt(500)]), false);
  assert.equal(someoneFaceless([bodyAt(500), bodyAt(1400)], [faceAt(500)]), true);
  assert.equal(someoneFaceless([bodyAt(500), { box: { x: 1400, y: 500, w: 100, h: 200 }, score: 0.9 }], [faceAt(500)]), false);
});

test("a processor searches for bodies when it matters, a graphics card every second picture", () => {
  // `null` asks whether the last search found somebody without a face.
  const plan = (sparse, looks, unseen = false) => {
    const watch = createLookPlan({ sparse }), went = [];
    looks.forEach(({ faces = [faceAt(900)], jump = 0, alike = 1 }, i) => {
      const go = watch.next(i / 5, faces, jump, alike);
      if (go ?? unseen) { watch.went(i / 5); went.push(i); }
    });
    return went;
  };
  const calm = range(40, () => ({}));
  assert.deepEqual(plan(true, calm), [0, 2, 17, 32], "two at the start, then every 3 s");
  assert.deepEqual(plan(true, calm, true), range(20, i => 2 * i));
  assert.deepEqual(plan(false, calm), range(20, i => 2 * i));
  assert.deepEqual(plan(true, range(10, () => ({ faces: [] }))), [0, 2, 4, 6, 8]);
  // A cut changes the picture's pattern. A flash or a moving camera does not.
  const at = (i, change) => range(16, k => k === i ? change : {});
  assert.deepEqual(plan(true, at(7, { jump: 40, alike: 0.2 })), [0, 2, 7, 8]);
  assert.deepEqual(plan(true, at(7, { jump: 40, alike: 0.99 })), [0, 2]);
  assert.deepEqual(plan(false, at(7, { jump: 40, alike: 0.99 })), [0, 2, 4, 6, 7, 8, 10, 12, 14]);
  // While a known face is hidden, every picture is searched, for 4 seconds at most.
  assert.deepEqual(plan(true, range(12, i => i > 5 && i < 9 ? { faces: [] } : {})), [0, 2, 6, 7, 8]);
});

test("the pattern of a picture ignores its brightness and tells two scenes apart", () => {
  const scene = (seed, more = 0) => patternOf(picture((x, y) => more + noise(Math.floor(x / 40), Math.floor(y / 40), seed)), 640, 360);
  assert.equal(scene(1).length, 144);
  close(patternOf(picture(() => 100), 640, 360)[143], 99.5, 0.6);
  assert.ok(likeness(scene(1), scene(1, 60)) > 0.99);
  assert.ok(likeness(scene(1), scene(2)) < 0.5);
});

const FILES = { "leanscene-features.onnx": [1], "leanscene-head.onnx": [2], "yunet.onnx": [3], "dfine-nano.onnx": [4], "silero.onnx": [9], "lr-asd": { front: [7], back: [8] } };
const VIDEO = { width: W, height: H, duration: 2, fps: 25, hasAudio: true, hasSound: true, out: { w: 1080, h: 1920 } };
// The gray of a picture says who is in it: two faces and a body behind each, unless
// `hidden` turns the left one away.
const GRAY = 90, HIDDEN = 91;
function bodiesIn(gray) {
  const logits = new Float32Array(160).fill(-9);
  logits[0] = gray === HIDDEN ? 5 : 6;
  logits[80] = 4;
  return { logits: out(logits, [1, 2, 80]), pred_boxes: out([0.26, 0.6, 0.24, 0.7, 0.76, 0.6, 0.24, 0.7], [1, 2, 4]) };
}
function job({ faces = 2, broken, slow = false, card, ...more } = {}) {
  const fed = Object.assign([], { spans: [] }), posts = [], looks = [], asked = [], tight = [];
  const models = {
    ...shotModels(), ...speakerModels(fed),
    3: ({ input }) => faceOutput(640, 384, [{ s: 16, r: 6, c: 10, w: 50, h: 60 }, { s: 16, r: 6, c: 30, w: 50, h: 60 }].slice(input.data[0] === HIDDEN ? 1 : 0, faces)),
    4: async ({ pixel_values: { data } }) => {
      const gray = Math.round(data[0] * 255);
      if (slow) await new Promise(resolve => setTimeout(resolve, looks.length % 3 * 4));
      looks.push(gray);
      return bodiesIn(gray);
    },
    9: ({ state }) => ({ output: out([0.9], [1, 1]), stateN: state }),
  };
  const plain = fakeOrt(models), ort = card ? cardOrt(models, card) : plain;
  const run = createAnalysis({
    runtime: async (onCard, small) => { asked.push(onCard); tight.push(small); return onCard ? ort : plain; }, post: message => posts.push(message),
    fetchAsset: async (path, signal, progress, note) => {
      if (path === broken) throw Object.assign(Error("Corrupt model download"), { code: "hash_mismatch" });
      note({ stage: "cache_miss" });
      progress(1);
      return FILES[path];
    },
    ...more,
  });
  return { run, ort, plain, posts, looks, asked, tight, fed };
}
// The pictures of the first pass. The left person turns away for a while.
const grayAt = i => i >= 5 && i < 7 ? HIDDEN : GRAY;
async function pictures(run, { duration } = VIDEO) {
  for (let s = 0; s < duration; s++) await run({ type: "sceneBatch", rgba: atlas(Array(25).fill([9, 9, 9])), times: range(25, i => s + i / 25) });
  for (let i = 0; i < 5 * duration; i++) assert.ok((await run({ type: "detectFrame", rgba: new Uint8ClampedArray(640 * 360 * 4).fill(grayAt(i)), width: 640, height: 360, t: i / 5 })).faces >= 0);
  return run({ type: "finishPass1" });
}
async function firstPass(run, { video = VIDEO, ...more } = {}) {
  await run({ type: "init", video, ...more });
  return pictures(run, video);
}
// The faces of one shot, as the page cuts them out. The first one speaks.
const cropsOf = ({ multiFaceRanges: [{ tracks }], trackBoxesByShot: { 0: boxes } }, n = 50) => tracks.map(({ trackId }, k) => {
  const read = boxReader(boxes[trackId]);
  return { trackId, crops: new Uint8Array(n * 12544).fill(k ? 96 : 104), present: Uint8Array.from({ length: n }, (_, i) => read(i / 25) ? 1 : 0) };
});
// What the page does with the scores of a worker.
async function scoreAll(run, { analysis, ...found }) {
  for (const crops of cropsOf(found)) for (const { trackId, scores } of await run({ type: "score", shotId: 0, startFrame: 0, frames: 50, trackCrops: [crops] })) {
    putScores(analysis.tracks.find(t => t.id === trackId).frames, 0, scores);
  }
  return analysis;
}

test("one worker finds two people, scores them and lets go of the picture models", async () => {
  const { run, plain, posts, looks, asked } = job(), found = await firstPass(run), { analysis, multiFaceRanges } = found;
  const loaded = posts.filter(p => p.message).map(p => p.message);
  assert.deepEqual(loaded.map(m => m.fraction), loaded.map(m => m.fraction).sort((a, b) => a - b));
  assert.equal(loaded.at(-1).fraction, 1);
  assert.equal(loaded.at(-1).transfer.received, loaded.at(-1).transfer.total);
  // Two at the start of the shot, two while the left face is hidden, and one more
  // because the last of those found somebody without a face.
  assert.deepEqual(looks, [GRAY, GRAY, HIDDEN, HIDDEN, GRAY]);
  assert.equal(plain.log.open, 0, "the picture models are gone before the speaker models load");
  assert.deepEqual(Object.keys(analysis).sort(), ["audio", "duration", "fps", "hasAudio", "hasSound", "height", "out", "shots", "speakerChecked", "tracks", "width"]);
  assert.equal(analysis.speakerChecked, false);
  assert.deepEqual(multiFaceRanges.map(r => [r.shotId, r.start, r.end, r.tracks.length]), [[0, 0, 2, 2]]);

  const heard = await run({ type: "initAsd", pcm: new Int16Array(32000), ranges: multiFaceRanges });
  assert.deepEqual([heard.audio.hop, heard.audio.vad.length], [0.04, 50]);
  assert.deepEqual(heard.spoken, multiFaceRanges, "a shot full of voice is scored whole");
  assert.equal(plain.log.created.filter(id => id === 7).length, 0, "no speaker model before there is a face to score");
  const done = Object.assign(await scoreAll(run, found), { audio: heard.audio, speakerChecked: true });
  assert.equal(plain.log.created.filter(id => id === 7).length, 1);
  close(done.tracks[0].frames[10].asdScore, calibrate(4));
  close(done.tracks[1].frames[10].asdScore, calibrate(-4));
  // The planner reads it as it is, and follows the one who speaks.
  assert.deepEqual(planVideo(structuredClone(done)).segments.map(s => [s.layout, s.targets, s.why]), [["single", [done.tracks[0].id], "speaker"]]);

  assert.deepEqual(asked, [false], "the build for graphics cards is not even loaded");
  const loads = posts.filter(p => p.load).map(p => p.load);
  for (const load of loads) assert.ok(!/onnx/.test(JSON.stringify(load)), "no file names in reports");
  assert.deepEqual([...new Set(loads.filter(l => l.stage === "session_created").map(l => l.model + " " + l.backend))], ["leanscene wasm", "yunet wasm", "dfine wasm", "silero wasm", "lr-asd wasm"]);
  for (const model of ["leanscene", "yunet", "dfine", "silero", "lr-asd"]) assert.equal(loads.filter(l => l.model === model && l.stage === "ready").length, 1, model + " is reported as ready");
  assert.ok(posts.some(p => p.beat), "says it is alive between two faces");
});

// Two workers, joined the way the page joins them.
async function pair(mainOptions, helperOptions, { gpu = false, video = VIDEO } = {}) {
  const { port1, port2 } = new MessageChannel(), main = job(mainOptions), helper = job(helperOptions);
  const close = () => { port1.close(); port2.close(); };
  try {
    const backends = await Promise.all([main.run({ type: "init", video, gpu, port: port1 }), helper.run({ type: "init", video, gpu, port: port2, role: "helper" })]);
    return { main, helper, backends: backends.map(b => b.backend), close };
  } catch (error) { close(); throw error; }
}

test("two workers find just what one finds, whoever is slower", async () => {
  const video = { ...VIDEO, duration: 6 }, alone = job(), one = await firstPass(alone.run, { video });
  const { main, helper, backends, close } = await pair({}, { slow: true }, { video });
  try {
    const pcm = new Int16Array(96000), [two, heard] = await Promise.all([pictures(main.run, video), helper.run({ type: "listen", pcm })]);
    assert.deepEqual(two, one);
    assert.deepEqual([backends, helper.looks, main.looks], [["wasm", "wasm"], alone.looks, []]);
    assert.deepEqual([...new Set(main.plain.log.created)], [1, 2, 3], "the main worker never loads the slow model");
    assert.deepEqual([...new Set(helper.plain.log.created)].sort(), [4, 9]);

    const [ready] = await Promise.all([main.run({ type: "initAsd", pcm, ...heard, ranges: two.multiFaceRanges }), helper.run({ type: "speakers" })]);
    assert.deepEqual(ready.audio, heard.audio);
    assert.ok(!main.plain.log.created.includes(9), "the voices are not heard twice");
    await alone.run({ type: "initAsd", pcm, ranges: one.multiFaceRanges });
    for (const trackCrops of cropsOf(two).map(crops => [crops])) {
      const ask = run => run({ type: "score", shotId: 0, startFrame: 0, frames: 50, trackCrops }), [a, b, c] = await Promise.all([main, helper, alone].map(({ run }) => ask(run)));
      assert.deepEqual(a, c);
      assert.deepEqual(b, c);
    }
    assert.equal(helper.plain.log.open, 2, "only the speaker model is left");
  } finally { close(); }
});

test("a search that fails in the helper fails the first pass, with the model's name", async () => {
  const { main, helper, close } = await pair({}, {});
  try {
    helper.plain.models[4] = () => { throw Error("out of memory"); };
    await assert.rejects(pictures(main.run), { stage: "model_infer", model: "dfine" });
  } finally { close(); }
});

test("a broken speaker model fails only its own step, and a broken face model the job", async () => {
  const { run } = job({ broken: "lr-asd" }), { analysis } = await firstPass(run);
  assert.equal(analysis.tracks.length, 2);
  await assert.rejects(run({ type: "initAsd", pcm: new Int16Array(32000) }), { stage: "model_fetch", model: "lr-asd", code: "hash_mismatch" });
  await assert.rejects(job({ broken: "yunet.onnx" }).run({ type: "init", video: VIDEO }), { stage: "model_fetch", model: "yunet" });
});

test("one face needs no speaker check", async () => {
  const { run } = job({ faces: 1 }), { analysis, multiFaceRanges } = await firstPass(run);
  assert.deepEqual([multiFaceRanges.length, analysis.speakerChecked, analysis.tracks.length], [0, true, 2]);
});

test("failures are worded for a person", () => {
  const { message, stage, code } = describe(Object.assign(Error("x"), { stage: "model_fetch" }));
  assert.deepEqual([message, stage, code], ["Could not download the video models. Check your connection and try again.", "model_fetch", "fetch_failed"]);
  assert.match(describe(Error("out of memory")).message, /memory/);
});

test("watchLoads never mutates DOMException or throws when reporting a skipped speaker check", () => {
  const loads = watchLoads();
  const domErr = new DOMException("The source image could not be decoded", "InvalidStateError");
  assert.doesNotThrow(() => loads.skipped(domErr));
  assert.equal(domErr.code, DOMException.INVALID_STATE_ERR);
  const plainErr = new Error("foreign library canary message");
  assert.doesNotThrow(() => loads.skipped(plainErr));
  assert.equal(plainErr.code, undefined);
  loads.close();
});

// ---- The graphics card ----

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const apple = { info: { vendor: "apple", architecture: "metal-3" } };
const machine = (more = {}) => ({ userAgent: MAC, platform: "MacIntel", deviceMemory: 8, gpu: { requestAdapter: async () => apple }, ...more });
const untouched = () => assert.fail("asked for the card");

test("only a computer with a real graphics card and a browser that can wait for it is tried", async () => {
  const ask = (more, options) => findCard(machine(more), { pause: () => true, wait: 20, ...options });
  let asked = 0; // A real card is there every time, so only the rule can say no.
  const gpu = { requestAdapter: async () => { asked++; return apple; } };
  assert.equal(await ask(), true);
  assert.equal(await ask({ userAgent: MAC.replace("Macintosh; Intel Mac OS X 10_15_7", "Windows NT 10.0; Win64; x64"), platform: "Win32" }), true);
  for (const [why, more] of [
    ["an iPad that says it is a Mac", { userAgent: MAC.replace("Chrome/143.0.0.0", "Version/26.0") }],
    ["Chrome on an iPad", { userAgent: "Mozilla/5.0 (iPad; CPU OS 26_0 like Mac OS X) AppleWebKit/605.1.15 CriOS/143.0.0.0 Mobile/15E148" }],
    ["a phone", { userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/143.0.0.0 Mobile Safari/537.36" }],
    ["a tablet asking for the computer's page", { userAgent: MAC.replace("Macintosh; Intel Mac OS X 10_15_7", "X11; Linux x86_64"), platform: "Linux armv81" }],
    ["Firefox", { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:145.0) Gecko/20100101 Firefox/145.0" }],
    ["little memory", { deviceMemory: 4 }],
  ]) assert.equal(await ask({ ...more, gpu }), false, why);
  assert.equal(await ask({ gpu }, { pause: () => false }), false, "cannot wait for the card");
  assert.equal(asked, 0, "the card is not even looked for");
  assert.equal(await ask({ gpu: undefined }), false);
  assert.equal(await ask({ gpu: { requestAdapter: async () => null } }), false);
  assert.equal(await ask({ gpu: { requestAdapter: async () => { throw Error("no"); } } }), false);
  assert.equal(await ask({ gpu: { requestAdapter: () => new Promise(() => {}) } }), false, "no answer in time");
  assert.equal(await ask({ gpu: { requestAdapter: async () => ({ info: { vendor: "google", architecture: "swiftshader" } }) } }), false);
  assert.equal(await findCard(undefined), false);
});

test("a graphics card imitated by the processor is told apart", () => {
  for (const info of [{ architecture: "swiftshader" }, { description: "Microsoft Basic Render Driver" }, { vendor: "microsoft", architecture: "", device: "", description: "" }, { vendor: "Microsoft" }, { description: "llvmpipe (LLVM 17)" }, { device: "WARP" }, { isFallbackAdapter: true }]) assert.equal(softwareGpu({ info }), true, JSON.stringify(info));
  assert.equal(softwareGpu({ isFallbackAdapter: true }), true);
  for (const info of [apple.info, { vendor: "nvidia", architecture: "lovelace" }, { vendor: "intel", architecture: "gen-12lp" }, { vendor: "qualcomm", description: "Microsoft Surface" }, {}]) assert.equal(softwareGpu({ info }), false, JSON.stringify(info));
});

// What a healthy card says to the self-check.
const healthy = {
  4: () => ({ logits: out(expectedOf("dfine").slice(0, 80), [1, 1, 80]), pred_boxes: out(expectedOf("dfine").slice(80), [1, 1, 4]) }),
  7: () => {
    const [audio, video] = [0, 48].map(from => { const all = new Float32Array(1536); for (let i = 0; i < 48; i++) all[(i + 1) * 397 % 1536] = expectedOf("front")[from + i]; return out(all, [1, 12, 128]); });
    return { audio, video };
  },
};
// A runtime with a card. act({ id, run, lose }) may change what a run on the card does:
// `run` is 0 for the self-check. Undefined leaves it as it is. Like the real one, it
// ends the device with the last session on it, and starts another for the next.
function cardOrt(models, act = () => {}) {
  const ort = fakeOrt(models), { create } = ort.InferenceSession, log = Object.assign(ort.log, { onCard: [], runs: [], most: 0, live: 0 });
  let busy = 0, open = 0, device, lose;
  const start = () => {
    const one = device = { ...apple, lost: new Promise(resolve => { lose = resolve; }), errors: [], pushErrorScope() {}, popErrorScope: async () => one.errors.pop() ?? null };
    return one;
  };
  const lent = answer => { for (const tensor of Object.values(answer)) { log.live++; tensor.dispose = () => { log.live--; }; } return answer; };
  ort.env = { webgpu: {} };
  ort.InferenceSession.create = async (bytes, options) => {
    const session = await create(bytes, options), [id] = bytes;
    if (options.executionProviders[0] !== "webgpu") return session;
    log.onCard.push(id);
    if (!open++) ort.env.webgpu.device = start();
    let count = 0;
    return {
      async release() {
        await session.release();
        if (!--open) lose({ reason: "destroyed" });
        await new Promise(resolve => setTimeout(resolve, 1));
      },
      async run(feed) {
        const run = count++;
        log.runs.push([id, run]);
        log.most = Math.max(log.most, ++busy);
        try {
          await new Promise(resolve => setTimeout(resolve, 1));
          return lent(await act({ id, run, lose, device }) ?? await (run ? models[id](feed) : healthy[id]()));
        } finally { busy--; }
      },
    };
  };
  return ort;
}
const CPU = { executionProviders: ["wasm"] };
const double = { 4: ({ x }) => ({ y: out([2 * x.data[0]], [1]) }), 7: ({ x }) => ({ y: out([3 * x.data[0]], [1]) }) };
async function onCard(act, limits) {
  const ort = cardOrt(double, act), left = [], card = createCard(ort, (model, error) => left.push([model, error.code]), limits);
  const feed = v => ({ x: new ort.Tensor("float32", Float32Array.of(v), [1]) });
  const open = async (name, id) => { const s = await card.runtimeFor(name).InferenceSession.create([id], CPU); return { ...s, ask: async v => (await s.run(feed(v))).y.data[0] }; };
  return { ort, card, left, things: await open("dfine", 4), front: await open("front", 7), open };
}

test("a healthy card runs both heavy models, one at a time", async () => {
  const { ort, card, left, things, front } = await onCard();
  assert.deepEqual(await Promise.all([things.ask(1), front.ask(1), things.ask(5), front.ask(5)]), [2, 3, 10, 15]);
  assert.deepEqual([card.on, left, ort.log.most, ort.log.onCard, ort.log.created], [true, [], 1, [4, 7], [4, 7]]);
  await Promise.all([things.release(), front.release()]);
  assert.equal(ort.log.open, 0);
});

test("wrong numbers, no numbers, an error and a software card all move the job to the processor", async () => {
  const bent = by => ({ id, run }) => { if (id !== 4 || run) return; const all = healthy[4](); all.logits.data[37] += by; return all; };
  assert.equal((await onCard(bent(0.001))).card.on, true, "a card rounds a little");
  for (const [why, act, code] of [
    ["slightly wrong", bent(0.01), "webgpu_validation"],
    ["not a number", bent(NaN), "webgpu_validation"],
    ["throws", ({ id, run }) => { if (id === 4 && !run) throw Error("bad shader"); }, "webgpu_validation"],
    ["zeros and an error scope", ({ device, run }) => { if (!run) device.errors = [null, new Error("late"), null]; }, "webgpu_oom"],
    ["software", ({ device }) => { device.info = { architecture: "swiftshader" }; }, null],
  ]) {
    const { ort, card, left, things, front } = await onCard(act);
    if (code) assert.deepEqual([card.on, left], [false, [["dfine", code]]], why);
    assert.deepEqual([await things.ask(4), await front.ask(4)], [8, 12], why);
    if (code) assert.deepEqual(ort.log.onCard, [4], why + ": the second model does not try");
  }
});

test("a run that fails later is repeated with the same input, and every model leaves the card", async () => {
  const { ort, card, left, things, front } = await onCard(({ id, run }) => { if (id === 7 && run === 2) throw Error("mapAsync failed"); });
  assert.deepEqual(await Promise.all([front.ask(1), front.ask(2), things.ask(2), front.ask(3)]), [3, 6, 4, 9]);
  assert.deepEqual([card.on, left, ort.log.most], [false, [["front", "webgpu_validation"]], 1]);
  assert.equal(ort.log.open, 2, "the card's own sessions are closed");
  assert.equal(ort.log.runs.filter(([, run]) => run).length, 2, "nothing runs on the card any more");
  await Promise.all([things.release(), front.release()]);
  assert.equal(ort.log.open, 0);
});

test("a lost card is waited for, and one that never answers ends the runtime", async () => {
  // Lost during a run: the run fails by itself a little later.
  const gone = await onCard(({ run, lose }) => { if (run === 1) { lose({ reason: "unknown" }); return new Promise((_, reject) => setTimeout(reject, 20, Error("aborted"))); } });
  assert.equal(await gone.things.ask(7), 14);
  assert.deepEqual([gone.left, await gone.front.ask(1)], [[["dfine", "webgpu_device_lost"]], 3]);
  // Stuck for good: this runtime must not be touched again, not even to clean up.
  const stuck = await onCard(({ run, lose }) => { if (run === 1) { lose({ reason: "unknown" }); return new Promise(() => {}); } }, { settle: 30 });
  await assert.rejects(stuck.things.ask(7), { code: "webgpu_device_lost", fatal: true });
  const before = stuck.ort.log.created.length;
  await assert.rejects(stuck.front.ask(1), { fatal: true });
  assert.equal(stuck.ort.log.created.length, before);
  const silent = await onCard(({ run }) => run === 1 ? new Promise(() => {}) : undefined, { run: 30 });
  await assert.rejects(silent.things.ask(7), { code: "webgpu_device_lost", fatal: true });
});

test("a whole job on the card finds the same, and only the two heavy models go there", async () => {
  const plain = job(), want = await firstPass(plain.run), card = job({ card: () => {}, hasCard: async () => true });
  const found = await firstPass(card.run, { gpu: true });
  assert.deepEqual([card.asked, card.ort.log.onCard], [[true], [4]]);
  assert.equal(card.looks.length, 6, "every second picture, and each one while a face is hidden");
  assert.deepEqual([found.analysis.shots, found.analysis.tracks.length, found.multiFaceRanges], [want.analysis.shots, 2, want.multiFaceRanges]);
  const heard = await card.run({ type: "initAsd", pcm: new Int16Array(32000), ranges: found.multiFaceRanges });
  await plain.run({ type: "initAsd", pcm: new Int16Array(32000) });
  const scores = ({ tracks }) => tracks.map(t => t.frames.map(f => f.asdScore));
  assert.deepEqual(scores(await scoreAll(card.run, found)), scores(await scoreAll(plain.run, want)));
  assert.equal(heard.spoken.length, 1);
  assert.deepEqual([card.ort.log.onCard, card.ort.log.live, card.ort.log.most], [[4, 7], 0, 1], "nothing is left in the card's memory");
  const created = card.posts.filter(p => p.load?.stage === "session_created").map(p => p.load.model + " " + p.load.backend);
  assert.deepEqual(created, ["leanscene wasm", "yunet wasm", "dfine webgpu", "silero wasm", "lr-asd webgpu"]);
});

test("a card lost in the middle of either pass changes nothing but the time", async () => {
  const finish = async ({ run }) => { const found = await firstPass(run, { gpu: true }); await run({ type: "initAsd", pcm: new Int16Array(32000), ranges: found.multiFaceRanges }); return scoreAll(run, found); };
  const want = await finish(job({ card: () => {}, hasCard: async () => true }));
  for (const [id, run, model] of [[4, 0, "dfine"], [4, 3, "dfine"], [7, 0, "lr-asd"], [7, 2, "lr-asd"]]) {
    const lost = job({ hasCard: async () => true, card: at => { if (at.id === id && at.run === run) { at.lose({ reason: "unknown" }); throw Error("lost"); } } });
    // A card that fails its first check never sets the pace.
    if (id === 4 && !run) assert.equal((await finish(lost)).tracks.length, 2);
    else assert.deepEqual(await finish(lost), want);
    const told = lost.posts.filter(p => p.load?.warning === "gpu").map(p => p.load);
    assert.deepEqual(told, [{ model, warning: "gpu", name: "Error", code: "webgpu_device_lost", backend: "wasm" }], `${model} run ${run}`);
    assert.equal(lost.ort.log.live, 0);
  }
});

test("without a clear yes from the page the card is never looked for", async () => {
  for (const gpu of [undefined, false, null, 0, "yes"]) {
    const { run, asked, posts } = job({ hasCard: untouched });
    assert.deepEqual(await run({ type: "init", video: VIDEO, gpu }), { backend: "wasm" });
    assert.deepEqual([asked, posts.some(p => p.load?.warning)], [[false], false]);
  }
});

test("two workers on a computer with a card share one build, and only the helper uses the card", async () => {
  const real = { card: () => {}, hasCard: async () => true };
  const { main, helper, backends, close } = await pair(real, real, { gpu: true });
  try {
    const found = await pictures(main.run);
    assert.deepEqual([backends, main.asked, helper.asked, helper.looks.length, found.analysis.tracks.length], [["wasm", "webgpu"], [true], [true], 6, 2]);
    assert.deepEqual([main.ort.log.onCard, main.plain.log.created, helper.ort.log.onCard], [[], [], [4]]);
    assert.ok(main.posts.every(p => !p.load || p.load.backend !== "webgpu"));
  } finally { close(); }
  // Where that build does not start, the main worker takes the plain one and has nothing to report.
  const shut = job(real), { port1, port2 } = new MessageChannel();
  try {
    shut.ort.InferenceSession.create = async () => { throw Error("abort"); };
    assert.deepEqual(await shut.run({ type: "init", video: VIDEO, gpu: true, port: port1 }), { backend: "wasm" });
    assert.deepEqual([shut.asked, shut.posts.filter(p => p.load?.warning)], [[true, false], []]);
  } finally { port1.close(); port2.close(); }
});

test("a build or a card that does not start leaves the job on the plain build", async () => {
  // The build does not load.
  const asked = [], posts = [], base = job();
  const run = createAnalysis({
    runtime: async card => { asked.push(card); if (card) throw Object.assign(Error("blocked"), { name: "TypeError" }); return base.plain; },
    fetchAsset: async path => FILES[path], post: message => posts.push(message), hasCard: async () => true,
  });
  assert.deepEqual(await run({ type: "init", video: VIDEO, gpu: true }), { backend: "wasm" });
  assert.deepEqual([asked, posts.filter(p => p.load?.warning).map(p => p.load)], [[true, false], [{ model: "dfine", warning: "gpu", name: "TypeError", code: "webgpu_unavailable", backend: "wasm" }]]);
  // It loads, but cannot open a model.
  const shut = job({ hasCard: async () => true, card: () => {} });
  shut.ort.InferenceSession.create = async () => { throw Error("abort"); };
  assert.deepEqual(await shut.run({ type: "init", video: VIDEO, gpu: true }), { backend: "wasm" });
  assert.deepEqual([shut.asked, (await pictures(shut.run)).analysis.tracks.length], [[true, false], 2]);
});

// ---- The files ----

test("the build for graphics cards ships beside the others, and each file fits Cloudflare", () => {
  assert.deepEqual(JSPI_FILES, ["ort.webgpu.min.mjs", "ort-wasm-simd-threaded.jspi.mjs", "ort-wasm-simd-threaded.jspi.wasm"]);
  assert.deepEqual(ORT_FILES.slice(0, 3), ["ort.wasm.min.mjs", "ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"]);
  for (const name of JSPI_FILES) assert.ok(RUNTIME_FILES.includes(name), name);
  for (const name of ORT_FILES) assert.ok(statSync(new URL("../node_modules/onnxruntime-web/dist/" + name, import.meta.url)).size < 25 * 1024 * 1024, name);
});
