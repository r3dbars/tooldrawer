// One picture, drawn one way. The preview passes a <video>, the export passes a
// decoded VideoSample, and both pass what cameraAt() said. Boxes are in upright
// source pixels, `cam.width` wide.
const DARK = "#0d0d0f", GOLD = "#f5cc58", DIVIDER = 4;
const BLUR = { blurA: [216, 384], blurB: [108, 192], blurC: [54, 96], blurD: [27, 48] };
const isSample = source => typeof source.draw === "function" && "displayWidth" in source;
const crisp = ctx => {
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  return ctx;
};

// Draws the part of `source` inside `srcRect` over `dstRect`. Always hands the
// browser the whole picture and clips: WebKit ignores the source box of a video
// frame, and Firefox measures it before rotation on a <video>. The size comes
// from the caller because a file can change size partway through.
export function drawRegion(ctx, source, srcRect, dstRect, srcW, srcH) {
  const kx = dstRect.w / srcRect.w, ky = dstRect.h / srcRect.h;
  const at = [dstRect.x - srcRect.x * kx, dstRect.y - srcRect.y * ky, srcW * kx, srcH * ky];
  ctx.save();
  ctx.beginPath();
  ctx.rect(dstRect.x, dstRect.y, dstRect.w, dstRect.h);
  ctx.clip();
  if (isSample(source)) source.draw(ctx, ...at);
  else ctx.drawImage(source, ...at);
  ctx.restore();
}

// Small canvases for the backdrop, kept between frames.
export function createScratch(make = (w, h) => new OffscreenCanvas(w, h)) {
  return Object.fromEntries(Object.entries(BLUR).map(([name, [w, h]]) => {
    const canvas = make(w, h);
    crisp(canvas.getContext("2d", { alpha: false }));
    return [name, canvas];
  }));
}

// The largest box of shape `w` by `h` centered in `box`.
function inside(box, w, h) {
  const k = Math.min(box.w / w, box.h / h);
  return { x: box.x + (box.w - w * k) / 2, y: box.y + (box.h - h * k) / 2, w: w * k, h: h * k };
}
// Whole pixels, taken edge by edge so that neighbours still meet.
function snap({ x, y, w, h }, kx = 1, ky = 1) {
  const left = Math.round(x * kx), top = Math.round(y * ky);
  return { x: left, y: top, w: Math.round((x + w) * kx) - left, h: Math.round((y + h) * ky) - top };
}

// Halving down to a thumbnail and doubling back up is the blur. There is no
// filter in Safari, and one big jump leaves visible stair steps.
function paintBackdrop(ctx, source, cam, src, dst, scratch) {
  const steps = [scratch.blurA, scratch.blurB, scratch.blurC, scratch.blurD], [first] = steps;
  const step = (from, to) => to.getContext("2d").drawImage(from, 0, 0, to.width, to.height);
  drawRegion(first.getContext("2d"), source, inside(src, dst.w, dst.h), { x: 0, y: 0, w: first.width, h: first.height }, cam.width, cam.height);
  for (let i = 1; i < steps.length; i++) step(steps[i - 1], steps[i]);
  for (let i = steps.length - 1; i > 0; i--) step(steps[i], steps[i - 1]);
  ctx.drawImage(first, dst.x, dst.y, dst.w, dst.h);
  ctx.fillStyle = "rgba(0,0,0,0.4)";
  ctx.fillRect(dst.x, dst.y, dst.w, dst.h);
}

// Every size draws the same picture: places are given at `cam.outW` wide and
// scaled to the canvas.
export function paintFrame(ctx, source, cam, outW, outH, scratch) {
  const kx = outW / cam.outW, ky = outH / cam.outH, places = cam.views.map(view => snap(view.dst, kx, ky));
  crisp(ctx);
  ctx.fillStyle = DARK;
  ctx.fillRect(0, 0, outW, outH);
  cam.views.forEach(({ kind, src }, i) => {
    const place = places[i];
    if (kind !== "contain") return drawRegion(ctx, source, src, place, cam.width, cam.height);
    if (cam.backdrop === "blur") paintBackdrop(ctx, source, cam, src, place, scratch);
    drawRegion(ctx, source, src, snap(inside(place, src.w, src.h)), cam.width, cam.height);
  });
  if (places.length < 2 || cam.layout !== "split" && cam.layout !== "slides") return;
  // Split panels leave room for the line. Slides meet, so it lies over the join.
  const top = places[0].y + places[0].h, room = places[1].y - top, line = Math.max(1, room, Math.round((cam.divider ?? DIVIDER) * ky));
  ctx.fillStyle = DARK;
  ctx.fillRect(0, top - Math.round((line - room) / 2), outW, line);
}

// Where the wide picture sits in the "Show framing" canvas. `toSource` takes
// canvas pixels, so scale a tap by canvas.width / the element's width first.
export function guideTransform(srcW, srcH, canvasW, canvasH) {
  const { x, y, w, h } = inside({ x: 0, y: 0, w: canvasW, h: canvasH }, srcW, srcH), scale = w / srcW;
  return {
    x, y, w, h, scale,
    toCanvas: box => ({ x: x + box.x * scale, y: y + box.y * scale, w: box.w * scale, h: box.h * scale }),
    toSource: (px, py) => ({ x: (px - x) / scale, y: (py - y) / scale, inside: px >= x && py >= y && px <= x + w && py <= y + h }),
  };
}

// The wide picture with what the vertical video leaves out dimmed. `faces` is
// [{ trackId, box }], in source pixels. Returns the guideTransform it used.
export function paintGuide(ctx, source, cam, faces, canvasW, canvasH, { selectedTrackId, selectedTrackIds, activePanel } = {}) {
  const place = guideTransform(cam.width, cam.height, canvasW, canvasH), k = Math.max(1, canvasW / 640);
  const outline = (box, color, width) => {
    // Kept inside the box, so a crop at the very edge still shows its whole border.
    const half = width / 2;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.strokeRect(box.x + half, box.y + half, box.w - width, box.h - width);
  };
  crisp(ctx);
  ctx.setLineDash([]);
  ctx.fillStyle = DARK;
  ctx.fillRect(0, 0, canvasW, canvasH);
  drawRegion(ctx, source, { x: 0, y: 0, w: cam.width, h: cam.height }, place, cam.width, cam.height);
  ctx.fillStyle = "rgba(0,0,0,0.55)";
  ctx.fillRect(place.x, place.y, place.w, place.h);
  // Drawn again rather than cut out of the dimming, because split crops can overlap.
  const crops = cam.views.map(view => place.toCanvas(view.src));
  cam.views.forEach((view, i) => drawRegion(ctx, source, view.src, crops[i], cam.width, cam.height));

  const chosenSet = new Set(selectedTrackIds ?? (selectedTrackId ? [selectedTrackId] : []));
  for (const { trackId, box } of faces ?? []) {
    const face = place.toCanvas(box), chosen = chosenSet.has(trackId);
    ctx.setLineDash(chosen ? [] : [5 * k, 4 * k]);
    outline(face, "rgba(0,0,0,0.6)", 3 * k);
    outline(face, chosen ? GOLD : "#ffffff", 1.5 * k);
  }
  ctx.setLineDash([]);
  crops.forEach((crop, i) => {
    const split = cam.layout === "split" && crops.length >= 2;
    const active = !split || activePanel == null || i === activePanel;
    const line = (active ? 2.5 : 1.5) * k;
    outline({ x: crop.x - 1, y: crop.y - 1, w: crop.w + 2, h: crop.h + 2 }, DARK, line + 2);
    outline(crop, active ? GOLD : "rgba(245,204,88,0.55)", line);
    if (!split) return;
    const label = i ? "Bottom" : "Top", size = 13 * k, pad = 5 * k;
    ctx.font = `600 ${size}px system-ui, sans-serif`;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    // The lower panel's label sits at the foot, so two close crops keep both.
    const x = crop.x + line, y = i ? crop.y + crop.h - line - size - 2 * pad : crop.y + line;
    ctx.fillStyle = DARK;
    ctx.fillRect(x, y, ctx.measureText(label).width + 2 * pad, size + 2 * pad);
    ctx.fillStyle = GOLD;
    ctx.fillText(label, x + pad, y + pad);
  });
  return place;
}
