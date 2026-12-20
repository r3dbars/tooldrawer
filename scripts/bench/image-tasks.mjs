// Browser side of the image tool quality tasks: fixtures drawn at run time from the seeded
// layouts in image-metrics.mjs, adapters that run each panel's own model and post-processing,
// and the scores. Loaded by the benchmark page (scripts/bench/run.mjs serves it).
import { heldOutFaces, eraseLayout, productScene, attentionLayout, grabLayout, boardLayout, takeSchedule, thumbScores, trueTakes, maskedPsnr,
  changedOutside, saliencyScores, cornerError, takeScores, homography, project, lumaSpread } from "./image-metrics.mjs";
import { rng, regionScores, binaryMask, lineScores } from "./quality.mjs";
import { eraseGrow, keepMask, composite, paintMarks } from "/erase-mask.js";
import { productBox, productPlacement, PRODUCT_SIDE, PRODUCT_FILL } from "/product-layout.js";
import { corners, rectify, insetCorner } from "/board-geometry.js";
import { focusPeak, grabSelected, TAKE_STEP, THUMB_SCORE, addMarker, takeRanges, PLACES } from "/visual-post.js";
import { visualWorker, sources, workerType } from "/visual-model.js";
import { LANDMARKER, faceSize, blendshapes, expression, EYE_CLOSED } from "/sticker-face.js";

// Shipped adapter per task (SHIPPED in tool-metrics.mjs repeats these).
export const IMAGE_TASKS = { erase: "migan", dumpling: "face-landmarker", "product-photos": "ormbg-square",
  attention: "unisal", grab: "edgetam", whiteboard: "mlsd", takes: "take-rules", "takes-camera": "gesture" };

function canvas(w, h) {
  const el = document.createElement("canvas");
  el.width = w;
  el.height = h;
  return el.getContext("2d", { willReadFrequently: true });
}
const rgbaOf = (g) => g.getImageData(0, 0, g.canvas.width, g.canvas.height).data;
const alphaOf = (g) => rgbaOf(g).filter((_, i) => i % 4 === 3);
const luma = (d, k) => 0.299 * d[k] + 0.587 * d[k + 1] + 0.114 * d[k + 2];
const mean = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);
// Seeded film grain, so flat fills look like a photo and a model cannot key on exact colours.
function grain(g, seed, amount) {
  const img = g.getImageData(0, 0, g.canvas.width, g.canvas.height), r = rng(seed);
  for (let i = 0; i < img.data.length; i += 4) {
    const d = (r() - 0.5) * amount;
    for (let k = 0; k < 3; k++) img.data[i + k] = Math.max(0, Math.min(255, img.data[i + k] + d));
  }
  g.putImageData(img, 0, 0);
}
// Grow a 0/1 mask by `px` pixels (square neighbourhood).
function dilate(mask, w, h, px) {
  const out = new Uint8Array(mask.length);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      for (let dy = -px; dy <= px; dy++)
        for (let dx = -px; dx <= px; dx++) {
          const u = x + dx, v = y + dy;
          if (u >= 0 && v >= 0 && u < w && v < h) out[v * w + u] = 1;
        }
    }
  return out;
}

// --- Erase ---------------------------------------------------------------------------------
function eraseBackground(g, L, W, H) {
  const sky = g.createLinearGradient(0, 0, 0, H * 0.6);
  sky.addColorStop(0, "hsl(" + L.hue + " 45% 78%)");
  sky.addColorStop(1, "hsl(" + L.hue + " 35% 62%)");
  g.fillStyle = sky;
  g.fillRect(0, 0, W, H);
  const ground = g.createLinearGradient(0, H * 0.55, 0, H);
  ground.addColorStop(0, "hsl(" + ((L.hue + 60) % 360) + " 30% 48%)");
  ground.addColorStop(1, "hsl(" + ((L.hue + 60) % 360) + " 35% 34%)");
  g.fillStyle = ground;
  g.fillRect(0, H * 0.55, W, H * 0.45);
  if (L.busy) {
    // Brick wall over the ground band: the fill has to continue a pattern.
    const r = rng(L.texture);
    for (let y = H * 0.35, row = 0; y < H; y += 26, row++)
      for (let x = (row % 2) * -30; x < W; x += 60) {
        g.fillStyle = "hsl(" + (8 + r() * 18) + " " + (40 + r() * 20) + "% " + (38 + r() * 14) + "%)";
        g.fillRect(x + 2, y + 2, 56, 22);
      }
    g.fillStyle = "rgba(30,20,10,.25)";
    for (let x = 0; x < W; x += 9) g.fillRect(x, 0, 2, H * 0.35);
  }
}
function eraseObject(g, o) {
  const { cx, cy, size, hue } = o, s = size / 2;
  g.save();
  g.translate(cx, cy);
  if (o.kind === "ball") {
    const f = g.createRadialGradient(-s * 0.3, -s * 0.3, s * 0.1, 0, 0, s);
    f.addColorStop(0, "hsl(" + hue + " 80% 70%)");
    f.addColorStop(1, "hsl(" + hue + " 75% 35%)");
    g.fillStyle = f;
    g.beginPath();
    g.arc(0, 0, s, 0, Math.PI * 2);
    g.fill();
  } else if (o.kind === "mug") {
    g.strokeStyle = "hsl(" + hue + " 60% 40%)";
    g.lineWidth = s * 0.16;
    g.beginPath();
    g.arc(s * 0.55, 0, s * 0.32, -1.3, 1.3);
    g.stroke();
    g.fillStyle = "hsl(" + hue + " 65% 50%)";
    g.beginPath();
    g.roundRect(-s * 0.75, -s * 0.85, s * 1.3, s * 1.7, s * 0.12);
    g.fill();
  } else {
    g.fillStyle = "#5b5f63";
    g.fillRect(-s * 0.08, -s * 0.2, s * 0.16, s * 1.2);
    g.fillStyle = "hsl(" + hue + " 70% 45%)";
    g.fillRect(-s * 0.95, -s, s * 1.9, s * 0.9);
    g.fillStyle = "#fff";
    g.font = "bold " + Math.round(s * 0.4) + "px sans-serif";
    g.textAlign = "center";
    g.fillText("SALE", 0, -s * 0.4);
  }
  g.restore();
}
// The panel's marks as Path2D strokes: a dot where the pointer lands, then the drag.
const marks = (strokes) => strokes.map(([x0, y0, x1, y1, r]) => {
  const path = new Path2D();
  path.moveTo(x0, y0);
  path.lineTo(x0 + 0.01, y0);
  path.lineTo(x1, y1);
  return { path, r };
});
function eraseCase(name, seed, opts) {
  const { width: W, height: H } = opts, L = eraseLayout(seed, opts);
  const clean = canvas(W, H);
  eraseBackground(clean, L, W, H);
  grain(clean, seed, L.busy ? 18 : 8);
  const photo = canvas(W, H);
  photo.drawImage(clean.canvas, 0, 0);
  eraseObject(photo, L.object);
  return { name, seed, input: [photo.canvas, L.strokes], reference: { width: W, height: H, clean: rgbaOf(clean), photo: rgbaOf(photo) } };
}
// The panel's apply(): marks, the widened keep mask, MI-GAN in the app's worker, then the fill
// copied back only where the person painted.
function eraser(run) {
  return async ([photo, strokes]) => {
    const { width, height } = photo, original = photo.getContext("2d").getImageData(0, 0, width, height);
    const m = canvas(width, height), list = marks(strokes);
    paintMarks(m, list, width, height);
    const selection = rgbaOf(m);
    paintMarks(m, list, width, height, eraseGrow(width, height));
    const keep = keepMask(rgbaOf(m));
    const result = await run({ width, height, rgb: original.data, mask: keep });
    const data = new Uint8ClampedArray(original.data);
    composite(data, result, selection);
    return { data, selection: Uint8Array.from(selection.filter((_, i) => i % 4 === 3), (a) => (a ? 1 : 0)) };
  };
}
function eraseScore(ref, out) {
  const filled = maskedPsnr(ref.clean, out.data, out.selection), before = maskedPsnr(ref.clean, ref.photo, out.selection);
  return { psnr: filled, beforePsnr: before, gainDb: filled - before, leak: changedOutside(ref.photo, out.data, out.selection),
    marked: out.selection.reduce((a, b) => a + b, 0) };
}

// --- Product Photos ------------------------------------------------------------------------
function productShape(g, kind, [x, y, w, h]) {
  g.beginPath();
  if (kind === "bottle") {
    g.roundRect(x, y + h * 0.3, w, h * 0.7, w * 0.18);
    g.roundRect(x + w * 0.32, y, w * 0.36, h * 0.36, w * 0.08);
  } else if (kind === "jar") {
    g.roundRect(x, y + h * 0.12, w, h * 0.88, w * 0.22);
    g.roundRect(x + w * 0.06, y, w * 0.88, h * 0.16, w * 0.05);
  } else g.roundRect(x, y, w, h, w * 0.04);
}
function productCase(name, seed, opts) {
  const { width: W, height: H } = opts, P = productScene(seed, opts), g = canvas(W, H);
  const wall = g.createLinearGradient(0, 0, W, H);
  wall.addColorStop(0, P.pale ? "#f6f6f3" : "#c9d3da");
  wall.addColorStop(1, P.pale ? "#eeede8" : "#a9b6bf");
  g.fillStyle = wall;
  g.fillRect(0, 0, W, H);
  g.fillStyle = P.pale ? "#ebeae4" : "#8b6b4e";
  g.fillRect(0, H * 0.7, W, H * 0.3);
  const [x, y, w, h] = P.box;
  // A soft shadow on the table: part of the photo, not of the product.
  g.filter = "blur(10px)";
  g.fillStyle = P.pale ? "rgba(90,85,70,.18)" : "rgba(30,20,10,.35)";
  g.beginPath();
  g.ellipse(x + w * 0.6, y + h, w * 0.7, h * 0.06, 0, 0, Math.PI * 2);
  g.fill();
  g.filter = "none";
  const fill = g.createLinearGradient(x, 0, x + w, 0);
  fill.addColorStop(0, P.pale ? "#fbfaf6" : "hsl(" + P.hue + " 55% 55%)");
  fill.addColorStop(1, P.pale ? "#e9e7df" : "hsl(" + P.hue + " 55% 32%)");
  g.fillStyle = fill;
  productShape(g, P.kind, P.box);
  g.fill();
  g.fillStyle = P.pale ? "rgba(160,150,130,.35)" : "rgba(255,255,255,.85)";
  g.fillRect(x + w * 0.15, y + h * 0.5, w * 0.7, h * 0.18);
  grain(g, seed, 6);
  const m = canvas(W, H);
  m.fillStyle = "#000";
  productShape(m, P.kind, P.box);
  m.fill();
  return { name, seed, input: g.canvas, reference: { width: W, height: H, alpha: alphaOf(m) } };
}
// The panel's product(): the app's cutout worker, then the box, scale and white square.
function productPhotos(run) {
  return async (photo) => {
    const blob = await new Promise((r) => photo.toBlob(r, "image/png")), url = URL.createObjectURL(blob);
    let cut;
    try { cut = await createImageBitmap(await run(url)); } finally { URL.revokeObjectURL(url); }
    const pic = canvas(cut.width, cut.height);
    pic.drawImage(cut, 0, 0);
    const { width: w, height: h } = cut, data = rgbaOf(pic), box = productBox(data, w, h);
    if (!box) return { alpha: alphaOf(pic), at: null, square: null };
    const at = productPlacement(box, w, h), g = canvas(PRODUCT_SIDE, PRODUCT_SIDE);
    g.fillStyle = "white";
    g.fillRect(0, 0, PRODUCT_SIDE, PRODUCT_SIDE);
    g.drawImage(pic.canvas, at.x, at.y, at.width, at.height);
    return { alpha: data.filter((_, i) => i % 4 === 3), at, side: g.canvas.width, square: rgbaOf(g) };
  };
}
function productScore(ref, out) {
  const { width: W, height: H, alpha } = ref, truth = binaryMask(alpha, 128);
  const region = regionScores(truth, binaryMask(out.alpha, 128), W, H, 2);
  // No product found: the panel stops with an error, so placement and background have no value
  // and their gates fail.
  if (!out.at) return { iou: region.iou, boundaryF: region.boundaryF, found: 0, offsetPx: null, fillError: null, whiteShare: null };
  // The true product box, where the panel's placement puts it.
  let l = W, t = H, r = 0, b = 0;
  for (let i = 0; i < truth.length; i++) if (truth[i]) {
    const x = i % W, y = (i - x) / W;
    l = Math.min(l, x); r = Math.max(r, x); t = Math.min(t, y); b = Math.max(b, y);
  }
  const { x, y, scale } = out.at, mid = PRODUCT_SIDE / 2;
  const offset = Math.hypot(x + ((l + r) / 2) * scale - mid, y + ((t + b) / 2) * scale - mid);
  const fill = (Math.max(r - l, b - t) * scale) / PRODUCT_FILL;
  // Background: every square pixel outside the product grown by 2 px must be pure white.
  const near = dilate(truth, W, H, 2);
  let bg = 0, white = 0;
  for (let v = 0; v < PRODUCT_SIDE; v++)
    for (let u = 0; u < PRODUCT_SIDE; u++) {
      const sx = Math.floor((u + 0.5 - x) / scale), sy = Math.floor((v + 0.5 - y) / scale);
      if (sx >= 0 && sy >= 0 && sx < W && sy < H && near[sy * W + sx]) continue;
      bg++;
      const k = 4 * (v * PRODUCT_SIDE + u);
      if (out.square[k] === 255 && out.square[k + 1] === 255 && out.square[k + 2] === 255) white++;
    }
  return { iou: region.iou, boundaryF: region.boundaryF, found: 1, side: out.side, offsetPx: offset, fillError: Math.abs(fill - 1),
    whiteShare: white / bg };
}

// --- Attention -----------------------------------------------------------------------------
function attentionImage(L, W, H) {
  const g = canvas(W, H);
  g.fillStyle = "#efefec";
  g.fillRect(0, 0, W, H);
  g.fillStyle = "#c9c9c4";
  for (const l of L.lines) g.fillRect(l.x, l.y, l.w, 7);
  const shape = (o, color) => {
    g.fillStyle = color;
    g.beginPath();
    if (o.shape === "circle") g.arc(o.x, o.y, o.size / 2, 0, Math.PI * 2);
    else if (o.shape === "bar") g.rect(o.x - o.size, o.y - o.size / 4, o.size * 2, o.size / 2);
    else g.rect(o.x - o.size / 2, o.y - o.size / 2, o.size, o.size);
    g.fill();
  };
  for (const o of L.others) shape(o, "hsl(" + o.hue + " 30% 58%)");
  shape(L.target, "hsl(" + L.target.hue + " 90% 48%)");
  return g.canvas;
}
function attentionCase(name, seed, opts) {
  const { width: W, height: H, count } = opts, images = [], targets = [];
  for (let k = 0; k < count; k++) {
    const L = attentionLayout(seed * 100 + k, opts), t = L.target;
    images.push(attentionImage(L, W, H));
    // The target on UniSal's 256 by 256 grid, which stretches the whole image.
    const mask = new Uint8Array(65536);
    for (let v = 0; v < 256; v++)
      for (let u = 0; u < 256; u++) {
        const dx = ((u + 0.5) * W) / 256 - t.x, dy = ((v + 0.5) * H) / 256 - t.y;
        mask[v * 256 + u] = t.shape === "circle" ? (Math.hypot(dx, dy) <= t.size / 2 ? 1 : 0) : (Math.abs(dx) <= t.size / 2 && Math.abs(dy) <= t.size / 2 ? 1 : 0);
      }
    targets.push({ mask, place: PLACES[Math.floor((t.y * 3) / H) * 3 + Math.floor((t.x * 3) / W)] });
  }
  return { name, seed, input: images, reference: targets };
}
function attentionScore(ref, out) {
  const rows = ref.map(({ mask, place }, i) => {
    const values = out[i], peak = focusPeak(values);
    return { hit: mask[peak.peak] ? 1 : 0, place: peak.place === place ? 1 : 0, ...saliencyScores(values, mask) };
  });
  return { images: rows.length, hitRate: mean(rows.map((r) => r.hit)), placeRate: mean(rows.map((r) => r.place)),
    nss: mean(rows.map((r) => r.nss)), auc: mean(rows.map((r) => r.auc)) };
}

// --- Grab ----------------------------------------------------------------------------------
function grabObject(g, o, color) {
  const s = o.size / 2;
  g.save();
  g.translate(o.x, o.y);
  g.rotate(o.angle);
  g.fillStyle = color;
  g.strokeStyle = color;
  g.beginPath();
  if (o.kind === "ellipse") g.ellipse(0, 0, s, s * 0.7, 0, 0, Math.PI * 2);
  else if (o.kind === "box") g.rect(-s * 0.8, -s * 0.6, s * 1.6, s * 1.2);
  else if (o.kind === "star")
    for (let k = 0; k < 10; k++) {
      const a = (k * Math.PI) / 5 - Math.PI / 2, d = k % 2 ? s * 0.45 : s;
      g.lineTo(Math.cos(a) * d, Math.sin(a) * d);
    }
  else if (o.kind === "cup") {
    g.roundRect(-s * 0.6, -s * 0.7, s * 1.1, s * 1.4, s * 0.1);
    g.fill();
    g.lineWidth = s * 0.16;
    g.beginPath();
    g.arc(s * 0.5, 0, s * 0.3, -1.2, 1.2);
    g.stroke();
    g.beginPath();
  } else if (o.kind === "lollipop") {
    g.arc(0, -s * 0.45, s * 0.5, 0, Math.PI * 2);
    g.rect(-2.5, -s * 0.45, 5, s * 1.4);
  } else if (o.kind === "fork") {
    g.rect(-s * 0.08, -s * 0.1, s * 0.16, s * 1.1);
    g.rect(-s * 0.3, -s * 0.25, s * 0.6, s * 0.18);
    for (let k = 0; k < 4; k++) g.rect(-s * 0.3 + k * s * 0.18, -s, s * 0.08, s * 0.8);
  }
  g.fill();
  g.restore();
}
function grabCase(name, seed, opts) {
  const { width: W, height: H, busy } = opts, objects = grabLayout(seed, opts), g = canvas(W, H);
  const table = g.createLinearGradient(0, 0, 0, H);
  table.addColorStop(0, "#d8d2c6");
  table.addColorStop(1, "#b9b0a1");
  g.fillStyle = table;
  g.fillRect(0, 0, W, H);
  if (busy) {
    const r = rng(seed);
    for (let k = 0; k < 40; k++) {
      g.fillStyle = "hsl(" + Math.floor(r() * 360) + " 20% " + (55 + r() * 25) + "%)";
      g.fillRect(r() * W, r() * H, 10 + r() * 60, 4 + r() * 10);
    }
  }
  const own = objects.map((o) => {
    // Shading so each object reads as a solid thing, not a flat sticker.
    grabObject(g, o, "hsl(" + o.hue + " 55% " + o.light + "%)");
    const m = canvas(W, H);
    grabObject(m, o, "#000");
    return binaryMask(alphaOf(m), 128);
  });
  grain(g, seed, 8);
  // What is visible of each object once later ones are drawn over it, and a tap near its middle.
  const visible = own.map((mask, i) => mask.map((v, p) => (v && !own.slice(i + 1).some((o) => o[p]) ? 1 : 0)));
  const taps = visible.map((mask) => {
    let best = -1, bestD = -1;
    const far = new Float32Array(mask.length).fill(1e9);
    // Distance to the nearest unselected pixel, by two passes (city block).
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (!mask[i]) { far[i] = 0; continue; }
      far[i] = Math.min(far[i], x ? far[i - 1] + 1 : 1, y ? far[i - W] + 1 : 1);
    }
    for (let y = H - 1; y >= 0; y--) for (let x = W - 1; x >= 0; x--) {
      const i = y * W + x;
      if (!mask[i]) continue;
      far[i] = Math.min(far[i], x < W - 1 ? far[i + 1] + 1 : 1, y < H - 1 ? far[i + W] + 1 : 1);
      if (far[i] > bestD) [best, bestD] = [i, far[i]];
    }
    return { x: ((best % W) + 0.5) / W, y: (Math.floor(best / W) + 0.5) / H };
  });
  return { name, seed, input: [g.canvas, taps], reference: { width: W, height: H, visible } };
}

// The app's visual worker (visual-model.js), spawned as visual.js spawns it.
let photoKey = 0;
function visualRun(id) {
  const url = URL.createObjectURL(new Blob(["(" + visualWorker.toString() + ")()"], { type: "text/javascript" }));
  const worker = new Worker(url, { type: workerType(id) });
  URL.revokeObjectURL(url);
  return async (source, strokes, photo) => {
    const image = await createImageBitmap(source);
    return new Promise((resolve, reject) => {
      worker.onerror = (e) => reject(Error(e.message || "Worker failed"));
      worker.onmessage = ({ data }) => {
        if (data.load || data.fail) return;
        data.error ? reject(Error(data.error)) : resolve(data.result);
      };
      worker.postMessage({ image, id, source: sources[id], strokes, photo }, [image]);
    });
  };
}
// The panel's choose(): one tap stroke per object; one encoding per photo per call.
function grabber(run) {
  return async ([photo, taps]) => {
    const key = ++photoKey, masks = [];
    for (const { x, y } of taps) {
      const out = await run(photo, [{ point: [{ x, y }], brushMode: 1, isCompleted: true }], key);
      if (out.width !== photo.width || out.height !== photo.height) throw Error("Mask size differs from the photo");
      masks.push(Uint8Array.from(out.alpha, (v) => (grabSelected(v) ? 1 : 0)));
    }
    return masks;
  };
}
function grabScore(ref, out) {
  const rows = ref.visible.map((truth, i) => regionScores(truth, out[i], ref.width, ref.height, 2));
  return { objects: rows.length, iou: mean(rows.map((r) => r.iou)), boundaryF: mean(rows.map((r) => r.boundaryF)),
    hitRate: mean(rows.map((r) => (r.iou >= 0.75 ? 1 : 0))), minIou: Math.min(...rows.map((r) => r.iou)) };
}

// --- Whiteboard ----------------------------------------------------------------------------
const BOARD_W = 800, BOARD_H = 560;
function boardContent(L) {
  const g = canvas(BOARD_W, BOARD_H);
  g.fillStyle = "#f8f8f4";
  g.fillRect(0, 0, BOARD_W, BOARD_H);
  g.lineCap = g.lineJoin = "round";
  for (const l of L.lines) {
    g.fillStyle = l.color;
    g.font = "bold 40px 'Comic Sans MS', 'Marker Felt', sans-serif";
    g.fillText(l.text, l.x * BOARD_W, l.y * BOARD_H + 30);
  }
  g.strokeStyle = "#1b2a6b";
  g.lineWidth = 5;
  g.strokeRect(BOARD_W * 0.62, BOARD_H * 0.62, BOARD_W * 0.28, BOARD_H * 0.25);
  g.beginPath();
  g.moveTo(BOARD_W * 0.5, BOARD_H * 0.74);
  g.lineTo(BOARD_W * 0.6, BOARD_H * 0.74);
  g.moveTo(BOARD_W * 0.57, BOARD_H * 0.71);
  g.lineTo(BOARD_W * 0.6, BOARD_H * 0.74);
  g.lineTo(BOARD_W * 0.57, BOARD_H * 0.77);
  g.stroke();
  return g;
}
// Marker ink is darker than this; the board is near white and its frame mid grey.
const INK = 120;
const inkMask = (rgba) => Uint8Array.from({ length: rgba.length / 4 }, (_, i) => (luma(rgba, 4 * i) < INK ? 1 : 0));
// The frame (the board grown by 2 to 3% in its own coordinates), then the content through the
// homography, sampled per photo pixel.
function board(g, L, content, Hb, inv, W, H) {
  g.fillStyle = "#a3a9ae";
  g.beginPath();
  for (const [u, v] of [[-0.02, -0.03], [1.02, -0.03], [1.02, 1.03], [-0.02, 1.03]]) g.lineTo(...project(Hb, u, v));
  g.fill();
  const img = g.getImageData(0, 0, W, H), src = rgbaOf(content);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const [u, v] = project(inv, x + 0.5, y + 0.5);
      if (u < 0 || v < 0 || u >= 1 || v >= 1) continue;
      const sx = Math.min(BOARD_W - 1, Math.floor(u * BOARD_W)), sy = Math.min(BOARD_H - 1, Math.floor(v * BOARD_H));
      img.data.set(src.subarray(4 * (sy * BOARD_W + sx), 4 * (sy * BOARD_W + sx) + 4), 4 * (y * W + x));
    }
  g.putImageData(img, 0, 0);
}
function boardCase(name, seed, opts) {
  const { width: W, height: H } = opts, L = boardLayout(seed, opts), content = boardContent(L);
  const g = canvas(W, H), r = rng(seed);
  g.fillStyle = opts.clutter ? "#b7a88f" : "#c4beb2";
  g.fillRect(0, 0, W, H);
  if (opts.clutter) {
    // A shelf line and a door frame on the wall, near the board edges.
    g.fillStyle = "#6f5a44";
    g.fillRect(0, H * (0.04 + r() * 0.03), W, 7);
    g.fillRect(W * (0.03 + r() * 0.03), 0, 9, H);
  }
  const unit = [[0, 0], [1, 0], [1, 1], [0, 1]], Hb = homography(unit, L.corners);
  board(g, L, content, Hb, homography(L.corners, unit), W, H);
  // The same board alone, without shadow, grain or clutter: straightened through the corners
  // the app finds, it is the reference for what Soften shadows should give.
  const plain = canvas(W, H);
  plain.fillStyle = "#c4beb2";
  plain.fillRect(0, 0, W, H);
  board(plain, L, content, Hb, homography(L.corners, unit), W, H);
  if (opts.clutter) {
    // Sticky notes over the board edges and markers on the tray.
    for (let k = 0; k < 4; k++) {
      const [u, v] = [[0.02 + r() * 0.1, 0.3 + r() * 0.4], [0.88 + r() * 0.1, 0.2 + r() * 0.5], [0.3 + r() * 0.4, 0.02 + r() * 0.06], [0.2 + r() * 0.6, 0.93 + r() * 0.05]][k];
      const [x, y] = project(Hb, u, v);
      g.fillStyle = ["#f6e05e", "#f6a5c0", "#9be29b", "#f6e05e"][k];
      g.fillRect(x - 22, y - 22, 44, 44);
    }
    g.fillStyle = "#222";
    const [tx, ty] = project(Hb, 0.4, 1.05);
    g.fillRect(tx, ty, 60, 8);
  }
  // Shadow: a smooth darkening across the photo in one direction.
  const shade = g.getImageData(0, 0, W, H), { strength, angle } = L.shadow, ca = Math.cos(angle), sa = Math.sin(angle);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const t = 0.5 + ((x / W - 0.5) * ca + (y / H - 0.5) * sa), f = 1 - strength * Math.max(0, Math.min(1, t)) ** 1.5;
      for (let k = 0; k < 3; k++) shade.data[4 * (y * W + x) + k] *= f;
    }
  g.putImageData(shade, 0, 0);
  grain(g, seed, 6);
  return { name, seed, input: g.canvas, reference: { width: W, height: H, corners: L.corners, plain: plain.canvas } };
}
// The panel's board(): M-LSD in the app's worker, its corner picker, then Straighten with
// Soften shadows.
function boardReader(run) {
  return async (photo) => {
    const pts = corners(await run(photo)), out = document.createElement("canvas");
    rectify(photo, pts, out, true);
    return { pts, width: out.width, height: out.height, rgba: rgbaOf(out.getContext("2d")) };
  };
}
function boardScore(ref, out, photo) {
  const { width: W, height: H } = ref, found = out.pts.map(([x, y]) => [x * (W - 1), y * (H - 1)]);
  const error = cornerError(found, ref.corners);
  // The plain board straightened through the same corners: the ink and paper the finish should
  // keep, aligned with the output whatever the corners.
  const plain = document.createElement("canvas");
  rectify(ref.plain, out.pts, plain, false);
  const truth = rgbaOf(plain.getContext("2d")), ink = inkMask(truth), got = inkMask(out.rgba);
  const lines = lineScores(ink, got, out.width, out.height, 2);
  // Paper: board surface away from ink, frame and wall.
  const near = dilate(ink, out.width, out.height, 3);
  const paper = near.map((v, i) => (!v && luma(truth, 4 * i) > 230 ? 1 : 0));
  const raw = document.createElement("canvas");
  rectify(photo, out.pts, raw, false);
  return { cornerMeanPx: error.meanPx, cornerMaxPx: error.maxPx, defaultCorners: out.pts.filter((p) => p.every(insetCorner)).length,
    inkF: lines.f, inkPrecision: lines.precision, inkRecall: lines.recall,
    paperSpread: lumaSpread(out.rgba, paper), paperSpreadRaw: lumaSpread(rgbaOf(raw.getContext("2d")), paper) };
}

// --- Takes ---------------------------------------------------------------------------------
// A hand built on the recognizer's own landmark layout (wrist, then four joints per digit): each
// bone a tapered limb lit from the upper left, the palm filled under them. Gesture Recognizer
// finds this hand where it finds no flat or boxy drawing. pose "thumb" holds the thumb up;
// "fist" folds it across the fingers.
const THUMB_UP = [[0, 160], [-35, 120], [-60, 60], [-62, 0], [-60, -55], [-30, 40], [10, 30], [35, 45], [20, 62],
  [-25, 70], [15, 62], [38, 78], [22, 94], [-22, 100], [14, 94], [36, 108], [20, 122], [-18, 128], [10, 122], [28, 134], [14, 146]];
const FIST = THUMB_UP.map((p, i) => ([[-35, 120], [-45, 85], [-20, 60], [5, 55]][i - 1] ?? p));
const BONES = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [0, 17], [17, 18], [18, 19], [19, 20]];
function limb(g, x0, y0, x1, y1, r0, r1, tone) {
  const len = Math.hypot(x1 - x0, y1 - y0), nx = -(y1 - y0) / len, ny = (x1 - x0) / len, side = Math.atan2(ny, nx);
  const grad = g.createLinearGradient(x0 + nx * r0, y0 + ny * r0, x0 - nx * r0, y0 - ny * r0);
  [[0, tone.dark], [0.35, tone.mid], [0.7, tone.light], [1, tone.mid]].forEach(([at, c]) => grad.addColorStop(at, c));
  g.fillStyle = grad;
  g.beginPath();
  g.moveTo(x0 + nx * r0, y0 + ny * r0);
  g.lineTo(x1 + nx * r1, y1 + ny * r1);
  g.arc(x1, y1, r1, side, side + Math.PI, true);
  g.lineTo(x0 - nx * r0, y0 - ny * r0);
  g.arc(x0, y0, r0, side + Math.PI, side + 2 * Math.PI, true);
  g.closePath();
  g.fill();
  g.strokeStyle = "rgba(90,45,25,0.35)";
  g.lineWidth = 1.2;
  g.stroke();
}
function hand(g, cx, cy, s, pose, tone, rot = 0) {
  const P = pose === "thumb" ? THUMB_UP : FIST;
  g.save();
  g.translate(cx, cy);
  g.rotate(rot);
  g.scale(s, s);
  limb(g, 0, 160, 5, 320, 40, 44, tone);
  const grad = g.createLinearGradient(-60, 0, 60, 0);
  [[0, tone.mid], [0.5, tone.light], [1, tone.dark]].forEach(([at, c]) => grad.addColorStop(at, c));
  g.fillStyle = grad;
  g.beginPath();
  [0, 1, 5, 9, 13, 17].forEach((i, k) => (k ? g.lineTo(...P[i]) : g.moveTo(...P[i])));
  g.closePath();
  g.fill();
  const palm = g.createRadialGradient(-22, 72, 2, -5, 95, 68);
  [[0, tone.light], [0.6, tone.mid], [1, tone.dark]].forEach(([at, c]) => palm.addColorStop(at, c));
  g.fillStyle = palm;
  g.beginPath();
  g.ellipse(-5, 95, 48, 62, 0, 0, Math.PI * 2);
  g.fill();
  for (const [a, b] of BONES) {
    const r = a <= 4 && b <= 4 ? 19 : a === 0 || b === 0 ? 26 : 15;
    limb(g, ...P[a], ...P[b], r, r * 0.92, tone);
  }
  if (pose === "thumb") {
    g.fillStyle = tone.nail;
    g.beginPath();
    g.ellipse(-56, -48, 8, 12, 0, 0, Math.PI * 2);
    g.fill();
  }
  g.restore();
}
const TONES = [{ light: "#b98262", mid: "#8d5a3f", dark: "#5b3323", nail: "#d8b4a0" },
  { light: "#c4906c", mid: "#9a6446", dark: "#653a26", nail: "#dcbaa6" }];
// The recorded frames: a hand held up in front of a plain wall (or a room with opts.room), with a
// little sway, tilt and grain per frame. The hard tier shows fists between the takes and tilts
// the hand more.
function takesCase(name, seed, opts) {
  const S = takeSchedule(seed, opts), W = 512, H = 288, r = rng(seed), frames = [];
  const tone = TONES[Math.floor(r() * TONES.length)], at = (list, t) => list.some(([a, b]) => t >= a && t <= b);
  for (let t = 0; t < S.duration; t += TAKE_STEP) {
    const g = canvas(W, H);
    if (opts.room) {
      g.fillStyle = "#7d8f99";
      g.fillRect(0, 0, W, H);
      g.fillStyle = "#5b6b74";
      g.fillRect(0, H * 0.72, W, H * 0.28);
    } else {
      g.fillStyle = "#f4f4f2";
      g.fillRect(0, 0, W, H);
    }
    const pose = at(S.markers, t) ? "thumb" : at(S.decoys, t) ? "fist" : null;
    if (pose) hand(g, W * 0.6 + Math.sin(t * 1.7) * 6, H * 0.42 + Math.cos(t * 1.3) * 4, opts.scale, pose, tone, Math.sin(t * 2.3) * (opts.tilt ?? 0.05));
    grain(g, seed + Math.round(t * 4), 6);
    frames.push(g.canvas);
  }
  return { name, seed, input: frames, reference: { takes: trueTakes(S), duration: S.duration, markers: S.markers } };
}
// Thumb_Up scores as the recognizer gives them for a real held thumbs-up, with misses and
// stray frames in the noisy tier (image-metrics.mjs thumbScores).
function scoresCase(name, seed, opts) {
  const { schedule, scores } = thumbScores(seed, { ...opts, step: TAKE_STEP });
  return { name, seed, input: scores, reference: { takes: trueTakes(schedule), duration: schedule.duration, markers: schedule.markers } };
}
// The panel's takes() after the recognizer: its marker rule and cut into takes.
const takeRules = () => async (scores) => {
  const markers = [];
  scores.forEach((score, i) => addMarker(markers, i * TAKE_STEP, score));
  return { ranges: takeRanges(markers), scores };
};
// The panel's takes(): one frame every TAKE_STEP seconds through the app's worker, its marker
// rule and its cut into takes.
function takeFinder(run) {
  return async (frames) => {
    const markers = [], scores = [];
    for (const [i, frame] of frames.entries()) {
      const score = await run(frame);
      scores.push(score);
      addMarker(markers, i * TAKE_STEP, score);
    }
    return { ranges: takeRanges(markers), scores };
  };
}
function takesScore(ref, out) {
  const s = takeScores(ref.takes, out.ranges);
  // Frames: a thumbs-up frame should score from the panel's cut-off, others below it.
  let tp = 0, fp = 0, fn = 0;
  out.scores.forEach((v, i) => {
    const t = i * TAKE_STEP, thumb = ref.markers.some(([a, b]) => t >= a && t <= b), hit = v >= THUMB_SCORE;
    if (thumb && hit) tp++;
    else if (hit) fp++;
    else if (thumb) fn++;
  });
  return { ...s, frameRecall: tp + fn ? tp / (tp + fn) : 1, framePrecision: tp + fp ? tp / (tp + fp) : 1 };
}

// --- Dumpling ------------------------------------------------------------------------------
// A drawn face with a known expression: eyes open or shut (each), smile and open mouth.
export const FACES = [
  { eyes: [0, 0], smile: 0, open: 0 }, { eyes: [1, 1], smile: 0, open: 0 }, { eyes: [0, 1], smile: 0, open: 0 },
  { eyes: [1, 0], smile: 0, open: 0 }, { eyes: [0, 0], smile: 1, open: 0 }, { eyes: [0, 0], smile: 0, open: 1 },
  { eyes: [1, 1], smile: 1, open: 0 }, { eyes: [1, 1], smile: 0, open: 1 },
];
function face(v, { size, scale, tone, bg, angle, dim }) {
  const g = canvas(size, size), k = (size / 480) * scale;
  g.fillStyle = bg;
  g.fillRect(0, 0, size, size);
  const oval = (x, y, w, h, color) => { g.fillStyle = color; g.beginPath(); g.ellipse(x, y, w, h, 0, 0, Math.PI * 2); g.fill(); };
  g.save();
  g.translate(size / 2, size / 2 + 10 * k);
  g.rotate(angle);
  g.scale(k, k);
  g.translate(-200, -202);
  // An open mouth drops the chin, so the face is longer.
  const drop = v.open ? 30 : 0;
  oval(200, 300 + drop, 70, 90, tone[1]);
  oval(200, 173, 128, 152, "#3a2114");
  const skin = g.createRadialGradient(185, 180, 20, 200, 205 + drop / 2, 150 + drop / 2);
  skin.addColorStop(0, tone[0]);
  skin.addColorStop(1, tone[1]);
  g.fillStyle = skin;
  g.beginPath();
  g.ellipse(200, 205 + drop / 2, 106, 138 + drop / 2, 0, 0, Math.PI * 2);
  g.fill();
  // eyes[0] is the person's right eye, on the image's left.
  for (const [i, x] of [[0, 155], [1, 245]]) {
    g.strokeStyle = "#4a2a18";
    g.lineWidth = 7;
    g.lineCap = "round";
    g.beginPath();
    g.moveTo(x - 30, 152);
    g.quadraticCurveTo(x, 140, x + 30, 152);
    g.stroke();
    if (v.eyes[i]) {
      oval(x, 182, 24, 11, tone[2]);
      g.strokeStyle = "#3a2416";
      g.lineWidth = 3.5;
      g.beginPath();
      g.moveTo(x - 23, 182);
      g.quadraticCurveTo(x, 192, x + 23, 182);
      g.stroke();
    } else {
      oval(x, 182, 24, 11, "#ffffff");
      oval(x, 182, 10, 10, "#5a3a22");
      oval(x, 182, 5, 5, "#111");
      oval(x - 3, 179, 2.5, 2.5, "#fff");
    }
  }
  g.strokeStyle = "#b9805e";
  g.lineWidth = 3;
  g.beginPath();
  g.moveTo(200, 190);
  g.quadraticCurveTo(190, 228, 196, 236);
  g.stroke();
  const w = 34 + v.smile * 14, cy = 272;
  if (v.open) {
    // Lips apart over a dark mouth: a drawn mouth the landmarker reads as open (jawOpen about
    // 0.3, against 0.05 for a dark oval without lips).
    const gap = 40;
    oval(200, cy + gap / 2, w, 6 + gap / 2, "#4a1512");
    g.fillStyle = "#c0554a";
    g.beginPath();
    g.moveTo(200 - w, cy);
    g.quadraticCurveTo(200 - w / 2, cy - 12, 200, cy - 6);
    g.quadraticCurveTo(200 + w / 2, cy - 12, 200 + w, cy);
    g.quadraticCurveTo(200, cy - 2, 200 - w, cy);
    g.fill();
    g.beginPath();
    g.moveTo(200 - w, cy + gap);
    g.quadraticCurveTo(200, cy + gap + 16, 200 + w, cy + gap);
    g.quadraticCurveTo(200, cy + gap + 3, 200 - w, cy + gap);
    g.fill();
    g.fillStyle = "#fff";
    g.fillRect(200 - w * 0.6, cy - 3, w * 1.2, 6);
  } else {
    g.strokeStyle = "#b65b49";
    g.lineWidth = 9;
    g.lineCap = "round";
    g.beginPath();
    g.moveTo(200 - w, cy - v.smile * 14);
    g.quadraticCurveTo(200, cy + v.smile * 22, 200 + w, cy - v.smile * 14);
    g.stroke();
  }
  g.restore();
  if (dim) {
    // Dim, warm room light from one side.
    const light = g.createLinearGradient(0, 0, size, 0);
    light.addColorStop(0, "rgba(20,10,0," + dim * 0.4 + ")");
    light.addColorStop(1, "rgba(20,10,0," + dim + ")");
    g.fillStyle = light;
    g.fillRect(0, 0, size, size);
  }
  return g.canvas;
}
const FACE_TONES = [["#f6d2b4", "#d39a74", "#e2b190"], ["#c99272", "#8d5a3f", "#a8735a"], ["#f9dcc6", "#e0ad8c", "#ecc0a2"]];
function dumplingCase(name, seed, opts, faces = FACES) {
  const r = rng(seed);
  const images = faces.map((v) => face(v, { ...opts, tone: FACE_TONES[Math.floor(r() * 3)], angle: (r() - 0.5) * 2 * opts.tilt }));
  return { name, seed, input: images, reference: faces };
}
// The panel's expressions(): the pinned Face Landmarker, each image read at up to FACE_SIDE px,
// then the expression the drawing copies.
async function landmarks() {
  const { FilesetResolver, FaceLandmarker } = await import(LANDMARKER.runtime + "vision_bundle.mjs");
  const wasm = await FilesetResolver.forVisionTasks(LANDMARKER.runtime + "wasm");
  const bytes = new Uint8Array(await (await fetch(LANDMARKER.model)).arrayBuffer());
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).toHex();
  if (hash !== LANDMARKER.sha256 || bytes.length !== LANDMARKER.bytes) throw Error("Face Landmarker hash mismatch");
  const model = await FaceLandmarker.createFromOptions(wasm, { baseOptions: { modelAssetBuffer: bytes }, ...LANDMARKER.options });
  return async (images) => images.map((src) => {
    const c = Object.assign(document.createElement("canvas"), faceSize(src.width, src.height));
    c.getContext("2d").drawImage(src, 0, 0, c.width, c.height);
    const scores = model.detect(c).faceBlendshapes[0]?.categories;
    return scores ? expression(blendshapes(scores)) : null;
  });
}
// Field accuracy of what the drawing copies: each eye open or shut (the panel's own 0.5 cut),
// smiling or not, mouth open or not. A smile counts from 0.5 and an open mouth from 0.2, where
// the dumpling's mouth is visibly wider or 13 px open. Measured on these drawings: smile 0.92 to
// 0.95 against at most 0.37 without; jawOpen 0.29 to 0.31 open against at most 0.05 shut.
export const SMILE_SHOWN = 0.5, OPEN_SHOWN = 0.2;
function dumplingScore(ref, out) {
  let fields = 0, right = 0, eyes = 0, eyesRight = 0, mouth = 0, mouthRight = 0, found = 0;
  ref.forEach((v, i) => {
    const e = out[i];
    if (e) found++;
    const got = e ? { eyes: e.blink.map((b) => (b > EYE_CLOSED ? 1 : 0)), smile: e.smile >= SMILE_SHOWN ? 1 : 0, open: e.jaw >= OPEN_SHOWN ? 1 : 0 }
      : { eyes: [null, null], smile: null, open: null };
    for (const k of [0, 1]) { eyes++; fields++; if (got.eyes[k] === v.eyes[k]) { eyesRight++; right++; } }
    for (const key of ["smile", "open"]) { mouth++; fields++; if (got[key] === v[key]) { mouthRight++; right++; } }
  });
  return { faces: ref.length, found: found / ref.length, fieldAccuracy: right / fields, eyeAccuracy: eyesRight / eyes, mouthAccuracy: mouthRight / mouth };
}

// --- Registration --------------------------------------------------------------------------
export async function imageFixtures(task) {
  if (task === "erase") return [
    eraseCase("small-plain", 101, { width: 640, height: 480, size: 70, busy: false }),
    eraseCase("large-busy", 103, { width: 640, height: 480, size: 170, busy: true }),
  ];
  if (task === "product-photos") return [
    productCase("bottle", 111, { width: 800, height: 600, pale: false }),
    productCase("pale-on-white", 113, { width: 800, height: 600, pale: true }),
  ];
  if (task === "attention") return [
    attentionCase("one-focal", 121, { width: 640, height: 480, count: 6, rivals: 0 }),
    attentionCase("competing", 123, { width: 640, height: 480, count: 6, rivals: 4 }),
  ];
  if (task === "grab") return [
    grabCase("separate", 131, { width: 640, height: 480, count: 4, touching: false, thin: false, busy: false }),
    grabCase("touching-thin", 133, { width: 640, height: 480, count: 4, touching: true, thin: true, busy: true }),
  ];
  if (task === "whiteboard") return [
    boardCase("mild", 141, { width: 640, height: 480, tilt: 0.04, shadow: 0.3, clutter: false }),
    boardCase("steep-cluttered", 143, { width: 640, height: 480, tilt: 0.1, shadow: 0.5, clutter: true }),
  ];
  if (task === "takes") return [
    scoresCase("clear", 151, { takes: 4 }),
    scoresCase("noisy", 153, { takes: 5, dropout: 0.1, spikes: 1, edge: true }),
  ];
  if (task === "takes-camera") return [
    takesCase("drawn-hand", 151, { takes: 3, decoys: 0, scale: 1.05, room: false }),
    takesCase("fists-tilted", 153, { takes: 4, decoys: 3, scale: 1.05, room: false, tilt: 0.3 }),
  ];
  if (task === "dumpling") return [
    dumplingCase("front", 161, { size: 480, scale: 1, bg: "#a7bdc8", tilt: 0, dim: 0 }),
    // Held out: twelve new faces (heldOutFaces), small, dim and tilted.
    dumplingCase("held-out", 167, { size: 640, scale: 0.45, bg: "#6f7f88", tilt: 0.35, dim: 0.55 }, heldOutFaces(167, 12)),
  ];
  return null;
}

// The adapters. appWorker runs the app's compact and cutout worker programs (models.mjs).
export async function loadImage(id, appWorker) {
  if (id === "migan") return eraser(appWorker("erase"));
  if (id === "ormbg-square") return productPhotos(appWorker("cutout"));
  if (id === "unisal") { const run = visualRun("attention"); return async (images) => { const out = []; for (const i of images) out.push(await run(i)); return out; }; }
  if (id === "edgetam") return grabber(visualRun("grab"));
  if (id === "mlsd") return boardReader(visualRun("whiteboard"));
  if (id === "gesture") return takeFinder(visualRun("takes"));
  if (id === "take-rules") return takeRules();
  if (id === "face-landmarker") return landmarks();
  return null;
}

export function imageScore(task, reference, out, input) {
  if (task === "erase") return eraseScore(reference, out);
  if (task === "product-photos") return productScore(reference, out);
  if (task === "attention") return attentionScore(reference, out);
  if (task === "grab") return grabScore(reference, out);
  if (task === "whiteboard") return boardScore(reference, out, input);
  if (task === "takes" || task === "takes-camera") return takesScore(reference, out);
  if (task === "dumpling") return dumplingScore(reference, out);
  return null;
}
