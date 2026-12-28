// One picture, drawn one way. The preview passes a <video>, the export passes a
// decoded VideoSample, and both pass what cameraAt() said. Boxes are in upright
// source pixels, `cam.width` wide.
const DARK = "#0d0d0f", PALE = "#a9b9ff", DIVIDER = 4;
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
// [{ trackId, box, active? }], in source pixels. Returns the guideTransform it used.
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
function fillRoundedRect(ctx, x, y, w, h, r) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  if (radius > 0 && typeof ctx.roundRect === "function" && typeof ctx.fill === "function") {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, radius);
    ctx.fill();
  } else {
    ctx.fillRect(x, y, w, h);
  }
}
function faceLabel(index, count, { active, chosen, hovered }) {
  if (count >= 2) {
    const place = index === 0 ? "Left" : index === count - 1 ? "Right" : count === 3 ? "Middle" : `#${index + 1}`;
    return active && hovered ? `${place} · Speaking` : place;
  }
  if (active) return "Speaking";
  return chosen ? "Following" : "Person";
}

export function paintGuide(
  ctx, source, cam, faces, canvasW, canvasH,
  { selectedTrackId, selectedTrackIds, activePanel, hoveredTrackId = null, dragging = false, draggingPanel = -1, showFaceLabels = false, corner = 0 } = {},
) {
  const place = guideTransform(cam.width, cam.height, canvasW, canvasH), k = Math.max(1, canvasW / 640);
  const outline = (box, color, width, round = 0) => {
    // Kept inside the box, so a crop at the very edge still shows its whole border.
    const half = width / 2;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    if (round > half && typeof ctx.roundRect === "function") {
      ctx.beginPath();
      ctx.roundRect(box.x + half, box.y + half, box.w - width, box.h - width, round - half);
      ctx.stroke();
    } else ctx.strokeRect(box.x + half, box.y + half, box.w - width, box.h - width);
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
  const placedFaces = (faces ?? []).map(face => ({
    face,
    rect: place.toCanvas(face.box),
    chosen: chosenSet.has(face.trackId),
    hovered: hoveredTrackId != null && face.trackId === hoveredTrackId,
  }));
  for (const { rect, chosen, hovered } of placedFaces) {
    if (hovered) {
      ctx.fillStyle = chosen ? "rgba(169,185,255,0.16)" : "rgba(255,255,255,0.14)";
      ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    }
    ctx.setLineDash(chosen || hovered ? [] : [5 * k, 4 * k]);
    outline(rect, "rgba(0,0,0,0.6)", (hovered ? 3.5 : 3) * k);
    outline(rect, chosen ? PALE : "#ffffff", (hovered ? 2 : chosen ? 1.75 : 1.5) * k);
  }
  ctx.setLineDash([]);

  const split = cam.layout === "split" && crops.length >= 2;
  const isActive = i => !split || activePanel == null || i === activePanel;
  const isDraggingCrop = i => cam.views[i].kind === "crop" && (draggingPanel >= 0 ? i === draggingPanel : Boolean(dragging) && isActive(i));
  // Paint inactive split crops before the active crop so pale borders and grips stay on top.
  const order = crops.map((_, i) => i).sort((a, b) => Number(isActive(a)) - Number(isActive(b)));
  for (const i of order) {
    const crop = crops[i], active = isActive(i), isCrop = cam.views[i].kind === "crop", moving = isDraggingCrop(i);
    const line = (moving ? 3 : active ? 2.5 : 1.5) * k;
    ctx.setLineDash(active ? [] : [6 * k, 4 * k]);
    // Around the whole picture the line turns with its rounded corners, which would cut it off.
    const round = crop.w >= place.w - 1 && crop.h >= place.h - 1 ? corner : 0;
    outline({ x: crop.x - 1, y: crop.y - 1, w: crop.w + 2, h: crop.h + 2 }, DARK, line + 2, round && round + 1);
    outline(crop, active ? PALE : "rgba(169,185,255,0.55)", line, round);
    ctx.setLineDash([]);

    if (moving && crop.h > 2 * line) {
      const cx = crop.x + crop.w / 2, top = crop.y + line, bottom = crop.y + crop.h - line;
      if (typeof ctx.moveTo === "function" && typeof ctx.lineTo === "function" && typeof ctx.stroke === "function") {
        ctx.strokeStyle = "rgba(169,185,255,0.45)";
        ctx.lineWidth = 1 * k;
        ctx.setLineDash([4 * k, 4 * k]);
        ctx.beginPath();
        ctx.moveTo(cx, top);
        ctx.lineTo(cx, bottom);
        ctx.stroke();
        ctx.setLineDash([]);
      } else {
        ctx.fillStyle = "rgba(169,185,255,0.45)";
        for (let y = top; y < bottom; y += 8 * k) ctx.fillRect(cx - 0.5 * k, y, 1 * k, Math.min(4 * k, bottom - y));
      }
    }

    if (isCrop && active) {
      const gripW = 6 * k, margin = 1.5 * k;
      const gripH = Math.min(Math.max(0, crop.h - 2 * line), clamp(28 * k, crop.h * 0.14, crop.h * 0.28));
      if (gripH > 4 * k) {
        const gy = crop.y + (crop.h - gripH) / 2;
        const leftX = clamp(crop.x + line / 2 - gripW / 2, place.x + margin, place.x + place.w - gripW - margin);
        const rightX = clamp(crop.x + crop.w - line / 2 - gripW / 2, place.x + margin, place.x + place.w - gripW - margin);
        const notchW = 1.5 * k, notchH = gripH * 0.45;
        for (const gx of [leftX, rightX]) {
          ctx.fillStyle = DARK;
          fillRoundedRect(ctx, gx - margin, gy - margin, gripW + 2 * margin, gripH + 2 * margin, (gripW + 2 * margin) / 2);
          ctx.fillStyle = PALE;
          fillRoundedRect(ctx, gx, gy, gripW, gripH, gripW / 2);
          ctx.fillStyle = DARK;
          fillRoundedRect(ctx, gx + (gripW - notchW) / 2, gy + (gripH - notchH) / 2, notchW, notchH, notchW / 2);
        }
      }
    }
  }

  if (split) {
    crops.forEach((crop, i) => {
      const active = isActive(i), moving = isDraggingCrop(i);
      const line = (moving ? 3 : active ? 2.5 : 1.5) * k;
      const label = i ? "Bottom" : "Top", size = 12 * k, padX = 7 * k, padY = 4 * k;
      ctx.font = `600 ${size}px system-ui, sans-serif`;
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      const bw = ctx.measureText(label).width + 2 * padX, bh = size + 2 * padY;
      // The lower panel's label sits at the foot, so two close crops keep both.
      const x = crop.x + line + 4 * k;
      const y = i ? crop.y + crop.h - line - bh - 4 * k : crop.y + line + 4 * k;
      if (active) {
        ctx.fillStyle = PALE;
        fillRoundedRect(ctx, x, y, bw, bh, 4 * k);
        ctx.fillStyle = DARK;
      } else {
        ctx.fillStyle = "rgba(169,185,255,0.35)";
        fillRoundedRect(ctx, x - 1, y - 1, bw + 2, bh + 2, 4 * k + 1);
        ctx.fillStyle = "rgba(13,13,15,0.82)";
        fillRoundedRect(ctx, x, y, bw, bh, 4 * k);
        ctx.fillStyle = "rgba(255,255,255,0.85)";
      }
      ctx.fillText(label, x + padX, y + padY);
    });
  }

  if (showFaceLabels && !split && placedFaces.length) {
    const size = 11 * k, padX = 7 * k, padY = 3.5 * k, gap = 4 * k, dot = 5 * k, dotGap = 5 * k, edge = 4 * k;
    ctx.font = `600 ${size}px system-ui, sans-serif`;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    placedFaces.forEach(({ face, rect, chosen, hovered }, i) => {
      if (placedFaces.length < 2 && !hovered) return;
      const tag = faceLabel(i, placedFaces.length, { active: Boolean(face.active), chosen, hovered });
      const hasDot = Boolean(face.active && placedFaces.length >= 2);
      const pillW = ctx.measureText(tag).width + 2 * padX + (hasDot ? dot + dotGap : 0);
      const pillH = size + 2 * padY;
      const px = clamp(rect.x + (rect.w - pillW) / 2, place.x + edge, Math.max(place.x + edge, place.x + place.w - pillW - edge));
      const below = rect.y + rect.h + gap;
      const py = below + pillH <= place.y + place.h - edge ? below : Math.max(place.y + edge, rect.y - pillH - gap);
      ctx.fillStyle = "rgba(13,13,15,0.82)";
      fillRoundedRect(ctx, px, py, pillW, pillH, pillH / 2);
      if (hasDot) {
        ctx.fillStyle = PALE;
        fillRoundedRect(ctx, px + padX, py + (pillH - dot) / 2, dot, dot, dot / 2);
      }
      ctx.fillStyle = chosen || hovered ? PALE : "#ffffff";
      ctx.fillText(tag, px + padX + (hasDot ? dot + dotGap : 0), py + padY);
    });
  }
  return place;
}
