// Offline checks for the image tool quality tasks: seeded layouts, the scores, and that the
// panels and the benchmark share the same post-processing modules. The benchmark itself
// (npm run bench:models -- --run erase ...) needs Chrome and network.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { heldOutFaces, eraseLayout, productScene, attentionLayout, grabLayout, boardLayout, takeSchedule, trueTakes, maskedPsnr,
  changedOutside, saliencyScores, cornerError, takeScores, homography, project, lumaSpread } from "../scripts/bench/image-metrics.mjs";
import { eraseGrow, keepMask, composite } from "../src/tools/erase-mask.js";
import { productBox, productPlacement, PRODUCT_SIDE, PRODUCT_FILL } from "../src/tools/product-layout.js";
import { focusPeak, grabAlpha, grabSelected, addMarker, takeRanges, TAKE_STEP, THUMB_SCORE } from "../src/tools/visual-post.js";
import { expression, blendshapes, LANDMARKER, FACE_SIDE, EYE_CLOSED, faceSize } from "../src/tools/sticker-face.js";
import { corners, BOARD_INSET, insetCorner } from "../src/tools/board-geometry.js";
import { workerType } from "../src/tools/visual-model.js";
import { code, body, declares, assertCalls, assertShared } from "./shared-code.mjs";
import { assertImported } from "./shared-code.mjs";
import * as board from "../src/tools/board.js";
import { TOOL_METRICS, PENDING, SHIPPED } from "../scripts/bench/tool-metrics.mjs";
import { benchScores } from "../scripts/bench/scores.mjs";
import { formatScorecard } from "../scripts/bench/scorecard.mjs";
import { validateScore } from "../scripts/loop/contracts.mjs";

const git = { commit: "abcdef0", dirty: false };
const IMAGE = ["erase", "dumpling", "product-photos", "attention", "grab", "whiteboard", "takes"];
const read = (f) => readFileSync(f, "utf8");

test("image layouts repeat by seed and stay inside the picture", () => {
  assert.deepEqual(eraseLayout(101, { width: 640, height: 480, size: 70 }), eraseLayout(101, { width: 640, height: 480, size: 70 }));
  for (const seed of [101, 103, 7, 8]) {
    const L = eraseLayout(seed, { width: 640, height: 480, size: 170, busy: true });
    for (const [x0, y0, x1, y1, w] of L.strokes) {
      assert.ok(w > 0 && x0 <= x1 && y0 === y1);
      // The brush covers the object's box with a margin, as a person paints over it.
      assert.ok(x0 - w / 2 <= L.object.cx - 85 && x1 + w / 2 >= L.object.cx + 85);
    }
    const P = productScene(seed, { width: 800, height: 600 });
    const [x, y, w, h] = P.box;
    assert.ok(x > 0 && y > 0 && x + w < 800 && y + h < 600);
    const A = attentionLayout(seed, { width: 640, height: 480, rivals: 4 });
    assert.ok(Math.hypot(A.target.x / 640 - 0.5, A.target.y / 480 - 0.5) >= 0.2, "target off centre");
    for (const o of A.others) assert.ok(Math.hypot(o.x - A.target.x, o.y - A.target.y) >= (o.size + A.target.size) * 0.9);
    assert.equal(grabLayout(seed, { width: 640, height: 480, count: 4 }).length, 4);
    const B = boardLayout(seed, { width: 640, height: 480, tilt: 0.1, shadow: 0.5, clutter: true });
    // Clockwise from top left, each side at least 15% from the centre (the corner picker's rule).
    const [tl, tr, br, bl] = B.corners;
    assert.ok(tl[0] < tr[0] && bl[0] < br[0] && tl[1] < bl[1] && tr[1] < br[1]);
    assert.ok(Math.max(tl[0], bl[0]) < 640 * 0.35 && Math.min(tr[0], br[0]) > 640 * 0.65);
    const S = takeSchedule(seed, { takes: 4, decoys: 3 });
    for (const [a, b] of S.markers) assert.ok(b - a >= 0.75 && b < S.duration);
    for (const [a, b] of S.decoys) assert.ok(!S.markers.some(([c, d]) => a <= d && b >= c), "decoy overlaps a marker");
  }
});

test("image scores: masked PSNR, leaks, saliency, corners, takes", () => {
  const a = new Uint8ClampedArray([10, 10, 10, 255, 50, 50, 50, 255]), b = new Uint8ClampedArray([10, 10, 10, 255, 60, 60, 60, 255]);
  assert.equal(maskedPsnr(a, a, [1, 1]), 99);
  assert.ok(Math.abs(maskedPsnr(a, b, [0, 1]) - 10 * Math.log10(65025 / 100)) < 1e-9);
  assert.throws(() => maskedPsnr(a, b, [0, 0]), /Empty mask/);
  assert.equal(changedOutside(a, b, [0, 1]), 0);
  assert.equal(changedOutside(a, b, [1, 0]), 1);
  const s = saliencyScores(Float32Array.from([0, 0, 0, 4]), [0, 0, 0, 1]);
  assert.equal(s.auc, 1);
  assert.ok(Math.abs(s.nss - Math.sqrt(3)) < 1e-9);
  assert.equal(saliencyScores(Float32Array.from([1, 1, 1, 1]), [1, 0, 0, 0]).auc, 0.5);
  assert.deepEqual(cornerError([[0, 0], [3, 4]], [[0, 0], [0, 0]]), { meanPx: 2.5, maxPx: 5 });
  const t = takeScores([[0, 3], [4, 7]], [[0.25, 3], [4.6, 7], [8, 9]]);
  assert.deepEqual([t.right, t.found, t.recall], [1, 3, 0.5]);
  assert.equal(t.boundaryS, 0.25);
  assert.deepEqual(trueTakes({ markers: [[2, 3], [5, 6]] }), [[0, 2], [3, 5]]);
  const H = homography([[0, 0], [1, 0], [1, 1], [0, 1]], [[10, 20], [100, 25], [95, 90], [12, 80]]);
  for (const [u, v, x, y] of [[0, 0, 10, 20], [1, 1, 95, 90], [0, 1, 12, 80]]) {
    const [px, py] = project(H, u, v);
    assert.ok(Math.abs(px - x) < 1e-6 && Math.abs(py - y) < 1e-6);
  }
  assert.equal(lumaSpread(new Uint8ClampedArray([200, 200, 200, 255, 100, 100, 100, 255]), [1, 1]), 50);
  assert.equal(lumaSpread(new Uint8ClampedArray(8), [0, 0]), null, "no paper to measure is no value, not NaN");
});

test("the panels and the image benchmark share their post-processing modules", () => {
  const uses = {
    "src/tools/photos.js": "./erase-mask.js", "src/tools/workflow-images.js": "./product-layout.js",
    "src/tools/visual.js": "./visual-post.js", "src/tools/sticker.js": "./sticker-face.js",
  };
  for (const [file, mod] of Object.entries(uses)) assert.ok(read(file).includes('from "' + mod + '"'), file + " imports " + mod);
  assert.ok(read("src/tools/visual.js").includes('from "./board-geometry.js"'));
  assert.ok(read("src/tools/visual.js").includes('from "./visual-model.js"'));
  const bench = read("scripts/bench/image-tasks.mjs"), run = read("scripts/bench/run.mjs");
  for (const mod of ["erase-mask", "product-layout", "board-geometry", "visual-post", "visual-model", "sticker-face"]) {
    assert.ok(bench.includes('from "/' + mod + '.js"'), "bench imports " + mod);
    assert.ok(run.includes('"' + mod + '.js"'), "run.mjs serves " + mod);
  }
  // Erase and the product cutout run the app's own worker programs, through verified delivery.
  assert.match(run, /erase: compactScript\("erase", modelFiles\), cutout: pipelineScript\("cutout", modelFiles\)/);
  assert.match(read("src/tools/inference.js"), /scripts\.set\(key, new Blob\(\[pipelineScript\(type, models\)\]/);
  assert.match(bench, /visualWorker\.toString\(\)/);
});

// Each panel step and its bench copy call the shared functions with the same inputs, and neither
// writes a threshold inline or defines its own copy of a shared name. A panel that stops calling
// keepMask, crops without productBox or cuts Grab or Takes at its own number fails here.
const SHARED_NAMES = ["eraseGrow", "keepMask", "composite", "paintMarks", "productBox", "productPlacement", "PRODUCT_SIDE",
  "PRODUCT_FILL", "grabAlpha", "grabSelected", "addMarker", "takeRanges", "TAKE_STEP", "THUMB_SCORE", "focusPeak",
  "corners", "rectify", "insetCorner", "BOARD_INSET", "workerType", "expression", "blendshapes", "faceSize", "FACE_SIDE",
  "EYE_CLOSED", "LANDMARKER"];
test("each image panel step calls the shared code the benchmark scores", () => {
  const photos = code("src/tools/photos.js"), images = code("src/tools/workflow-images.js"), visual = code("src/tools/visual.js");
  const sticker = code("src/tools/sticker.js"), bench = code("scripts/bench/image-tasks.mjs");
  for (const [src, where] of [[photos, "photos.js"], [images, "workflow-images.js"], [visual, "visual.js"], [sticker, "sticker.js"], [bench, "image-tasks.mjs"]])
    for (const name of SHARED_NAMES) assert.ok(!declares(src, name), `${where} defines its own ${name}; import the shared one`);
  for (const [src, where] of [[photos, "photos.js"], [images, "workflow-images.js"], [visual, "visual.js"], [sticker, "sticker.js"], [bench, "image-tasks.mjs"]])
    assertImported(src, SHARED_NAMES, where);

  // Erase: grow the marks, MI-GAN reads the keep mask, the fill goes back only inside the marks.
  const apply = body(photos, "apply");
  assertCalls(apply, "eraseGrow", "width, height", "Erase apply()");
  assertCalls(apply, "keepMask", "pixels(mask).data", "Erase apply()");
  assert.match(apply, /infer\(job, "erase", \{[^}]*mask: keep\b/, "Erase sends the keep mask to the model");
  assertCalls(apply, "composite", "original.data, result, selection.data, job.measure", "Erase apply()");
  assertShared(apply, [], "Erase apply()");
  const eraser = body(bench, "eraser");
  assertCalls(eraser, "eraseGrow", "width, height", "bench eraser()");
  assertCalls(eraser, "keepMask", "rgbaOf(m)", "bench eraser()");
  assert.match(eraser, /run\(\{[^}]*mask: keep\b/, "bench sends the keep mask to the model");
  assertCalls(eraser, "composite", "data, result, selection", "bench eraser()");
  assertShared(eraser, [], "bench eraser()");

  // Product Photos: the box over the cutout's alpha, then the placement on the white square.
  const product = body(images, "product");
  assertCalls(product, "productBox", /getImageData\(0, 0, w, h\)\.data, w, h$/, "Product Photos product()");
  assertCalls(product, "productPlacement", "box, w, h", "Product Photos product()");
  assert.match(product, /drawImage\(pic, at\.x, at\.y, at\.width, at\.height\)/, "Product Photos draws at the shared placement");
  assertShared(product, [], "Product Photos product()");
  const photosBench = body(bench, "productPhotos");
  assertCalls(photosBench, "productBox", "data, w, h", "bench productPhotos()");
  assertCalls(photosBench, "productPlacement", "box, w, h", "bench productPhotos()");
  assertShared(photosBench, [], "bench productPhotos()");

  // Grab: the selection count and the saved alpha both come from the shared cut.
  const choose = body(visual, "choose");
  assertCalls(choose, "grabSelected", "v", "Grab choose()");
  assertCalls(choose, "grabAlpha", "v", "Grab choose()");
  assertShared(choose, [], "Grab choose()");
  const grabber = body(bench, "grabber");
  assertCalls(grabber, "grabSelected", "v", "bench grabber()");
  assertShared(grabber, [], "bench grabber()");

  // Takes: one frame per TAKE_STEP, each score through addMarker, cut by takeRanges.
  const takes = body(visual, "takes");
  const loop = takes.slice(0, takes.indexOf("takeRanges(") + 30);
  assert.match(loop, /for \(let t = 0; t < duration; t \+= TAKE_STEP\)/, "Takes reads a frame every TAKE_STEP");
  assertCalls(loop, "addMarker", "markers, t, await infer(c)", "Takes takes()");
  assertCalls(loop, "takeRanges", "markers", "Takes takes()");
  assertShared(loop, [], "Takes takes() up to the cut");
  for (const fn of ["takeFinder", "takeRules"]) {
    const b = body(bench, fn);
    assertCalls(b, "addMarker", "markers, i * TAKE_STEP, score", "bench " + fn + "()");
    assertCalls(b, "takeRanges", "markers", "bench " + fn + "()");
    assertShared(b, [], "bench " + fn + "()");
  }
  assert.match(body(bench, "takesScore"), /hit = v >= THUMB_SCORE\b/, "the frame score uses the panel's cut");
  assertShared(body(bench, "takesScore"), [], "bench takesScore()");

  // Attention and Whiteboard: the peak cell, the corners and the fallback test.
  assertCalls(body(visual, "attention"), "focusPeak", "values", "Attention attention()");
  assertCalls(body(bench, "attentionScore"), "focusPeak", "values", "bench attentionScore()");
  const board = body(visual, "board");
  assertCalls(board, "corners", "values", "Whiteboard board()");
  assert.match(board, /pts\.filter\(\(p\) => p\.every\(insetCorner\)\)/, "Whiteboard counts fallback corners with insetCorner");
  assertCalls(body(bench, "boardReader"), "corners", "await run(photo)", "bench boardReader()");
  assert.match(body(bench, "boardScore"), /p\.every\(insetCorner\)/);
  // Both spawn the visual worker the same way.
  assert.match(body(visual, "spawn"), /new Worker\(url, \{ type: workerType\(id\) \}\)/);
  assert.match(body(bench, "visualRun"), /new Worker\(url, \{ type: workerType\(id\) \}\)/);

  // Dumpling: frames read at faceSize, blendshapes to the expression the drawing copies.
  const read2 = body(sticker, "expressions");
  assertCalls(read2, "faceSize", "w, h", "Dumpling expressions()");
  assertCalls(read2, "blendshapes", "scores", "Dumpling expressions()");
  assertCalls(body(sticker, "frame"), "expression", "s", "Dumpling frame()");
  const marks = body(bench, "landmarks");
  assertCalls(marks, "faceSize", "src.width, src.height", "bench landmarks()");
  assertCalls(marks, "expression", "blendshapes(scores)", "bench landmarks()");
  assertShared(marks, [], "bench landmarks()");
});

test("the shared image constants keep the values the gates were measured with", () => {
  assert.equal(THUMB_SCORE, 0.55);
  assert.equal(TAKE_STEP, 0.25);
  assert.equal(eraseGrow(640, 480), 12);
  assert.equal(eraseGrow(1600, 900), 24);
  assert.equal(PRODUCT_SIDE, 1200);
  assert.equal(PRODUCT_FILL, 1056);
  assert.equal(BOARD_INSET, 0.04);
  assert.equal(FACE_SIDE, 640);
  assert.equal(EYE_CLOSED, 0.5);
  assert.deepEqual([0.5, 0.51].map(grabSelected), [false, true]);
  assert.deepEqual([workerType("attention"), workerType("whiteboard"), workerType("grab"), workerType("takes")], ["classic", "classic", "module", "module"]);
  assert.deepEqual(faceSize(1280, 720), { width: 640, height: 360 });
  assert.deepEqual(faceSize(300, 200), { width: 300, height: 200 });
  assert.match(LANDMARKER.model, /\/resolve\/[0-9a-f]{40}\/face_landmarker\.task$/);
  assert.equal(board.corners, corners);
  // The marker rule: from THUMB_SCORE, frames up to 0.75 s apart join one marker.
  const m = [];
  addMarker(m, 0, THUMB_SCORE - 0.001);
  addMarker(m, 1, THUMB_SCORE);
  addMarker(m, 1.75, 0.9);
  addMarker(m, 2.75, 0.9);
  assert.deepEqual(m, [{ start: 1, last: 1.75 }, { start: 2.75, last: 2.75 }]);
});

test("the shared image modules behave as the panels did", () => {
  // Erase: widened marks become 0 in the keep mask; the fill lands only where a mark is.
  const marks = new Uint8ClampedArray([0, 0, 0, 0, 255, 88, 47, 255, 0, 0, 0, 9]);
  assert.deepEqual([...keepMask(marks)], [255, 0, 0]);
  const data = new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 255]);
  composite(data, new Uint8Array([9, 9, 8, 8, 7, 7]), new Uint8ClampedArray([0, 0, 0, 0, 0, 0, 0, 255]));
  assert.deepEqual([...data], [1, 2, 3, 255, 9, 8, 7, 255]);
  // Product: the box over alpha 70, centred at the fill size.
  const w = 10, h = 8, rgba = new Uint8ClampedArray(w * h * 4);
  for (const [x, y, a] of [[2, 1, 255], [6, 5, 71], [8, 7, 70]]) rgba[4 * (y * w + x) + 3] = a;
  const box = productBox(rgba, w, h);
  assert.deepEqual(box, { l: 2, t: 1, r: 6, b: 5 });
  const at = productPlacement(box, w, h);
  assert.equal(at.scale, PRODUCT_FILL / 4);
  assert.equal(at.x + 4 * at.scale, PRODUCT_SIDE / 2);
  assert.equal(productBox(new Uint8ClampedArray(16), 2, 2), null);
  // Attention: the peak cell and its ninth of the image.
  const values = new Float32Array(65536);
  values[200 * 256 + 20] = 5;
  assert.deepEqual(focusPeak(values), { max: 5, peak: 200 * 256 + 20, place: "bottom left" });
  // Grab: alpha ramp and the half-way cut.
  assert.deepEqual([0, 0.25, 0.5, 0.75, 1].map(grabAlpha), [0, 0, 127.5, 255, 255]);
  assert.deepEqual([0.5, 0.51].map(grabSelected), [false, true]);
  // Dumpling: the drawing's left eye is the selfie's right.
  assert.deepEqual(expression(blendshapes([{ categoryName: "eyeBlinkRight", score: 0.9 }, { categoryName: "jawOpen", score: 0.4 },
    { categoryName: "mouthSmileLeft", score: 0.6 }, { categoryName: "mouthSmileRight", score: 0.2 }])), { smile: 0.4, jaw: 0.4, blink: [0.9, 0] });
  assert.deepEqual(expression({}), { smile: 0, jaw: 0, blink: [0, 0] });
  // Whiteboard: with nothing found, the corners fall back to a 4% inset.
  assert.deepEqual(corners(new Float32Array(5 * 65536).fill(-5)), [[0.04, 0.04], [0.96, 0.04], [0.96, 0.96], [0.04, 0.96]]);
});

// The smallest objective check of Takes that needs no model: the app's marker rule and cut,
// fed seeded Thumb_Up scores at the panel's frame times. Frames inside a held marker score 0.9;
// one stray frame elsewhere scores just under the cut-off.
test("the app's take cutting recovers seeded takes from frame scores", () => {
  for (const seed of [151, 153, 155]) {
    const S = takeSchedule(seed, { takes: 4, decoys: 3 }), markers = [];
    for (let t = 0; t < S.duration; t += TAKE_STEP) {
      const held = S.markers.some(([a, b]) => t >= a && t <= b);
      addMarker(markers, t, held ? 0.9 : S.decoys.some(([a, b]) => t >= a && t <= b) ? THUMB_SCORE - 0.01 : 0);
    }
    const scores = takeScores(trueTakes(S), takeRanges(markers));
    assert.equal(scores.f1, 1, "seed " + seed);
    assert.ok(scores.boundaryS <= TAKE_STEP, "seed " + seed);
  }
  // A thumbs-up held across a 0.5 s gap stays one marker; a 1 s gap splits it.
  const m = [];
  for (const t of [1, 1.25, 1.75, 2.75]) addMarker(m, t, 0.9);
  assert.deepEqual(m, [{ start: 1, last: 1.75 }, { start: 2.75, last: 2.75 }]);
  assert.deepEqual(takeRanges(m), [[0, 1], [2, 2.75]]);
});

test("Dumpling's held-out faces are new expressions, mostly winks and open mouths", () => {
  const faces = heldOutFaces(167, 12);
  assert.deepEqual(faces, heldOutFaces(167, 12));
  assert.equal(faces.filter((f) => f.eyes[0] !== f.eyes[1]).length, 8, "winks");
  assert.equal(faces.filter((f) => f.open).length, 6, "open mouths");
  assert.ok(faces.some((f) => f.open && f.smile), "a smile with the mouth open, which the easy faces never show");
  assert.ok(Object.keys(TOOL_METRICS.dumpling.thresholds.dumpling).some((k) => k.endsWith(".held-out")), "the held-out tier is gated");
});

test("image tools have metrics, shipped adapters and gates", () => {
  for (const id of IMAGE) {
    assert.ok(!PENDING.includes(id), id + " still pending");
    const entry = TOOL_METRICS[id];
    assert.deepEqual(entry.tasks, id === "takes" ? ["takes", "takes-camera"] : [id]);
    assert.equal(entry.reference, "scripts/bench/image-metrics.mjs");
    assert.ok(Object.keys(entry.thresholds[id]).length >= 2, id + ": gates on both tiers");
  }
  const tasks = read("scripts/bench/image-tasks.mjs");
  const shipped = Object.fromEntries(tasks.match(/^export const IMAGE_TASKS = \{([\s\S]*?)\};/m)[1]
    .split(",").map((p) => p.split(":").map((s) => s.trim().replace(/"/g, ""))).filter((p) => p[0]));
  for (const id of [...IMAGE, "takes-camera"]) assert.equal(SHIPPED[id], shipped[id], id);
});

test("image task rows become valid score records and scorecard lines", () => {
  const rows = [
    { task: "erase", id: "migan", scores: [{ name: "small-plain", seed: 101, psnr: 30, beforePsnr: 12, gainDb: 18, leak: 0, marked: 900 }] },
    { task: "dumpling", id: "face-landmarker", scores: [{ name: "front", seed: 161, faces: 8, found: 1, fieldAccuracy: 0.9, eyeAccuracy: 1, mouthAccuracy: 0.8 }] },
    { task: "product-photos", id: "ormbg-square", scores: [{ name: "bottle", seed: 111, iou: 0.98, boundaryF: 0.9, found: 1, side: 1200, offsetPx: 1.5, fillError: 0.01, whiteShare: 0.999 }] },
    { task: "attention", id: "unisal", scores: [{ name: "one-focal", seed: 121, images: 6, hitRate: 1, placeRate: 1, nss: 3, auc: 0.95 }] },
    { task: "grab", id: "edgetam", scores: [{ name: "separate", seed: 131, objects: 4, iou: 0.95, boundaryF: 0.9, hitRate: 1, minIou: 0.9 }] },
    { task: "whiteboard", id: "mlsd", scores: [{ name: "mild", seed: 141, cornerMeanPx: 3, cornerMaxPx: 5, inkF: 0.9, paperSpread: 4 }] },
    { task: "takes", id: "take-rules", scores: [{ name: "clear", seed: 151, takes: 3, found: 3, right: 3, f1: 1, precision: 1, recall: 1, boundaryS: 0.1, frameRecall: 1, framePrecision: 1 }] },
  ];
  const records = rows.flatMap((row) => benchScores(row, { git }));
  records.forEach(validateScore);
  const by = Object.fromEntries(records.map((r) => [r.check + " " + r.metric, r]));
  assert.equal(by["bench.erase leak_px.small-plain"].better, "lower");
  assert.equal(by["bench.whiteboard corner_mean_px.mild"].unit, "px");
  assert.equal(by["bench.takes boundary_s.clear"].unit, "s");
  assert.equal(by["bench.grab iou.separate"].seed, 131);
  for (const id of IMAGE) assert.ok(records.some((r) => r.check === "bench." + id && r.tool === id && r.threshold), id + " has a gated record");
  // No product found, or no paper left to measure: those gates fail rather than skip.
  const lost = benchScores({ task: "product-photos", id: "ormbg-square", scores: [{ name: "bottle", seed: 111, iou: 0.1, boundaryF: 0.1, found: 0,
    offsetPx: null, fillError: null, whiteShare: null }] }, { git });
  const lostBy = Object.fromEntries(lost.map((r) => [r.metric, r.verdict]));
  assert.deepEqual([lostBy["product_found.bottle"], lostBy["center_offset_px.bottle"], lostBy["white_share.bottle"]], ["fail", "fail", "fail"]);
  const flat = benchScores({ task: "whiteboard", id: "mlsd", scores: [{ name: "mild", seed: 141, cornerMeanPx: 3, cornerMaxPx: 5, inkF: 1, paperSpread: null }] }, { git });
  assert.equal(flat.find((r) => r.metric === "paper_spread.mild").verdict, "fail");
  const table = formatScorecard({ results: rows.map((r) => ({ ...r, coldBytes: 1, firstMs: 2, medianMs: 3, deltaMiB: 4 })) });
  assert.match(table, /PSNR in marks dB small-plain 30\.0 \(\+18\.0, leak 0\)/);
  assert.match(table, /Peak on target one-focal 100\.0%/);
  assert.match(table, /Take F1 clear 100\.0% \(3\/3 takes\)/);
});
