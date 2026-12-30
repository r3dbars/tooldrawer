// The vertical picture, drawn on a small software canvas so the tests see pixels
// and not just calls. Reading and saving run on real MP4 files with stand-in codecs,
// so what a real encoder makes of the settings is not covered here.
import test from "node:test";
import assert from "node:assert/strict";
import {
  AudioSample, BufferTarget, CustomAudioDecoder, CustomAudioEncoder, CustomVideoDecoder, CustomVideoEncoder, EncodedAudioPacketSource, EncodedPacket,
  BlobSource, EncodedVideoPacketSource, Input, MP4, Mp4OutputFormat, Output, VideoSample, registerDecoder, registerEncoder,
} from "mediabunny";
import { MAX_REFRAME_MINUTES, canReframeVideo, handheld, previewLead } from "../src/tools/reframe-video/support.js";
import { drawerRecovery } from "../src/tools/studio-recovery.js";
import { createScratch, drawRegion, guideTransform, paintFrame, paintGuide } from "../src/tools/reframe-video/compositor.js";
import { createReframePlayer, faceAt, frameTime, pickLabel, placeName } from "../src/tools/reframe-video/player.js";
import {
  cellStats, checkSaved, fineness, joinRanges, openVideo, outputSize, readAudioPcm, readFaceCrops, readPass1, savedRate, ticker,
} from "../src/tools/reframe-video/media.js";

// ---- A canvas ----
const colorOf = style => style[0] === "#" ? [1, 3, 5].map(i => parseInt(style.slice(i, i + 2), 16)).concat(1) : [...style.match(/[\d.]+/g).map(Number), 1].slice(0, 4);
class Canvas {
  constructor(width, height) {
    Object.assign(this, { width, height, data: new Uint8ClampedArray(width * height * 4), clips: [], box: null, calls: [], fills: [], labels: [], strokes: [] });
  }
  getContext() { return this; }
  get canvas() { return this; }
  addEventListener(type, fn) { ((this.heard ??= {})[type] ??= []).push(fn); }
  dispatch(type) { for (const fn of this.heard?.[type] ?? []) fn({ type }); }
  save() { this.clips.push(this.box); }
  restore() { this.box = this.clips.pop(); }
  beginPath() {}
  rect(x, y, w, h) { this.pending = { x, y, w, h }; }
  clip() { this.box = this.pending; }
  setLineDash(dash) { this.dash = dash; }
  strokeRect(x, y, w, h) { this.strokes.push({ x, y, w, h, color: this.strokeStyle, dashed: this.dash.length > 0, width: this.lineWidth }); }
  measureText(text) { return { width: text.length * 7 }; }
  fillText(text, x, y) { this.labels.push({ text, x, y, color: this.fillStyle }); }
  paint(x, y, w, h, color) {
    const c = this.box ?? { x: 0, y: 0, w: this.width, h: this.height };
    const py0 = Math.max(0, Math.ceil(Math.max(y, c.y) - 0.5));
    const py1 = Math.min(this.height, Math.ceil(Math.min(y + h, c.y + c.h) - 0.5));
    const px0 = Math.max(0, Math.ceil(Math.max(x, c.x) - 0.5));
    const px1 = Math.min(this.width, Math.ceil(Math.min(x + w, c.x + c.w) - 0.5));
    const data = this.data, width = this.width;
    for (let py = py0; py < py1; py++) {
      const v = (py + 0.5 - y) / h;
      let i = (py * width + px0) * 4;
      for (let px = px0; px < px1; px++, i += 4) {
        const col = color((px + 0.5 - x) / w, v);
        const a = col.length > 3 && col[3] !== undefined ? col[3] : 1;
        if (a === 1) { data[i] = col[0]; data[i + 1] = col[1]; data[i + 2] = col[2]; }
        else { const ia = 1 - a; data[i] = col[0] * a + data[i] * ia; data[i + 1] = col[1] * a + data[i + 1] * ia; data[i + 2] = col[2] * a + data[i + 2] * ia; }
        data[i + 3] = 255;
      }
    }
  }
  fillRect(x, y, w, h) {
    this.fills.push({ x, y, w, h, color: this.fillStyle });
    const color = colorOf(this.fillStyle);
    if (this.paint !== Canvas.prototype.paint) return this.paint(x, y, w, h, () => color);
    const [r, g, b, a = 1] = color;
    const c = this.box ?? { x: 0, y: 0, w: this.width, h: this.height };
    const py0 = Math.max(0, Math.ceil(Math.max(y, c.y) - 0.5));
    const py1 = Math.min(this.height, Math.ceil(Math.min(y + h, c.y + c.h) - 0.5));
    const px0 = Math.max(0, Math.ceil(Math.max(x, c.x) - 0.5));
    const px1 = Math.min(this.width, Math.ceil(Math.min(x + w, c.x + c.w) - 0.5));
    const data = this.data, width = this.width, ia = 1 - a, ra = r * a, ga = g * a, ba = b * a;
    for (let py = py0; py < py1; py++) {
      let i = (py * width + px0) * 4;
      if (a === 1) {
        for (let px = px0; px < px1; px++, i += 4) { data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255; }
      } else {
        for (let px = px0; px < px1; px++, i += 4) { data[i] = ra + data[i] * ia; data[i + 1] = ga + data[i + 1] * ia; data[i + 2] = ba + data[i + 2] * ia; data[i + 3] = 255; }
      }
    }
  }
  drawImage(source, ...at) {
    this.calls.push(at);
    assert.equal(at.length, 4, "never draw with a source box");
    if (this.paint === Canvas.prototype.paint) {
      if (source.color === ramp || source.rampBlue !== undefined) {
        const [x, y, w, h] = at, blue = source.rampBlue ?? 0;
        const c = this.box ?? { x: 0, y: 0, w: this.width, h: this.height };
        const py0 = Math.max(0, Math.ceil(Math.max(y, c.y) - 0.5));
        const py1 = Math.min(this.height, Math.ceil(Math.min(y + h, c.y + c.h) - 0.5));
        const px0 = Math.max(0, Math.ceil(Math.max(x, c.x) - 0.5));
        const px1 = Math.min(this.width, Math.ceil(Math.min(x + w, c.x + c.w) - 0.5));
        const data = this.data, width = this.width;
        for (let py = py0; py < py1; py++) {
          const g = ((py + 0.5 - y) / h) * 255;
          let i = (py * width + px0) * 4;
          for (let px = px0; px < px1; px++, i += 4) {
            data[i] = ((px + 0.5 - x) / w) * 255;
            data[i + 1] = g;
            data[i + 2] = blue;
            data[i + 3] = 255;
          }
        }
        return;
      }
      if (source instanceof Canvas && source.color === Canvas.prototype.color && source.at === Canvas.prototype.at && source.width > 0 && source.height > 0) {
        const [x, y, w, h] = at;
        const c = this.box ?? { x: 0, y: 0, w: this.width, h: this.height };
        const py0 = Math.max(0, Math.ceil(Math.max(y, c.y) - 0.5));
        const py1 = Math.min(this.height, Math.ceil(Math.min(y + h, c.y + c.h) - 0.5));
        const px0 = Math.max(0, Math.ceil(Math.max(x, c.x) - 0.5));
        const px1 = Math.min(this.width, Math.ceil(Math.min(x + w, c.x + c.w) - 0.5));
        const data = this.data, width = this.width, sdata = source.data, sw = source.width, sh = source.height, sw1 = sw - 1, sh1 = sh - 1;
        for (let py = py0; py < py1; py++) {
          const srow = Math.min(sh1, Math.floor(((py + 0.5 - y) / h) * sh)) * sw;
          let i = (py * width + px0) * 4;
          for (let px = px0; px < px1; px++, i += 4) {
            const si = (srow + Math.min(sw1, Math.floor(((px + 0.5 - x) / w) * sw))) * 4;
            data[i] = sdata[si];
            data[i + 1] = sdata[si + 1];
            data[i + 2] = sdata[si + 2];
            data[i + 3] = 255;
          }
        }
        return;
      }
    }
    this.paint(...at, (u, v) => source.color(u, v));
  }
  color(u, v) { return this.at(Math.min(this.width - 1, Math.floor(u * this.width)), Math.min(this.height - 1, Math.floor(v * this.height))); }
  at(x, y) { return [...this.data.subarray((y * this.width + x) * 4, (y * this.width + x) * 4 + 3)]; }
  getImageData(x, y, w, h) {
    const data = new Uint8ClampedArray(w * h * 4);
    for (let row = 0; row < h; row++) data.set(this.data.subarray(((y + row) * this.width + x) * 4, ((y + row) * this.width + x + w) * 4), row * w * 4);
    return { data };
  }
}
globalThis.OffscreenCanvas = Canvas;
const near = (actual, expected, slack, what) => [actual].flat().forEach((v, i) => assert.ok(Math.abs(v - [expected].flat()[i]) <= slack, `${what}: ${actual} is not within ${slack} of ${expected}`));

// Red is how far across the source a pixel came from, green how far down.
const W = 1920, H = 1080, ramp = (u, v) => [u * 255, v * 255, 0];
const element = { color: ramp, videoWidth: W, videoHeight: H };
const sample = { displayWidth: W, displayHeight: H, draw: (ctx, ...at) => ctx.drawImage({ color: ramp }, ...at) };
const from = (x, y) => [x / W * 255, y / H * 255];
const crop = (x, y, w, h, dst) => ({ kind: "crop", src: { x, y, w, h }, dst });
const cam = (layout, views, more) => ({ layout, width: W, height: H, outW: 1080, outH: 1920, views, ...more });
const tall = { x: 0, y: 0, w: 1080, h: 1920 };
const LAYOUTS = {
  single: cam("single", [crop(1056.25, 0, 607.5, 1080, tall)]),
  split: cam("split", [crop(100, 40, 1000, 887, { x: 0, y: 0, w: 1080, h: 958 }), crop(900, 100, 1000, 887, { x: 0, y: 962, w: 1080, h: 958 })], { divider: 4 }),
  fit: cam("fit", [{ kind: "contain", src: { x: 0, y: 0, w: W, h: H }, dst: tall }], { backdrop: "blur" }),
  slides: cam("slides", [{ kind: "contain", src: { x: 0, y: 0, w: W, h: H }, dst: { x: 0, y: 0, w: 1080, h: 1248 } }, crop(1500, 800, 400, 249, { x: 0, y: 1248, w: 1080, h: 672 })], { backdrop: "blur" }),
  whole: { ...cam("whole", [crop(0, 0, 1080, 1920, tall)]), width: 1080, height: 1920 },
};
const paint = (plan, w, h, source = sample) => {
  const ctx = new Canvas(w, h);
  paintFrame(ctx, source, plan, w, h, createScratch());
  return ctx;
};

test("only what the file needs is asked of the browser", () => {
  const all = { VideoDecoder: class {}, VideoEncoder: class {}, OffscreenCanvas: class {} };
  assert.equal(canReframeVideo(all), true, "no sound codec is needed");
  for (const name of Object.keys(all)) assert.equal(canReframeVideo({ ...all, [name]: undefined }), false, name);
  assert.equal(MAX_REFRAME_MINUTES, 30);
});

test("a tablet is told from the computer it says it is", () => {
  const n = (agent, maxTouchPoints) => ({ userAgent: `Mozilla/5.0 (${agent}) AppleWebKit/537.36`, maxTouchPoints });
  for (const [agent, touch] of [["iPhone; CPU iPhone OS 26_0 like Mac OS X", 5], ["iPad; CPU OS 26_0 like Mac OS X", 5], ["Linux; Android 15; Pixel Tablet", 5], ["Macintosh; Intel Mac OS X 10_15_7", 5], ["X11; Linux x86_64", 10]])
    assert.equal(handheld(n(agent, touch)), true, agent);
  // A trackpad is no touch screen, and a Windows laptop often has one of each.
  for (const [agent, touch] of [["Macintosh; Intel Mac OS X 10_15_7", 0], ["Macintosh; Intel Mac OS X 10_15_7", undefined], ["X11; Linux x86_64", 0], ["X11; CrOS x86_64 14541.0.0", 10], ["Windows NT 10.0; Win64; x64", 10]])
    assert.equal(handheld(n(agent, touch)), false, agent);
  assert.equal(handheld({}), false);
  assert.equal(handheld(null), false);
});

test("the preview's clock is compared with the file's by where it opens, then by its length", () => {
  // Measured in Chrome 159 with an MP4 whose sound starts at 1.479 s: this length is wrong until the end is read.
  assert.equal(previewLead({ first: 1.479, duration: 6.021 }, 1.479, 6.021), 1.479, "opens late, with a length that hides it");
  assert.equal(previewLead({ duration: 7.5 }, 1.5, 6), 1.5, "counts from the file's zero");
  assert.equal(previewLead({ duration: 6 }, 1.5, 6), 0, "counts from the first picture");
  assert.equal(previewLead({ duration: Infinity }, 1.5, 6), 1.5, "a file with no length written in it");
  assert.deepEqual([previewLead({ duration: NaN }, 1.5, 6), previewLead({ duration: 6.02 }, 0, 6)], [0, 0]);
});

test("a region is the whole picture, scaled and clipped, never a source box", () => {
  for (const source of [element, sample]) {
    const ctx = new Canvas(200, 200), src = { x: 960, y: 270, w: 480, h: 540 }, dst = { x: 20, y: 30, w: 120, h: 135 };
    drawRegion(ctx, source, src, dst, W, H);
    assert.deepEqual(ctx.calls, [[20 - 960 / 4, 30 - 270 / 4, W / 4, H / 4]]);
    // Undoing the scale at the corners of the clip gives back the source box.
    near(ctx.at(20, 30).slice(0, 2), from(960 + 2, 270 + 2), 1, "top left");
    near(ctx.at(139, 164).slice(0, 2), from(1440 - 2, 810 - 2), 1, "bottom right");
    for (const [x, y] of [[19, 30], [20, 29], [140, 164], [139, 165]]) assert.deepEqual(ctx.at(x, y), [0, 0, 0], "nothing outside the clip");
    assert.equal(ctx.clips.length, 0);
    assert.equal(ctx.box, null, "the clip does not leak");
  }
});

test("a crop that reaches past the picture leaves the outside alone", () => {
  const ctx = new Canvas(100, 100);
  ctx.fillStyle = "rgb(110,110,110)";
  ctx.fillRect(0, 0, 100, 100);
  drawRegion(ctx, sample, { x: -100, y: -100, w: 200, h: 200 }, { x: 0, y: 0, w: 100, h: 100 }, W, H);
  assert.deepEqual(ctx.at(49, 49), [110, 110, 110]);
  near(ctx.at(50, 50).slice(0, 2), [0, 0], 1, "the picture starts at its own corner");
});

test("single and whole fill the frame with their crop", () => {
  const single = paint(LAYOUTS.single, 270, 480);
  near(single.at(0, 0).slice(0, 2), from(1056.25, 0), 1.5, "left edge");
  near(single.at(269, 479).slice(0, 2), from(1663.75, 1080), 1.5, "right edge");
  const whole = paint(LAYOUTS.whole, 270, 480);
  near(whole.at(269, 479).slice(0, 2), [255, 255], 1.5, "whole picture");
});

test("split shows both people with a dark line between them", () => {
  const ctx = paint(LAYOUTS.split, 1080, 1920);
  near(ctx.at(0, 0).slice(0, 2), from(100, 40), 1, "top person");
  near(ctx.at(0, 962).slice(0, 2), from(900, 100), 1, "bottom person");
  for (const y of [958, 961]) assert.deepEqual(ctx.at(540, y), [13, 13, 15]);
  assert.notDeepEqual(ctx.at(540, 957), [13, 13, 15]);
  assert.notDeepEqual(ctx.at(540, 962), [13, 13, 15]);
});

test("fit keeps the whole picture over a dimmed backdrop", () => {
  const ctx = paint(LAYOUTS.fit, 540, 960), top = 960 / 2 - 540 * 9 / 32;
  near(ctx.at(0, Math.ceil(top) + 1).slice(0, 2), [0, 0], 3, "top left of the source is in view");
  near(ctx.at(539, Math.floor(960 - top) - 2).slice(0, 2), [255, 255], 3, "and so is the bottom right");
  // The backdrop is the middle of the picture at 60% brightness.
  near(ctx.at(270, 5).slice(0, 2), [127 * 0.6, 0], 6, "backdrop");
  near(ctx.at(270, 954).slice(0, 2), [127 * 0.6, 255 * 0.6], 6, "backdrop");
});

test("slides keep every word above the speaker", () => {
  const ctx = paint(LAYOUTS.slides, 1080, 1920), top = (1248 - 607.5) / 2;
  near(ctx.at(0, Math.ceil(top) + 1).slice(0, 2), [0, 0], 2, "slide left");
  near(ctx.at(1079, Math.floor(1248 - top) - 2).slice(0, 2), [255, 255], 2, "slide right");
  near(ctx.at(540, 10)[0], 127 * 0.6, 6, "backdrop above");
  near(ctx.at(0, 1260).slice(0, 2), from(1500, 804), 2, "speaker");
  for (const y of [1246, 1249]) assert.deepEqual(ctx.at(540, y), [13, 13, 15], "line over the join");
  assert.notDeepEqual(ctx.at(540, 1250), [13, 13, 15]);
});

test("preview and export frame every layout alike, from an element or a decoded frame", () => {
  for (const [name, plan] of Object.entries(LAYOUTS)) {
    const big = paint(plan, 1080, 1920), small = paint(plan, 540, 960, element);
    let worst = 0;
    for (let y = 4; y < 960; y += 7) for (let x = 3; x < 540; x += 11) {
      // A line or an edge may land half a preview pixel away.
      const near = [0, 1, -1].map(d => Math.max(...small.at(x, Math.min(959, Math.max(0, y + d))).map((v, k) => Math.abs(v - big.at(2 * x, 2 * y)[k]))));
      worst = Math.max(worst, Math.min(...near));
    }
    assert.ok(worst <= 3, `${name} differs by ${worst}`);
  }
});

test("the framing guide maps taps to the source and back", () => {
  const wide = guideTransform(W, H, 960, 600);
  assert.deepEqual([wide.x, wide.y, wide.w, wide.h, wide.scale], [0, 30, 960, 540, 0.5]);
  assert.deepEqual(wide.toCanvas({ x: 100, y: 200, w: 300, h: 400 }), { x: 50, y: 130, w: 150, h: 200 });
  assert.deepEqual(wide.toSource(50, 130), { x: 100, y: 200, inside: true });
  assert.equal(wide.toSource(50, 29).inside, false, "the bars are not the picture");
  const boxy = guideTransform(1440, 1080, 960, 540);
  assert.deepEqual([boxy.x, boxy.y, boxy.w, boxy.h], [120, 0, 720, 540]);
});

test("the framing guide dims what is left out and outlines what is kept", () => {
  const ctx = new Canvas(960, 540), faces = [{ trackId: "a", box: { x: 1200, y: 200, w: 200, h: 260 } }, { trackId: "b", box: { x: 300, y: 200, w: 200, h: 260 } }];
  const place = paintGuide(ctx, sample, LAYOUTS.single, faces, 960, 540, { selectedTrackId: "a" });
  assert.equal(place.scale, 0.5);
  near(ctx.at(700, 300).slice(0, 2), from(1401, 601), 1, "inside the crop is untouched");
  near(ctx.at(200, 300).slice(0, 2), from(401, 601).map(v => v * 0.45), 2, "outside is dimmed");
  const gold = ctx.strokes.filter(s => s.color === "#a9b9ff");
  assert.deepEqual(gold.map(s => s.dashed), [false, false], "the chosen face and the crop");
  near(gold[1].x - gold[1].width / 2, 1056.25 / 2, 0.01, "crop border");
  const dark = ctx.strokes.at(-2);
  near(dark.x - dark.width / 2, 1056.25 / 2 - 1, 0.01, "one dark pixel outside the gold");
  assert.equal(ctx.strokes.filter(s => s.color === "#ffffff" && s.dashed).length, 1, "the other face is dashed");
  assert.equal(ctx.labels.length, 0);

  const split = new Canvas(960, 540);
  paintGuide(split, sample, LAYOUTS.split, faces, 960, 540, { selectedTrackIds: ["a", "b"], activePanel: 0 });
  assert.deepEqual(split.labels.map(l => l.text), ["Top", "Bottom"]);
  assert.equal(split.strokes.filter(s => s.color === "#a9b9ff" && !s.dashed).length, 3, "both split faces and the active crop are solid gold");
  near(split.at(500, 200).slice(0, 2), from(1001, 401), 1, "where crops overlap stays bright");
});

class RichCanvas extends Canvas {
  constructor(width, height) {
    super(width, height);
    this.rounded = [];
    this.lines = [];
    this.path = null;
  }
  beginPath() { this.path = null; }
  roundRect(x, y, w, h, r) { this.path = { kind: "roundRect", x, y, w, h, r }; }
  fill() {
    if (this.path?.kind === "roundRect") {
      this.rounded.push({ ...this.path, color: this.fillStyle });
      this.fillRect(this.path.x, this.path.y, this.path.w, this.path.h);
    }
  }
  moveTo(x, y) { this.path = { kind: "line", x1: x, y1: y }; }
  lineTo(x, y) { if (this.path?.kind === "line") Object.assign(this.path, { x2: x, y2: y }); }
  stroke() {
    if (this.path?.kind === "line") {
      this.lines.push({ ...this.path, color: this.strokeStyle, width: this.lineWidth, dashed: this.dash.length > 0 });
    }
  }
}

test("paintGuide draws tactile crop grips, drag hairline, and stays backward compatible", () => {
  const faces = [{ trackId: "a", box: { x: 1200, y: 200, w: 200, h: 260 } }];
  // Backward compatibility: omitting options object entirely works.
  const bare = new Canvas(960, 540);
  const place = paintGuide(bare, sample, LAYOUTS.single, faces, 960, 540);
  assert.equal(place.scale, 0.5);
  assert.equal(bare.labels.length, 0);

  // Active crop gets left and right gold grip pills (both on fallback Canvas and RichCanvas).
  const goldGrips = bare.fills.filter(f => f.color === "#a9b9ff");
  assert.equal(goldGrips.length, 2, "left and right gold grip pills on crop");
  const cropLeft = 1056.25 / 2, cropRight = (1056.25 + 607.5) / 2;
  near(goldGrips[0].x + goldGrips[0].w / 2, cropLeft + (2.5 * 1.5) / 2, 1, "left grip centered on left crop edge");
  near(goldGrips[1].x + goldGrips[1].w / 2, cropRight - (2.5 * 1.5) / 2, 1, "right grip centered on right crop edge");

  // Non-crop view (fit / contain) has no grip pills and no drag hairline even when dragging is true.
  const fit = new RichCanvas(960, 540);
  paintGuide(fit, sample, LAYOUTS.fit, faces, 960, 540, { selectedTrackId: "a", dragging: true });
  assert.equal(fit.rounded.filter(r => r.color === "#a9b9ff").length, 0, "contain view has no crop grips");
  assert.equal(fit.lines.length, 0, "contain view has no drag center hairline");

  // Dragging a crop thickens the gold border and draws a dashed vertical center hairline.
  const rich = new RichCanvas(960, 540);
  paintGuide(rich, sample, LAYOUTS.single, faces, 960, 540, { selectedTrackId: "a", dragging: true });
  const cropStroke = rich.strokes.at(-1);
  assert.equal(cropStroke.color, "#a9b9ff");
  near(cropStroke.width, 3 * (960 / 640), 0.01, "thicker gold border while dragging");
  assert.equal(rich.lines.length, 1, "center hairline drawn while dragging");
  assert.equal(rich.lines[0].color, "rgba(169,185,255,0.45)");
  assert.equal(rich.lines[0].dashed, true);
  near(rich.lines[0].x1, (cropLeft + cropRight) / 2, 0.01, "hairline centered in crop");
  assert.equal(rich.lines[0].x1, rich.lines[0].x2);
  assert.equal(rich.rounded.filter(r => r.color === "#a9b9ff").length, 2, "uses roundRect when available");

  // Software canvas fallback (no moveTo/roundRect) still draws dashed hairline ticks without throwing.
  const fallbackDrag = new Canvas(960, 540);
  paintGuide(fallbackDrag, sample, LAYOUTS.single, faces, 960, 540, { selectedTrackId: "a", dragging: true });
  const ticks = fallbackDrag.fills.filter(f => f.color === "rgba(169,185,255,0.45)");
  assert.ok(ticks.length > 10, "fallback hairline ticks drawn on software canvas");

  // Edge-flush crop clamps its left grip inside the picture.
  const flush = new Canvas(960, 540);
  const edgeCam = cam("single", [crop(0, 0, 607.5, 1080, tall)]);
  paintGuide(flush, sample, edgeCam, faces, 960, 540);
  const edgeGrips = flush.fills.filter(f => f.color === "#a9b9ff");
  assert.equal(edgeGrips.length, 2);
  assert.ok(edgeGrips[0].x >= 0, "left grip stays inside canvas");
});

test("the outline around the whole picture turns with its rounded corners", () => {
  const curves = [];
  class Curved extends RichCanvas {
    stroke() { if (this.path?.kind === "roundRect") curves.push({ ...this.path, color: this.strokeStyle }); else super.stroke(); }
  }
  paintGuide(new Curved(960, 540), sample, LAYOUTS.fit, [], 960, 540, { corner: 24 });
  const line = curves.find(c => c.color === "#a9b9ff");
  near(line.x + line.r, 24, 0.01, "the outer edge of the line follows the corner");
  curves.length = 0;
  paintGuide(new Curved(960, 540), sample, LAYOUTS.single, [], 960, 540, { corner: 24 });
  assert.equal(curves.length, 0, "a crop inside the picture keeps square corners");
});

test("paintGuide distinguishes active and inactive Split screen panels cleanly", () => {
  const faces = [
    { trackId: "a", box: { x: 300, y: 200, w: 200, h: 260 }, active: true },
    { trackId: "b", box: { x: 1200, y: 200, w: 200, h: 260 }, active: false },
  ];
  for (const activePanel of [0, 1]) {
    const ctx = new RichCanvas(960, 540);
    paintGuide(ctx, sample, LAYOUTS.split, faces, 960, 540, {
      selectedTrackIds: ["a", "b"],
      activePanel,
      draggingPanel: activePanel,
      showFaceLabels: true,
    });
    // Labels stay ["Top", "Bottom"] (no face pills cluttering Split screen).
    assert.deepEqual(ctx.labels.map(l => l.text), ["Top", "Bottom"]);
    assert.equal(ctx.labels[activePanel].color, "#0d0d0f", "active badge uses dark text on gold");
    assert.equal(ctx.labels[1 - activePanel].color, "rgba(255,255,255,0.85)", "inactive badge uses muted light text");

    // Inactive crop gets thinner dashed muted gold border; active crop gets solid gold border on top.
    const muted = ctx.strokes.filter(s => s.color === "rgba(169,185,255,0.55)");
    assert.equal(muted.length, 1);
    assert.equal(muted[0].dashed, true, "inactive split border is dashed");
    near(muted[0].width, 1.5 * (960 / 640), 0.01, "inactive split border is thinner");

    const lastStroke = ctx.strokes.at(-1);
    assert.equal(lastStroke.color, "#a9b9ff", "active crop border paints on top of inactive crop");
    assert.equal(lastStroke.dashed, false);

    // Only the active split crop gets left/right gold grips + solid gold badge (2 grips + 1 badge = 3 gold rounded rects).
    const goldRects = ctx.rounded.filter(r => r.color === "#a9b9ff");
    assert.equal(goldRects.length, 3, "active split panel has 2 grips + 1 gold label badge");
    assert.equal(ctx.lines.length, 1, "drag hairline appears only on the active dragging split panel");
  }
});

test("paintGuide highlights hovered faces and draws face label pills safely", () => {
  const twoFaces = [
    { trackId: "a", box: { x: 300, y: 200, w: 200, h: 260 }, active: true },
    { trackId: "b", box: { x: 1200, y: 200, w: 200, h: 260 }, active: false },
  ];
  // Hovering an unselected face turns its outline solid white + translucent tint.
  const hovered = new Canvas(960, 540);
  paintGuide(hovered, sample, LAYOUTS.single, twoFaces, 960, 540, {
    selectedTrackId: "a",
    hoveredTrackId: "b",
    showFaceLabels: true,
  });
  const whiteSolid = hovered.strokes.filter(s => s.color === "#ffffff" && !s.dashed);
  assert.equal(whiteSolid.length, 1, "hovered unselected face uses solid white outline");
  assert.equal(hovered.strokes.filter(s => s.color === "#ffffff" && s.dashed).length, 0);
  assert.ok(hovered.fills.some(f => f.color === "rgba(255,255,255,0.14)"), "hovered unselected face gets subtle white tint");
  assert.deepEqual(hovered.labels.map(l => l.text), ["Left", "Right"]);
  // Speaking face ("a") gets a gold speaking dot inside its dark pill (in addition to 2 gold crop grips).
  assert.equal(hovered.fills.filter(f => f.color === "#a9b9ff").length, 3, "2 crop grips + 1 speaking dot");

  // Hovering the active speaker appends ", speaking" and uses a gold tint.
  const hoveredSpeaker = new RichCanvas(960, 540);
  paintGuide(hoveredSpeaker, sample, LAYOUTS.single, twoFaces, 960, 540, {
    selectedTrackId: "a",
    hoveredTrackId: "a",
    showFaceLabels: true,
  });
  assert.ok(hoveredSpeaker.fills.some(f => f.color === "rgba(169,185,255,0.16)"), "hovered chosen face gets gold tint");
  assert.deepEqual(hoveredSpeaker.labels.map(l => l.text), ["Left, speaking", "Right"]);

  // 3 faces and 4 faces positional pills.
  const three = new Canvas(960, 540);
  const threeFaces = [
    { trackId: "a", box: { x: 200, y: 200, w: 180, h: 220 } },
    { trackId: "b", box: { x: 860, y: 200, w: 180, h: 220 } },
    { trackId: "c", box: { x: 1500, y: 200, w: 180, h: 220 } },
  ];
  paintGuide(three, sample, LAYOUTS.single, threeFaces, 960, 540, { selectedTrackId: "b", showFaceLabels: true });
  assert.deepEqual(three.labels.map(l => l.text), ["Left", "Middle", "Right"]);

  const four = new Canvas(960, 540);
  const fourFaces = [
    { trackId: "a", box: { x: 100, y: 200, w: 150, h: 200 } },
    { trackId: "b", box: { x: 550, y: 200, w: 150, h: 200 } },
    { trackId: "c", box: { x: 1050, y: 200, w: 150, h: 200 } },
    { trackId: "d", box: { x: 1550, y: 200, w: 150, h: 200 } },
  ];
  paintGuide(four, sample, LAYOUTS.single, fourFaces, 960, 540, { selectedTrackId: "a", showFaceLabels: true });
  assert.deepEqual(four.labels.map(l => l.text), ["Left", "#2", "#3", "Right"]);

  // Single face shows no pill unless hovered; when hovered shows Speaking / Following / Person; flips above near bottom.
  const solo = [{ trackId: "a", box: { x: 800, y: 800, w: 200, h: 260 }, active: false }];
  const soloIdle = new Canvas(960, 540);
  paintGuide(soloIdle, sample, LAYOUTS.single, solo, 960, 540, { selectedTrackId: "a", showFaceLabels: true });
  assert.equal(soloIdle.labels.length, 0, "solo face stays uncluttered until hovered");

  const soloHover = new Canvas(960, 540);
  paintGuide(soloHover, sample, LAYOUTS.single, solo, 960, 540, { selectedTrackId: "a", hoveredTrackId: "a", showFaceLabels: true });
  assert.deepEqual(soloHover.labels.map(l => l.text), ["Following"]);
  assert.ok(soloHover.labels[0].y < 400, "pill flips above face box near bottom edge");

  const soloSpeak = new Canvas(960, 540);
  paintGuide(soloSpeak, sample, LAYOUTS.single, [{ ...solo[0], active: true }], 960, 540, { selectedTrackId: "a", hoveredTrackId: "a", showFaceLabels: true });
  assert.deepEqual(soloSpeak.labels.map(l => l.text), ["Speaking"]);
});

// ---- The preview ----
// As much of a page as player.js needs.
class FakeNode {
  constructor(tag = "div") {
    this.tag = tag;
    this.className = "";
    this.style = {};
    this.attrs = new Map();
    this.children = [];
    this.parentElement = null;
    this.hidden = false;
    this.listeners = new Map();
    const classes = new Set();
    this.classList = {
      add: c => classes.add(c),
      remove: c => classes.delete(c),
      toggle: (c, force) => (force === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : force ? classes.add(c) : classes.delete(c)),
      contains: c => classes.has(c),
    };
  }
  addEventListener(type, fn, options = {}) {
    if (options.signal?.aborted) return;
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
    options.signal?.addEventListener("abort", () => {
      const cur = this.listeners.get(type);
      if (cur) this.listeners.set(type, cur.filter(f => f !== fn));
    }, { once: true });
  }
  dispatch(type, event = {}) {
    const ev = { type, target: this, stopPropagation() {}, preventDefault() {}, ...event };
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(ev);
  }
  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  getAttribute(k) { return this.attrs.get(k) ?? null; }
  removeAttribute(k) { this.attrs.delete(k); }
  append(...nodes) { for (const n of nodes) { n.parentElement = this; this.children.push(n); } }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(c => c !== this); this.parentElement = null; }
  closest(sel) {
    for (let cur = this; cur; cur = cur.parentElement) {
      if (sel.startsWith(".") && cur.className.split(/\s+/).includes(sel.slice(1))) return cur;
    }
    return null;
  }
  setPointerCapture() {}
}

test("createReframePlayer paints visible guide by default, tracks face hover, selects split panels, and cleans up drags", () => {
  const prevDoc = globalThis.document, prevDpr = globalThis.devicePixelRatio, prevCaf = globalThis.cancelAnimationFrame;
  const fakeDoc = new FakeNode("document");
  fakeDoc.hidden = false;
  fakeDoc.createElement = tag => new FakeNode(tag);
  globalThis.document = fakeDoc;
  globalThis.devicePixelRatio = 1;
  globalThis.cancelAnimationFrame = () => {};

  try {
    assert.equal(frameTime(1.05, 1.0, true), 1.05);
    assert.equal(placeName(0, 2), "on the left");
    assert.equal(pickLabel(1, 2), "Follow the person on the right");
    assert.equal(faceAt([{ trackId: "a", box: { x: 10, y: 10, w: 20, h: 20 } }], 20, 20).trackId, "a");

    const video = Object.assign(new FakeNode("video"), {
      readyState: 4, videoWidth: W, videoHeight: H, currentTime: 1, duration: 10, paused: true, ended: false,
      color: ramp,
      load() {}, pause() { this.paused = true; },
    });
    const output = Object.assign(new Canvas(270, 480), { getBoundingClientRect: () => ({ left: 0, top: 0, width: 270, height: 480 }) });
    const wideBox = new FakeNode("div");
    let guideVisible = true;
    const guide = Object.assign(new RichCanvas(640, 360), {
      parentElement: wideBox,
      getBoundingClientRect: () => guideVisible ? { left: 0, top: 0, width: 640, height: 360 } : { left: 0, top: 0, width: 0, height: 0 },
    });
    const host = new FakeNode("div");
    wideBox.append(host);

    const faces = [
      { trackId: "a", box: { x: 250, y: 200, w: 200, h: 260 }, active: true },
      { trackId: "b", box: { x: 1200, y: 200, w: 200, h: 260 }, active: false },
    ];
    let currentCam = { ...LAYOUTS.single, segment: { targets: ["a"] } };
    let panel = 0;
    const picked = [], selectedPanels = [], dragEvents = [];

    const player = createReframePlayer({
      video, output, guide, faceButtonsHost: host,
      planAt: () => currentCam,
      facesAt: () => faces,
      activePanel: () => panel,
      onPickFace: (id, t) => picked.push([id, t]),
      onSelectPanel: p => { panel = p; selectedPanels.push(p); },
      onDragStart: (t, p) => { dragEvents.push(["start", p]); },
      onDrag: shift => { dragEvents.push(["move", Number(shift.toFixed(2))]); },
      onDragEnd: cancelled => { dragEvents.push(["end", cancelled]); },
    });

    // 1. Guide paints immediately when visible in layout without calling player.framing(true).
    player.redraw();
    assert.equal(host.children.length, 2, "face buttons placed automatically when guide is visible");
    assert.deepEqual(guide.labels.map(l => l.text), ["Left", "Right"], "showFaceLabels enabled from player");

    // 2. Hovering and focusing a face button updates hoveredTrackId and redraws guide.
    guide.labels.length = 0;
    guide.strokes.length = 0;
    host.children[1].dispatch("pointerenter");
    assert.equal(guide.strokes.filter(s => s.color === "#ffffff" && !s.dashed).length, 1, "hovered face highlighted solid white");
    guide.strokes.length = 0;
    host.children[1].dispatch("pointerleave");
    assert.equal(guide.strokes.filter(s => s.color === "#ffffff" && s.dashed).length, 1, "pointerleave restores dashed face");
    guide.labels.length = 0;
    host.children[0].dispatch("focus");
    assert.deepEqual(guide.labels.map(l => l.text), ["Left, speaking", "Right"], "focus highlights active speaker label");
    guide.labels.length = 0;
    host.children[0].dispatch("blur");
    assert.deepEqual(guide.labels.map(l => l.text), ["Left", "Right"], "blur clears focus highlight");

    // 3. Split screen click on inactive crop box (outside face button) selects that panel and redraws immediately.
    currentCam = { ...LAYOUTS.split, segment: { targets: ["a", "b"] } };
    player.redraw();
    guide.labels.length = 0;
    // Bottom crop src is x: 900..1900, y: 100..987 -> on 640x360 (scale 1/3): x: 300..633, y: 33..329. Click at (560, 260) (away from face b at x: 400..467, y: 67..153).
    host.dispatch("pointerdown", { button: 0, pointerId: 1, clientX: 560, clientY: 260, target: host });
    host.dispatch("pointerup", { button: 0, pointerId: 1, clientX: 560, clientY: 260, target: host });
    assert.deepEqual(selectedPanels, [1], "clicking bottom split crop selects panel 1");
    assert.equal(guide.labels[1].color, "#0d0d0f", "guide redrew immediately with Bottom badge active");

    // Clicking a face button in Split screen does NOT trigger onSelectPanel, calls onPickFace instead.
    host.dispatch("pointerdown", { button: 0, pointerId: 2, clientX: 430, clientY: 110, target: host.children[1] });
    host.dispatch("pointerup", { button: 0, pointerId: 2, clientX: 430, clientY: 110, target: host.children[1] });
    host.children[1].dispatch("click", { detail: 1, clientX: 430, clientY: 110 });
    assert.deepEqual(selectedPanels, [1], "clicking a face button does not select panel via crop click");
    assert.deepEqual(picked, [["b", 1]]);

    // 4. Dragging toggles .dragging on guide.parentElement, draws hairline, and Escape cancels cleanly.
    guide.lines.length = 0;
    host.dispatch("pointerdown", { button: 0, pointerId: 3, clientX: 560, clientY: 260, target: host });
    host.dispatch("pointermove", { pointerId: 3, clientX: 600, clientY: 260, target: host });
    assert.equal(wideBox.classList.contains("dragging"), true, ".dragging class added during drag");
    assert.ok(guide.lines.length >= 1, "drag alignment hairline drawn during active drag");
    fakeDoc.dispatch("keydown", { key: "Escape" });
    assert.equal(wideBox.classList.contains("dragging"), false, "Escape removes .dragging class");
    assert.deepEqual(dragEvents.at(-1), ["end", true], "Escape cancels drag");

    // 5. pointercancel also cleans up .dragging class.
    host.dispatch("pointerdown", { button: 0, pointerId: 4, clientX: 560, clientY: 260, target: host });
    host.dispatch("pointermove", { pointerId: 4, clientX: 600, clientY: 260, target: host });
    assert.equal(wideBox.classList.contains("dragging"), true);
    host.dispatch("pointercancel", { pointerId: 4, target: host });
    assert.equal(wideBox.classList.contains("dragging"), false);
    assert.deepEqual(dragEvents.at(-1), ["end", true]);

    // 6. Hidden guide (0x0 rect, e.g. mobile Preview) skips painting guide cleanly.
    guideVisible = false;
    guide.labels.length = 0;
    player.framing(false);
    assert.equal(guide.labels.length, 0, "hidden guide skips painting");

    // 7. dispose() removes buttons and clears .dragging.
    guideVisible = true;
    player.redraw();
    host.dispatch("pointerdown", { button: 0, pointerId: 5, clientX: 560, clientY: 260, target: host });
    host.dispatch("pointermove", { pointerId: 5, clientX: 600, clientY: 260, target: host });
    assert.equal(wideBox.classList.contains("dragging"), true);
    player.dispose();
    assert.equal(wideBox.classList.contains("dragging"), false, "dispose clears .dragging");
    assert.equal(host.children.length, 0, "dispose removes face buttons");
    assert.equal(guide.width, 0);
  } finally {
    globalThis.document = prevDoc;
    globalThis.devicePixelRatio = prevDpr;
    globalThis.cancelAnimationFrame = prevCaf;
  }
});

// A player on a page of its own. `video` is a stand-in whose clock and faults the test sets.
function preview(t, { video: more, ...options } = {}) {
  const before = globalThis.document, page = new FakeNode("document"), log = { painted: [], errors: [], states: [], loads: 0, plays: 0 };
  page.createElement = tag => new FakeNode(tag);
  globalThis.document = page;
  const rect = { left: 0, top: 0, width: 27, height: 48 }, output = Object.assign(new Canvas(27, 48), { getBoundingClientRect: () => rect }), guide = Object.assign(new Canvas(1, 1), { getBoundingClientRect: () => ({ width: 0, height: 0 }) });
  const video = Object.assign(new FakeNode("video"), {
    readyState: 4, videoWidth: W, videoHeight: H, currentTime: 0, duration: 6, paused: true, ended: false, color: ramp,
    load() { log.loads++; this.error = null; },
    async play() { log.plays++; this.paused = false; },
    pause() { this.paused = true; },
    requestVideoFrameCallback: () => 1,
  }, more);
  Object.defineProperty(video, "src", { set: url => video.setAttribute("src", url) });
  const player = createReframePlayer({
    video, output, guide, faceButtonsHost: new FakeNode(), planAt: at => { log.painted.push(at); return LAYOUTS.fit; }, facesAt: () => [],
    onError: error => log.errors.push(error), onState: playing => log.states.push(playing), ...options,
  });
  player.load("blob:example");
  log.loads = 0;
  t.after(() => { player.dispose(); globalThis.document = before; });
  return { player, video, output, log };
}

test("a file that starts late plays from the same place it is saved from", async t => {
  // Chrome's clock for such a file: 6 seconds that run from 1.5 to 7.5. For an MP4 it
  // says 6 at first, and 7.5 once it has read the end.
  const { player, video, log } = preview(t, { start: 1.5, total: 6, video: { readyState: 0, duration: NaN } });
  player.seek(0.001);
  assert.deepEqual([video.currentTime, player.time], [0, 0.001], "a seek that would hide where the file opens waits");
  Object.assign(video, { readyState: 1, duration: 6 });
  video.dispatch("loadedmetadata");
  assert.equal(video.currentTime, 0.001, "looks for the beginning");
  player.seek(0.002);
  Object.assign(video, { readyState: 4, currentTime: 1.5 });
  video.dispatch("seeked");
  near([video.currentTime, player.time, player.duration], [1.502, 0.002, 6], 1e-9, "opens on the first picture");
  video.duration = 7.5;
  near([player.time, player.duration], [0.002, 6], 1e-9, "the corrected length changes nothing");
  player.seek(4);
  video.dispatch("seeked");
  near([video.currentTime, player.time, log.painted.at(-1)], [5.5, 4, 4], 1e-9, "a seek");
  player.seek(99);
  near([video.currentTime, player.time], [7.499, 5.999], 1e-9, "the end");
  // A newer seek waits for the one on its way.
  video.seeking = true;
  player.seek(2);
  assert.deepEqual([video.currentTime, player.time], [7.499, 2]);
  video.seeking = false;
  video.dispatch("seeked");
  near([video.currentTime, player.time], [3.5, 2], 1e-9, "the newest one wins");
  // A browser that counts from the first picture needs no help.
  const other = preview(t, { start: 1.5, total: 6 });
  other.video.dispatch("loadedmetadata");
  other.video.dispatch("seeked");
  other.player.seek(4);
  assert.deepEqual([other.video.currentTime, other.player.duration], [4, 6]);
  // Loading it again after a crash keeps the answer, though the clock then opens elsewhere.
  Object.assign(video, { error: { code: 3 }, readyState: 0 });
  video.dispatch("error");
  Object.assign(video, { readyState: 1, currentTime: 0 });
  video.dispatch("loadedmetadata");
  near([video.currentTime, player.time], [3.5, 2], 1e-9, "after a crash");
});

test("the preview comes back after a crash of the graphics process", async t => {
  const { player, video, output, log } = preview(t);
  player.seek(3);
  video.dispatch("seeked");
  // The canvas comes back blank. The picture the video held is gone too, so it is asked for again.
  log.painted.length = 0;
  output.data.fill(0);
  // To another moment, however near: a browser skips a seek to the time it already shows.
  const asked = [];
  Object.defineProperty(video, "currentTime", { get: () => 3, set: to => { asked.push(to); } });
  output.dispatch("contextrestored");
  assert.deepEqual([log.painted, asked], [[3], [3.001]]);
  assert.ok(output.data.some(Boolean), "painted again");
  delete video.currentTime;
  video.currentTime = 3;

  // The decoder is gone as well. The file is fine, so it is opened once more and goes on playing.
  await player.play();
  Object.assign(video, { error: { code: 3 }, currentTime: 3.4 });
  video.dispatch("error");
  await null;
  assert.deepEqual([log.loads, log.plays, player.playing, player.time, log.errors], [1, 2, true, 3.4, []]);
  // A file that is really damaged fails again, and that is said.
  video.error = { code: 3 };
  video.dispatch("error");
  assert.deepEqual([log.loads, player.playing, log.errors], [1, false, [{ code: 3 }]]);
  // One this browser cannot play at all is not tried twice.
  const other = preview(t);
  other.video.error = { code: 4 };
  other.video.dispatch("error");
  assert.deepEqual([other.log.loads, other.log.errors], [0, [{ code: 4 }]]);
});

// ---- Files ----
const RATE = 48000, FPS = 30, BLOCK = 1024;
const AVCC = Uint8Array.from(Buffer.from("0142c00affe100156742c00ad9096c0440000003004000000c83c4899201000568cb83cb20", "hex"));
// Mediabunny remembers each answer about a codec, so a test that takes one away also
// asks about a different shape of sound or picture.
let can = {}, open = 0;
test.beforeEach(() => { can = { avc: true, vp9: true, aac: true, opus: true, channels: 2, hear: ["aac", "mp3", "opus"] }; });
const counted = sample => {
  const close = sample.close.bind(sample);
  let closed = false;
  open++;
  sample.close = () => {
    if (!closed) open--;
    closed = true;
    close();
  };
  return sample;
};
registerDecoder(class extends CustomVideoDecoder {
  static supports(codec) { return codec === "avc"; }
  init() {}
  decode(packet) {
    if (can.torn?.(packet.timestamp)) throw new Error("Decoding error.");
    const out = new VideoSample(new Uint8Array(32 * 32 * 4), { format: "RGBA", codedWidth: 32, codedHeight: 32, timestamp: packet.timestamp, duration: packet.duration });
    this.onSample(counted(out));
  }
  flush() {}
  close() {}
});
registerDecoder(class extends CustomAudioDecoder {
  static supports(codec) { return can.hear.includes(codec); }
  init() {}
  decode(packet) {
    // Safari and Firefox count time by what came out, and let a few broken packets pass.
    this.at ??= packet.timestamp;
    if (can.hoarse?.(packet.timestamp)) {
      if ((this.passed = (this.passed ?? 0) + 1) > (can.lets ?? 0)) throw new Error("Decoding error.");
      return;
    }
    const data = new Float32Array(can.channels * BLOCK).fill(packet.timestamp < (can.louder ?? 0) ? 0.25 : 0.5);
    this.onSample(counted(new AudioSample({ data, format: "f32-planar", numberOfChannels: can.channels, sampleRate: RATE, timestamp: this.at })));
    this.at += BLOCK / RATE;
  }
  flush() {}
  close() {}
});
registerEncoder(class extends CustomVideoEncoder {
  static supports(codec, config) { return !!can[codec] && config.width <= (can.widest ?? 1080); }
  init() {}
  encode() {}
  flush() {}
  close() {}
});
registerEncoder(class extends CustomAudioEncoder {
  static supports(codec) { return !!can[codec]; }
  init() {}
  encode(sample) {
    const plane = new Float32Array(sample.numberOfFrames);
    sample.copyTo(plane, { planeIndex: 0, format: "f32-planar" });
    can.saved?.push({ at: sample.timestamp, count: plane.length, silent: plane.filter(v => v === 0).length });
    this.onPacket(new EncodedPacket(new Uint8Array(64), "key", sample.timestamp, sample.duration), { decoderConfig: { codec: "mp4a.40.2", numberOfChannels: sample.numberOfChannels, sampleRate: sample.sampleRate, description: Uint8Array.of(0x11, 0x90) } });
  }
  flush() {}
  close() {}
});
// Blue tells which frame it was.
VideoSample.prototype.draw = function (ctx, ...at) {
  const blue = Math.round(this.timestamp * FPS) % 256;
  ctx.drawImage({ color: (u, v) => [u * 255, v * 255, blue], rampBlue: blue }, ...at);
};
// `start` and `soundStart` are where the first picture and the first sound are.
async function movie({ width = W, height = H, seconds = 2, sound = "aac", heard = seconds, fps = FPS, scale = 1, start = 0, soundStart = start } = {}) {
  const output = new Output({ format: new Mp4OutputFormat(), target: new BufferTarget() });
  const pictures = new EncodedVideoPacketSource("avc"), sounds = sound && new EncodedAudioPacketSource(sound);
  output.addVideoTrack(pictures);
  if (sound) output.addAudioTrack(sounds);
  await output.start();
  for (let i = 0; i < seconds * fps; i++) {
    const data = Uint8Array.of(0, 0, 0, 4, i % fps ? 0x41 : 0x65, 128, 128, 128);
    await pictures.add(new EncodedPacket(data, i % fps ? "delta" : "key", start + i / fps * scale, scale / fps), { decoderConfig: { codec: "avc1.42c00a", codedWidth: width, codedHeight: height, description: AVCC } });
  }
  const config = { codec: { aac: "mp4a.40.2", mp3: "mp3", opus: "opus", "ac3": "ac-3" }[sound], numberOfChannels: 2, sampleRate: RATE, ...sound === "aac" && { description: Uint8Array.of(0x11, 0x90) } };
  // A valid AC-3 frame header, since the MP4 writer reads it.
  const data = sound === "ac3" ? Uint8Array.of(0x0b, 0x77, 0, 0, 0x14, 0x40, 0x43, 0xe0, ...new Uint8Array(120)) : new Uint8Array(64).fill(0x21); // An empty packet reads as an unfinished copy.
  if (sound) for (let n = 0; n * BLOCK / RATE < heard; n++) await sounds.add(new EncodedPacket(data, "key", soundStart + n * BLOCK / RATE, BLOCK / RATE), { decoderConfig: config });
  await output.finalize();
  return new Blob([output.target.buffer]);
}
const opened = async (options, more) => {
  const result = await openVideo(await movie(options), more);
  result.input.dispose();
  return result;
};

test("AAC is copied, whether or not this browser can hear or make it", async () => {
  const wide = await opened();
  assert.deepEqual([wide.width, wide.height, wide.format.mp4, wide.format.width, wide.format.height], [W, H, true, 1080, 1920]);
  assert.deepEqual(wide.format.audio, { kind: "copy", codec: "aac" });
  assert.equal(wide.audio, wide.sound);
  can.aac = false;
  can.hear = [];
  const deaf = await opened();
  assert.equal(deaf.audio, null);
  assert.ok(deaf.sound);
  assert.equal(deaf.format.audio.kind, "copy");
});

test("a silent video saves without any sound codec", async () => {
  can.aac = can.opus = false;
  const { audio, sound, format } = await opened({ sound: null });
  assert.deepEqual([audio, sound, format.mp4, format.audio.kind], [null, null, true, "none"]);
});

test("MP3 is encoded again, never copied into MP4", async () => {
  const { format } = await opened({ sound: "mp3" });
  assert.deepEqual([format.mp4, format.audio.kind, format.audio.codec, format.audio.rate, format.audio.channels], [true, "encode", "aac", RATE, 2]);
  can.aac = false;
  can.channels = 1;
  const webm = (await opened({ sound: "mp3" })).format;
  assert.deepEqual([webm.mp4, webm.video, webm.audio.codec], [false, "vp9", "opus"]);
  can.hear = [];
  await assert.rejects(opened({ sound: "mp3" }), { plain: true, code: "not_supported" });
});

test("sound nobody here can hear is kept as it is", async () => {
  const { audio, sound, format } = await opened({ sound: "ac3" });
  assert.equal(audio, null);
  assert.ok(sound);
  assert.deepEqual([format.mp4, format.audio], [true, { kind: "copy", codec: "ac3" }]);
});

test("the size follows the original, the choice and what the encoder can take", async () => {
  assert.equal((await opened({ width: 1280, height: 720 })).format.width, 720);
  assert.equal((await opened({}, { size: 720 })).format.height, 1280);
  can.widest = 720;
  assert.equal((await opened({ fps: 50 })).format.width, 720);
  can.avc = false;
  can.vp9 = false;
  await assert.rejects(opened({ width: 3840, height: 2160, fps: 40 }), { plain: true, code: "not_supported" });
  const base = { width: W, height: H, fps: 30, codec: "avc", bitrate: 20e6 };
  assert.deepEqual(outputSize(base), { width: 1080, height: 1920, bitrate: 6220800 });
  assert.equal(outputSize({ ...base, fps: 60 }).bitrate, 9331200);
  assert.equal(outputSize({ ...base, bitrate: 4e6 }).bitrate, 4e6, "no more than the original");
  assert.equal(outputSize({ ...base, codec: "hevc", bitrate: 2e6 }).bitrate, 4e6, "newer codecs say more in fewer bits");
  assert.equal(outputSize({ ...base, bitrate: 1e6 }).bitrate, 2073600, "but never starved");
  assert.equal(outputSize({ width: 640, height: 360, fps: 30, codec: "avc", bitrate: 15e4 }).bitrate, 921600);
  for (const fps of [50, 120, 240]) assert.equal(outputSize({ ...base, fps }).bitrate, 9331200, `${fps} a second`);
});

test("fast video is thinned to a rate that plays everywhere, and the encoder hears the real one", () => {
  assert.deepEqual([24, 29.97, 60, 75, 90, 100, 120, 240].map(savedRate), [24, 29.97, 60, 75, 45, 50, 60, 60]);
});

test("the bitrate follows the whole file and leaves the sound out", async () => {
  const { bitrate } = await opened({ seconds: 4 }), size = (await movie({ seconds: 4 })).size * 8 / 4;
  assert.ok(bitrate < size && bitrate > 0, `${bitrate} of ${size}`);
});

test("the more a crop is enlarged, the coarser it may be saved", () => {
  assert.deepEqual([[2160, 1920], [1080, 1920], [720, 1280], [480, 1280], [360, 1280], [360, 1920]].map(([height, tall]) => fineness({ height }, tall)), [22, 24, 24, 26, 28, 30]);
});

test("videos that cannot be reframed are refused in plain words", async () => {
  await assert.rejects(opened({ width: 1080, height: 1920 }), { plain: true, code: "unsupported_format", message: "This video is already vertical. Choose a wide one." });
  await assert.rejects(opened({ seconds: 4, scale: 630, sound: null }), {
    plain: true, code: "too_large", message: "This video is over 30 minutes. Trim it, or choose a shorter one.",
  }, "reports carry this message, so it never says how long the video is");
  await assert.rejects(opened({ seconds: 1, scale: 1801, sound: null }), { code: "too_large" });
  await assert.rejects(openVideo(new Blob(["not a video"])), { plain: true, code: "unsupported_format" });
});

test("a saved file is held to its size, length and sound", async () => {
  const blob = await movie({ heard: 1 }), right = { width: W, height: H, hasAudio: true, audioEnd: 1 };
  await checkSaved(blob, 2, right);
  for (const [length, wrong] of [[3, {}], [2, { width: 1080 }], [2, { hasAudio: false }], [2, { audioEnd: 2 }]])
    await assert.rejects(checkSaved(blob, length, { ...right, ...wrong }), { plain: true, code: "encode_failed" });
});

test("sampling follows the clock at any frame rate", () => {
  const taken = (rate, fps) => { const due = ticker(fps); return Array.from({ length: rate * 4 }, (_, i) => i / rate).filter(due).length; };
  assert.deepEqual([24, 25, 30, 50, 60].map(rate => taken(rate, 25)), [96, 100, 100, 100, 100]);
  assert.deepEqual([24, 25, 29.97, 60].map(rate => taken(Math.round(rate), 5)), [20, 20, 20, 20]);
  const due = ticker(30), wobbly = Array.from({ length: 120 }, (_, i) => i / 30 + (i % 3 - 1) * 0.005);
  assert.equal(wobbly.filter(due).length, 120, "uneven phone times lose no frame");
});

test("faces are looked for on the frames the framing was tuned on, also at 29.97 a second", async () => {
  // The rule the framing was measured with: the first frame of every fifth of a second.
  const tuned = times => { let last = -1; return times.filter(at => { const k = Math.floor(at * 5 + 0.01); return k > last && (last = k, true); }); };
  const minutes = Array.from({ length: 5000 }, (_, i) => i * 1.001 / 30);
  assert.deepEqual(minutes.filter(ticker(5, 0.002)), tuned(minutes));
  assert.notDeepEqual(minutes.filter(ticker(5)), tuned(minutes), "what the scene pictures may do is too loose here");
  // The first pass really uses it. This rate drifts past a fifth of a second within the clip.
  const { input, video, width, height, length } = await openVideo(await movie({ seconds: 4, scale: 1.02, sound: null })), looks = [], all = [];
  await readPass1(video, { width, height, length, onDetectFrame: async (rgba, w, h, at) => looks.push(at), onSceneBatch: async (rgba, times) => all.push(...times) });
  assert.deepEqual([all.length, looks], [120, tuned(all)]);
  input.dispose();
});

test("a crash of the graphics process is never read as black pictures", async t => {
  t.after(() => { globalThis.OffscreenCanvas = Canvas; });
  const { input, video, width, height, length } = await openVideo(await movie({ seconds: 2, sound: null }));
  const tracks = [{ trackId: "a", boxAt: () => ({ x: 900, y: 400, w: 100, h: 200 }) }];
  const passes = {
    first: () => readPass1(video, { width, height, length, onSceneBatch: async () => {}, onDetectFrame: async () => {} }),
    second: () => readFaceCrops(video, [{ shotId: 1, start: 0, end: 2, tracks }], { width, height, onWindow: async () => {} }),
  };
  for (const [name, pass] of Object.entries(passes)) {
    let made = [], reads = 0, after = () => {};
    globalThis.OffscreenCanvas = class extends Canvas {
      constructor(...size) { super(...size); made.push(this); }
      isContextLost() { return !!this.gone; }
      getImageData(...at) { reads++; const image = super.getImageData(...at); after(reads); return image; }
    };
    const run = async then => { made = []; reads = 0; after = then; await pass(); };
    await run(() => {});
    const last = reads;
    assert.ok(made.length && made.every(({ width, height }) => !width && !height), name + ": the pixels are let go");
    for (const [when, then] of [
      ["at the read", n => { if (n === 2) for (const c of made) c.gone = true; }],
      ["and handed back at once", n => { if (n === 2) for (const c of made) c.dispatch("contextlost"); }],
      ["with the news after the last picture", n => { if (n === last) setTimeout(() => { for (const c of made) c.dispatch("contextlost"); }, 20); }],
    ]) await assert.rejects(run(then), { plain: true, code: "canvas_lost", message: /graphics.*try again/i }, `${name} pass, ${when}`);
    assert.ok(made.every(({ width }) => !width));
  }
  assert.equal(open, 0, "every frame was released");
  input.dispose();
});

// Everything a file gives, with times that count from its first picture or sound.
async function read(options) {
  const { input, video, audio, start, width, height, length } = await openVideo(await movie(options)), times = [], shades = [];
  await readPass1(video, { width, height, length, start, onSceneBatch: async (_, at) => { times.push(...at); } });
  await readFaceCrops(video, [{ shotId: 1, start: 0.5, end: 1.5, tracks: [{ trackId: "a", boxAt: () => ({ x: 900, y: 400, w: 100, h: 200 }) }] }], {
    width, height, start, onWindow: async ({ frames, trackCrops: [{ crops }] }) => { for (let i = 0; i < frames; i++) shades.push(crops[i * 112 * 112]); },
  });
  const pcm = (await readAudioPcm(audio, length, undefined, undefined, start))?.pcm;
  input.dispose();
  return { start, length, times, shades, loud: pcm && [pcm.findIndex(v => v > 8000) / 16000, pcm.findLastIndex(v => v > 8000) / 16000] };
}

test("a file that starts late counts from its first picture or sound", async () => {
  const usual = await read(), late = await read({ start: 1.5 });
  assert.deepEqual([usual.start, late.start], [0, 1.5]);
  near([late.length, ...late.times, ...late.shades, ...late.loud], [usual.length, ...usual.times, ...usual.shades, ...usual.loud], 0.002, "the same as a file that starts at zero");
  // Between the two, the gap stays as it was.
  const lead = await read({ start: 1.5, soundStart: 1 });
  near([lead.start, lead.times[0], lead.loud[0], lead.length], [1, 0.5, 0, 2.5], 0.03, "sound first");
  const hush = await read({ start: 1, soundStart: 1.5 });
  near([hush.start, hush.times[0], hush.loud[0], hush.length], [1, 0, 0.5, 2.5], 0.03, "picture first");
  const pause = await read({ start: 0.5, soundStart: 0 });
  near([pause.start, pause.times[0], pause.loud[0]], [0, 0.5, 0], 0.03, "sound from the start");
  const mute = await read({ start: 2, sound: null });
  near([mute.start, mute.times[0], mute.length], [2, 0, 2], 0.001, "no sound at all");
  // Damaged sound is read another way, and lands in the same place.
  can.hoarse = at => Math.abs(at - 1.5 - 40 * BLOCK / RATE) < 0.001;
  near((await read({ start: 1.5 })).loud, usual.loud, 0.03, "damaged");
  assert.equal(open, 0);
});

test("a damaged frame is stepped over, unless too much would stand still", async () => {
  const { input, video, width, height, length } = await openVideo(await movie({ seconds: 4, sound: null }));
  const seen = async () => {
    const times = [];
    await readPass1(video, { width, height, length, onSceneBatch: async (_, at) => { times.push(...at); } });
    return times.map(at => Math.round(at * FPS));
  };
  const all = Array.from({ length: 4 * FPS }, (_, i) => i), near = at => time => Math.abs(time - at / FPS) < 0.001;
  can.torn = near(50);
  assert.deepEqual(await seen(), all.filter(i => i < 50 || i >= 60), "on from the next key frame");
  can.torn = near(100);
  assert.deepEqual(await seen(), all.filter(i => i < 100), "or to the end, where there is none");
  let once = true;
  can.torn = time => near(50)(time) && once && !(once = false);
  assert.deepEqual(await seen(), all, "a decoder that failed once loses nothing");
  let taken = 0;
  can.torn = time => { if (near(50)(time) && taken++ < 3) throw new DOMException("Codec reclaimed due to inactivity.", "QuotaExceededError"); };
  assert.deepEqual(await seen(), all, "nor does one the browser took back, three times running");
  can.torn = time => time >= 0.5;
  await assert.rejects(seen(), { plain: true, code: "decode_failed" });
  can.torn = () => true;
  await assert.rejects(seen(), { plain: true, code: "decode_failed" });
  assert.equal(open, 0);
  input.dispose();
});

const interruptDecoder = time => {
  if (Math.abs(time - 50 / FPS) < 0.001) throw new DOMException("Codec reclaimed due to inactivity.", "QuotaExceededError");
};

function canRetryVideo(error, source) {
  assert.equal(error.code, "decode_failed");
  assert.equal(error.cause.name, "QuotaExceededError");
  const advice = drawerRecovery(error, { id: "reframe-video", noun: "video", source, videoTool: true });
  assert.equal(advice.action, undefined, "keep the same video");
  assert.equal(advice.stage, source === "step" ? "export" : "input_decode");
  assert.match(advice.message, /keep this tab active/i);
  return true;
}

test("persistent decoder interruption stops analysis without skipping to a key frame", async t => {
  const { input, video, width, height, length } = await openVideo(await movie({ seconds: 4, sound: null }));
  t.after(() => input.dispose());
  const scan = () => readPass1(video, { width, height, length });
  can.torn = interruptDecoder;
  await assert.rejects(scan(), error => canRetryVideo(error, "file"));
  assert.equal(open, 0);
  can.torn = null;
  await scan();
  assert.equal(open, 0);
});

test("a longer video may stand still a little longer: 3 seconds or a twentieth", async () => {
  // Every frame from 10.2 to 13.8 is damaged, and the next key frame is at 14.
  can.torn = time => time > 10.1 && time < 13.9;
  for (const [seconds, saved] of [[80, true], [40, false]]) {
    const { input, video, width, height, length } = await openVideo(await movie({ seconds, fps: 5, sound: null })), read = readPass1(video, { width, height, length });
    await (saved ? read : assert.rejects(read, { plain: true, code: "decode_failed" }));
    input.dispose();
  }
  assert.equal(open, 0);
});

test("the second pass goes on after the browser takes its decoder back", async () => {
  const { input, video, width, height } = await openVideo(await movie({ seconds: 4, sound: null }));
  const tracks = [{ trackId: "a", boxAt: () => ({ x: 900, y: 400, w: 100, h: 200 }) }];
  const read = async () => {
    const shades = [];
    await readFaceCrops(video, [{ shotId: 1, start: 0.5, end: 1.5, tracks }], { width, height, onWindow: async ({ frames, trackCrops: [{ crops }] }) => {
      for (let i = 0; i < frames; i++) shades.push(crops[i * 112 * 112]);
    } });
    return shades;
  };
  const whole = await read(), reclaim = () => { throw new DOMException("Codec reclaimed due to inactivity.", "QuotaExceededError"); };
  let taken = 0;
  can.torn = time => time > 1 && taken++ < 3 && reclaim();
  assert.deepEqual(await read(), whole);
  assert.ok(whole.length === 25 && new Set(whole).size > 2 && taken > 3);
  can.torn = reclaim;
  await assert.rejects(read(), { plain: true, code: "decode_failed" }, "but not forever");
  assert.equal(open, 0);
  input.dispose();
});

test("damaged sound leaves a short silence and keeps its time", async () => {
  const { input, audio, length } = await openVideo(await movie({ seconds: 2 }));
  can.hoarse = time => Math.abs(time - 40 * BLOCK / RATE) < 0.001;
  const { pcm } = await readAudioPcm(audio, length), at = Math.round(40.5 * BLOCK / RATE * 16000);
  assert.equal(pcm.length, Math.ceil(length * 16000));
  assert.ok(Math.abs(pcm[at]) < 200, "silent where it was damaged");
  assert.ok(pcm[at - 1000] > 16000 && pcm[at + 5000] > 16000 && pcm[31000] > 16000, "for under a third of a second");
  can.hoarse = () => true;
  await assert.rejects(readAudioPcm(audio, length), { code: "decode_failed" });
  input.dispose();
});

test("sound after the damage is still on time in a browser that skips broken packets unasked", async () => {
  const { input, audio, length } = await openVideo(await movie({ seconds: 3 }));
  can.lets = 2;
  can.louder = 80 * BLOCK / RATE;
  can.hoarse = time => time > 39.5 * BLOCK / RATE && time < 43.5 * BLOCK / RATE;
  const { pcm } = await readAudioPcm(audio, length), step = pcm.findIndex((v, i) => i > 20000 && v > 12000);
  near(step, can.louder * 16000, 16, "where it gets louder");
  input.dispose();
});

test("the first pass hands over scene batches and detector frames with their own times", async () => {
  const { input, video, width, height, length } = await openVideo(await movie({ sound: null })), batches = [], looks = [], told = [];
  await readPass1(video, {
    width, height, length, cells: true, onProgress: f => told.push(f),
    onSceneBatch: async (rgba, times, count) => batches.push({ rgba, times, count }),
    onDetectFrame: async (rgba, w, h, at, cells) => looks.push({ size: [rgba.length, w, h], blue: rgba[2], at, cells }),
  });
  assert.deepEqual(batches.map(b => b.count), [25, 25, 10]);
  assert.equal(batches[0].rgba.length, 2500 * 100 * 4);
  for (const { rgba, times } of batches) times.forEach((at, i) => {
    const p = i * 100 * 4;
    assert.equal(rgba[p + 2], Math.round(at * FPS), "the picture and its time belong together");
    assert.ok(rgba[p] < 3 && rgba[p + 99 * 4] > 250, "each holds the whole width");
  });
  assert.equal(looks.length, 10);
  assert.deepEqual(looks[0].size, [640 * 360 * 4, 640, 360]);
  looks.forEach(({ at, blue }) => assert.equal(blue, Math.round(at * FPS)));
  assert.equal(looks[3].cells.change.length, 144);
  assert.equal(told.at(-1), 1);
  assert.equal(open, 0, "every frame was released");

  const reason = new Error("Changed my mind"), stop = new AbortController();
  await assert.rejects(readPass1(video, { width, height, length, signal: stop.signal, onSceneBatch: () => stop.abort(reason) }), error => error === reason);
  const broken = new Error("The model failed");
  await assert.rejects(readPass1(video, { width, height, length, onDetectFrame: () => { throw broken; } }), error => error === broken);
  assert.equal(open, 0, "also after a stop or a failure");
  input.dispose();
});

test("flat, textured and moving cells are told apart", () => {
  const rgba = new Uint8ClampedArray(640 * 360 * 4).fill(200), first = cellStats(rgba);
  assert.ok(first.luma.every(v => v === 200) && first.spread.every(v => v === 0) && first.edges.every(v => v === 0));
  for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) rgba.fill(x % 8 < 4 ? 0 : 255, (y * 640 + x) * 4, (y * 640 + x) * 4 + 3);
  const next = cellStats(rgba, first.luma);
  assert.ok(next.change[0] > 50 && next.spread[0] > 50 && next.edges[0] > 0.3);
  assert.deepEqual([next.change[5], next.spread[5], next.edges[5]], [0, 0, 0]);
});

test("the second pass cuts faces on an even clock, in windows that stay small", async () => {
  const { input, video, width, height } = await openVideo(await movie({ seconds: 6, sound: null })), windows = [];
  const face = { x: 900, y: 400, w: 100, h: 200 }, edge = { x: -50, y: 0, w: 200, h: 200 };
  const tracks = [{ trackId: "a", boxAt: () => face }, { trackId: "b", boxAt: at => at < 3.5 ? edge : null }];
  await readFaceCrops(video, [{ shotId: 2, start: 3, end: 5, tracks }, { shotId: 1, start: 0.5, end: 1.5, tracks: tracks.slice(0, 1) }], { width, height, onWindow: async w => windows.push(w) });
  assert.deepEqual(windows.map(w => [w.shotId, w.startFrame, w.frames]), [[1, 13, 25], [2, 75, 50]]);
  const [a, b] = windows[1].trackCrops, SIZE = 112 * 112;
  assert.equal(a.crops.length, 50 * SIZE);
  // 0.7 of the longer side, centered a fifth of it below the middle of the face.
  const pixel = (track, frame, x, y) => track.crops[frame * SIZE + y * 112 + x], gray = (x, y, t) => 0.299 * x / W * 255 + 0.587 * y / H * 255 + 0.114 * Math.floor(t * FPS + 1e-6);
  for (const [f, x, y] of [[0, 0, 0], [0, 111, 111], [30, 56, 56], [49, 111, 0]])
    near(pixel(a, f, x, y), gray(950 - 70 + (x + 0.5) * 1.25, 540 - 70 + (y + 0.5) * 1.25, (75 + f) / 25), 1.6, `pixel ${x},${y} of frame ${f}`);
  assert.equal(pixel(b, 0, 0, 60), 110, "gray outside the picture");
  assert.notEqual(pixel(b, 0, 111, 60), 110);
  assert.deepEqual([b.present[0], b.present[12], b.present[13], b.present[49]], [1, 1, 0, 0]);
  assert.ok(b.crops.subarray(13 * SIZE).every(v => v === 110), "gray while the face is lost");
  assert.equal(open, 0);
  input.dispose();

  const long = await openVideo(await movie({ seconds: 25, fps: 5, sound: null })), sizes = [];
  await readFaceCrops(long.video, [{ shotId: 1, start: 0, end: 25, tracks }], { width, height, onWindow: async w => sizes.push([w.startFrame, w.frames]) });
  assert.deepEqual(sizes, [[0, 500], [500, 125]], "20 seconds at most, and a slow file still fills every tick");
  long.input.dispose();
});

test("shots close together are read in one go", () => {
  const runs = joinRanges([{ start: 20, end: 22 }, { start: 0, end: 3 }, { start: 4.5, end: 6 }]);
  assert.deepEqual(runs.map(r => [r.start, r.end, r.ranges.length]), [[0, 6, 2], [20, 22, 1]]);
});

test("the sound comes back on the 16-bit scale, or as null when there is none", async () => {
  const { input, audio, length } = await openVideo(await movie());
  const { pcm, sampleRate } = await readAudioPcm(audio, length);
  assert.equal(sampleRate, 16000);
  assert.ok(pcm instanceof Int16Array && pcm.length === Math.ceil(length * 16000));
  near(pcm[8000], 16384, 20, "half of full scale");
  input.dispose();
  assert.equal(await readAudioPcm(null, 2), null);
});

// ---- Saving ----
// A stand-in for the browser's own encoder and its private storage. `sizes` says how
// many bytes a frame takes, `fails` and `sticks` when the encoder breaks or goes quiet.
class Flat {
  constructor(width, height) { Object.assign(this, { width, height }); }
  getContext() { return this; }
  get canvas() { return this; }
}
for (const name of ["save", "restore", "beginPath", "rect", "clip", "fillRect", "drawImage", "putImageData"]) Flat.prototype[name] = () => {};
class Picture {
  constructor(source, { timestamp = 0, duration = 0 }) {
    const { width, height } = source;
    Object.assign(this, { width, height, codedWidth: width, codedHeight: height, displayWidth: width, displayHeight: height, timestamp, duration, format: "RGBX" });
    this.colorSpace = { primaries: null, transfer: null, matrix: null, fullRange: null };
    open++;
  }
  clone() { return new Picture(this, this); }
  close() {
    if (this.codedWidth) open--;
    this.codedWidth = 0;
  }
}
class Chunk {
  constructor(init) { Object.assign(this, init, { byteLength: init.data.length }); }
  copyTo(to) { to.set(this.data); }
}
const honest = quantizer => quantizer === undefined ? 5000 : Math.round(4e5 / 2 ** (quantizer / 6)), deaf = () => 3e5;
function studio(t, { sizes = honest, fails = () => false, sticks = () => false } = {}) {
  const runs = [], files = new Map();
  class Encoder {
    static async isConfigSupported(config) { return { supported: true, config }; }
    constructor({ output, error }) { Object.assign(this, { output, error, state: "unconfigured", encodeQueueSize: 0, frames: [] }); }
    configure(config) {
      this.config = config;
      this.state = "configured";
      runs.push(this);
    }
    addEventListener() {}
    encode({ timestamp, duration, codedWidth, codedHeight }, { keyFrame, avc }) {
      const at = timestamp / 1e6, software = this.config.hardwareAcceleration === "prefer-software";
      if (this.stuck ||= sticks(at, software)) return this.encodeQueueSize++;
      if (fails(at, software)) {
        this.state = "closed";
        return queueMicrotask(() => this.error(new DOMException("Encoder failed", "EncodingError")));
      }
      this.frames.push({ at, duration: duration / 1e6, quantizer: avc?.quantizer });
      const data = new Uint8Array(sizes(avc?.quantizer));
      new DataView(data.buffer).setUint32(0, data.length - 4);
      data[4] = keyFrame ? 0x65 : 0x41;
      this.output(new Chunk({ type: keyFrame ? "key" : "delta", timestamp, duration, data }), { decoderConfig: { codec: this.config.codec, codedWidth, codedHeight, description: AVCC } });
    }
    flush() {
      this.flushing = true;
      return this.stuck ? new Promise(() => {}) : Promise.resolve();
    }
    close() { this.state = "closed"; }
  }
  const place = {
    getFileHandle: async name => {
      let bytes = new Uint8Array();
      files.set(name, true);
      const write = async ({ data, position }) => {
        if (position + data.length > bytes.length) {
          const more = new Uint8Array(position + data.length);
          more.set(bytes);
          bytes = more;
        }
        bytes.set(data, position);
      };
      return { createWritable: async () => ({ write, close: async () => {}, abort: async () => {} }), getFile: async () => new Blob([bytes]) };
    },
    removeEntry: async name => { files.delete(name); },
    async *entries() { for (const name of files.keys()) yield [name, { getFile: async () => ({ lastModified: 0 }) }]; },
  };
  const before = { OffscreenCanvas: globalThis.OffscreenCanvas };
  Object.assign(globalThis, { OffscreenCanvas: Flat, VideoEncoder: Encoder, VideoFrame: Picture, EncodedVideoChunk: Chunk, ImageData: class {} });
  Object.defineProperty(navigator, "storage", { configurable: true, value: { getDirectory: async () => ({ getDirectoryHandle: async () => place }) } });
  can.avc = can.vp9 = false; // Hands the picture to the encoder above.
  t.after(() => {
    for (const name of ["VideoEncoder", "VideoFrame", "EncodedVideoChunk", "ImageData"]) delete globalThis[name];
    delete navigator.storage;
    Object.assign(globalThis, before);
  });
  // Only the encoders used for the video. The check on qualities says nothing about alpha.
  return { files, made: () => runs.filter(run => run.config.alpha), asked: () => runs.filter(run => !run.config.alpha) };
}
// Every test asks a new copy of the module, which has not yet judged this encoder.
let copies = 0;
const fresh = () => import(`../src/tools/reframe-video/media.js?copy=${++copies}`);
const follow = () => LAYOUTS.single;
const settle = async until => { for (let i = 0; i < 5000 && !until(); i++) await new Promise(setImmediate); assert.ok(until(), "it got that far"); };

test("where the encoder follows a quality, the picture is saved at one", async t => {
  const { files, made } = studio(t), media = await fresh(), told = [];
  const result = await media.exportReframed(await movie(), follow, { onProgress: f => told.push(f) }), [run, ...others] = made();
  assert.deepEqual([result.mp4, result.width, result.height, result.audioCopied, result.frozenSeconds], [true, 1080, 1920, true, 0]);
  assert.equal(others.length, 0);
  assert.deepEqual([run.config.bitrateMode, run.config.framerate, run.config.codec, run.config.hardwareAcceleration], ["quantizer", 30, "avc1.640028", undefined]);
  assert.equal(run.frames.length, 60);
  assert.ok(run.frames.every(frame => frame.quantizer === 24));
  assert.equal(told.at(-1), 1);
  assert.ok(told.every((f, i) => !i || f > told[i - 1]));
  assert.deepEqual([...files.keys()], [result.scratch], "one file, kept until it is downloaded");
  await media.clearSaved(result.scratch);
  assert.equal(files.size, 0);
  assert.equal(open, 0, "every frame was released");
});

test("a file that starts late is saved without a still, silent opening", async t => {
  const { made } = studio(t), media = await fresh(), planned = [];
  const save = async options => {
    planned.length = 0;
    const { blob, length } = await media.exportReframed(await movie(options), at => { planned.push(at); return follow(); });
    const saved = new Input({ source: new BlobSource(blob), formats: [MP4] }), tracks = [await saved.getPrimaryVideoTrack(), await saved.getPrimaryAudioTrack()].filter(Boolean);
    const ends = await Promise.all(tracks.flatMap(track => [track.getFirstTimestamp(), track.computeDuration()]));
    saved.dispose();
    return { length, ends, frames: made().at(-1).frames.map(({ at, duration }) => [at, duration]), planned: [...planned] };
  };
  const usual = await save();
  for (const sound of ["aac", "mp3"]) { // Copied, and made again.
    can.aac = true;
    const late = await save({ sound, start: 1.5, soundStart: 1.5 });
    assert.equal(late.frames.length, usual.frames.length);
    near([late.length, late.planned, late.ends, late.frames].flat(2), [usual.length, usual.planned, usual.ends, usual.frames].flat(2), 0.03, sound);
  }
  const { frames: [first, second], ends } = await save({ start: 1.5, soundStart: 1 });
  near([...first, second[0], ...ends], [0, 0.5 + 1 / FPS, 0.5 + 1 / FPS, 0, 2.5, 0, 2], 0.03, "a real gap is kept");
  assert.equal(open, 0);
});

test("each kind of H.264 is asked about once, and again only when that settled nothing", async t => {
  let broken = 1;
  const { asked } = studio(t, { fails: () => broken-- > 0 }), media = await fresh(), look = async () => (await media.openVideo(await movie({ sound: null }))).input.dispose();
  await look();
  await settle(() => asked().length === 1 && asked()[0].state === "closed");
  await new Promise(setImmediate);
  await look();
  await settle(() => asked().length === 3);
  await look();
  await media.exportReframed(await movie({ sound: null }), follow);
  assert.equal(asked().length, 3, "a fine picture and a coarse one, for the whole tab");
});

test("an encoder that only claims to follow a quality gets a bitrate", async t => {
  const { made } = studio(t, { sizes: deaf }), media = await fresh();
  await media.exportReframed(await movie({ width: 640, height: 360, sound: null }), () => ({ ...follow(), width: 640, height: 360 }));
  const [{ config, frames }] = made();
  assert.deepEqual([config.bitrateMode, config.bitrate, config.width], ["variable", 921600, 720]);
  assert.ok(frames.every(frame => frame.quantizer === undefined));
});

test("grain cannot swell the file: past the ceiling the picture gets coarser", async t => {
  // Four times the bits the ceiling allows, whatever is asked for.
  let probes = 0;
  const { made } = studio(t, { sizes: quantizer => probes++ < 2 ? honest(quantizer) : 103680 }), media = await fresh();
  await media.exportReframed(await movie({ seconds: 4, sound: null }), follow);
  const steps = made()[0].frames.map(frame => frame.quantizer);
  assert.equal(steps[0], 24);
  assert.ok(steps.every((q, i) => !i || q >= steps[i - 1]));
  assert.equal(steps.at(-1), 44, "and never past the coarsest");
});

test("120 frames a second are saved as 60, at the bitrate and level that needs", async t => {
  const { made } = studio(t, { sizes: deaf }), media = await fresh();
  await media.exportReframed(await movie({ fps: 120, seconds: 1, sound: null }), follow);
  const [{ config, frames }] = made();
  assert.equal(frames.length, 60);
  assert.deepEqual([config.framerate, config.codec, config.bitrate], [60, "avc1.64002a", 3110400]);
  await media.exportReframed(await movie({ width: 1280, height: 720, fps: 60, seconds: 1, sound: null }), follow);
  assert.equal(made()[1].config.codec, "avc1.640020");
});

test("an encoder that fails partway is replaced by the one in software", async t => {
  const { files, made } = studio(t, { fails: (at, software) => !software && at > 1 }), media = await fresh(), told = [];
  const result = await media.exportReframed(await movie(), follow, { onProgress: f => told.push(f) });
  assert.deepEqual(made().map(run => run.config.hardwareAcceleration), [undefined, "prefer-software"]);
  assert.equal(made()[1].config.bitrateMode, "variable");
  assert.equal(made()[1].frames.length, 60, "from the start");
  assert.ok(told.every((f, i) => !i || f > told[i - 1]), "progress never goes back");
  assert.deepEqual([...files.keys()], [result.scratch], "the first try left nothing behind");
  await media.clearSaved(result.scratch);
  assert.equal(open, 0);
});

test("when both encoders fail it says so once, and leaves nothing behind", async t => {
  const { files, made } = studio(t, { fails: at => at > 1 }), media = await fresh();
  await assert.rejects(media.exportReframed(await movie(), follow), { plain: true, code: "encode_failed", message: "The new video could not be saved. Try again." });
  assert.equal(made().length, 2);
  assert.deepEqual([files.size, open], [0, 0]);
});

test("an encoder that goes quiet is given 30 seconds, then replaced", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { files, made } = studio(t, { sticks: (at, software) => !software && at > 1 }), media = await fresh();
  const saving = media.exportReframed(await movie(), follow);
  await settle(() => made()[0]?.encodeQueueSize >= 4);
  t.mock.timers.tick(25000);
  await new Promise(setImmediate);
  assert.equal(made().length, 1, "still waiting");
  t.mock.timers.tick(5000);
  const result = await saving;
  assert.deepEqual(made().map(run => run.config.hardwareAcceleration), [undefined, "prefer-software"]);
  assert.equal(made()[0].state, "closed");
  await media.clearSaved(result.scratch);
  assert.deepEqual([files.size, open], [0, 0]);
});

test("a stop does not wait for an encoder that is stuck", async t => {
  const { files, made } = studio(t, { sticks: at => at > 1 }), media = await fresh(), stop = new AbortController(), reason = new Error("Changed my mind");
  const saving = media.exportReframed(await movie(), follow, { signal: stop.signal });
  await settle(() => made()[0]?.encodeQueueSize >= 4);
  assert.equal(files.size, 1);
  const from = performance.now();
  stop.abort(reason);
  await assert.rejects(saving, error => error === reason);
  assert.ok(performance.now() - from < 1000, "at once");
  assert.equal(made().length, 1, "and does not start over");
  assert.deepEqual([made()[0].state, files.size, open], ["closed", 0, 0]);
});

test("a stop is also heard while the last frames are stuck", async t => {
  // One stuck frame does not hold up the drawing, only the end.
  const { files, made } = studio(t, { sticks: at => at > 1.95 }), media = await fresh(), stop = new AbortController(), reason = new Error("Changed my mind");
  const saving = media.exportReframed(await movie(), follow, { signal: stop.signal });
  await settle(() => made()[0]?.flushing);
  stop.abort(reason);
  await assert.rejects(saving, error => error === reason);
  assert.deepEqual([files.size, open], [0, 0]);
});

test("brief damage is saved with the last good picture held, and the result says for how long", async t => {
  const { files, made } = studio(t), media = await fresh();
  can.torn = time => Math.abs(time - 50 / FPS) < 0.001;
  const result = await media.exportReframed(await movie({ seconds: 4, sound: null }), follow), { frames } = made()[0];
  assert.deepEqual([result.frozenSeconds, result.length], [0.33, 4]);
  assert.equal(frames.length, 110);
  near([frames[49].at, frames[49].duration, frames[50].at], [49 / FPS, 11 / FPS, 2], 1e-4, "frame 49 stands until the next key frame");
  await media.clearSaved(result.scratch);
  can.torn = time => time > 0.5;
  await assert.rejects(media.exportReframed(await movie({ seconds: 4 }), follow), { plain: true, code: "decode_failed" });
  assert.equal(made().length, 2, "one encoder each: another would not help here");
  assert.deepEqual([files.size, open], [0, 0]);
});

test("a decoder the browser takes back during the save costs nothing", async t => {
  const { made } = studio(t), media = await fresh();
  let taken = 0;
  can.torn = time => { if (time > 1 && taken++ < 2) throw new DOMException("Codec reclaimed due to inactivity.", "QuotaExceededError"); };
  assert.equal((await media.exportReframed(await movie(), follow)).frozenSeconds, 0);
  assert.equal(made()[0].frames.length, 60);
  assert.equal(open, 0);
});

test("persistent decoder interruption discards the export and a retry saves every frame", async t => {
  const { files, made } = studio(t), media = await fresh();
  const file = await movie({ seconds: 4, sound: null });
  can.torn = interruptDecoder;
  await assert.rejects(media.exportReframed(file, follow), error => canRetryVideo(error, "step"));
  assert.deepEqual([files.size, open], [0, 0]);
  can.torn = null;
  const result = await media.exportReframed(file, follow);
  assert.deepEqual([made().at(-1).frames.length, result.frozenSeconds], [4 * FPS, 0]);
  await media.clearSaved(result.scratch);
  assert.deepEqual([files.size, open], [0, 0]);
});

test("a still picture is drawn again only while the camera moves", async t => {
  const { made } = studio(t), media = await fresh(), moving = (from, to) => from < 1.5 && to > 1;
  await media.exportReframed(await movie({ fps: 1, seconds: 2, scale: 2, sound: null }), follow, { movesFn: moving });
  const { frames } = made()[0];
  near(frames.reduce((sum, frame) => sum + frame.duration, 0), 4, 1e-3, "no time is lost");
  assert.ok(frames.length > 12 && frames.length < 18, `${frames.length} frames, not 48`);
  assert.ok(frames.filter(({ at }) => at > 1 && at < 1.45).every(({ duration }) => Math.abs(duration - 1 / 24) < 1e-3));
});

test("sound that is encoded again keeps its place around damaged packets", async t => {
  studio(t);
  const media = await fresh(), near = (time, packet) => Math.abs(time - packet * BLOCK / RATE) < 0.001;
  // Each block is a tenth of a second. Returns the share of each that is silent.
  const save = async options => {
    can.saved = [];
    await media.exportReframed(await movie({ sound: "mp3", ...options }), follow);
    assert.ok(can.saved.slice(0, -1).every(({ at, count }, i) => count === RATE / 10 && Math.abs(at - i / 10) < 1e-6));
    return can.saved.map(({ silent }) => silent / (RATE / 10));
  };
  can.hoarse = time => near(time, 40);
  const gaps = await save();
  assert.ok(gaps[8] > 0.2 && gaps.reduce((a, b) => a + b) < 5, "one short silence");
  assert.ok(gaps.every((gap, i) => !gap || i >= 8 && i < 14), "in the right place");
  can.hoarse = time => [40, 80, 120, 160, 200, 240, 280, 320].some(packet => near(time, packet));
  assert.ok((await save({ seconds: 8 })).at(-2) === 0, "and it hears the end after eight of them");
  assert.equal(open, 0);
});

test("without private storage a phone keeps less in memory", async t => {
  studio(t);
  delete navigator.storage;
  const media = await fresh(), long = await movie({ fps: 1, seconds: 10, scale: 60, sound: null });
  globalThis.matchMedia = () => ({ matches: true });
  t.after(() => { delete globalThis.matchMedia; });
  await assert.rejects(media.exportReframed(long, follow), { plain: true, code: "too_large" });
  globalThis.matchMedia = () => ({ matches: false });
  assert.equal((await media.exportReframed(long, follow)).scratch, null);
});
