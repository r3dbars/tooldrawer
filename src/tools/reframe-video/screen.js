// Tells slides and shared screens from camera pictures, and finds the small camera
// picture in a corner of one. A missed slide costs one tap on Whole picture. A
// false one would spoil a normal interview, so in any doubt this reports nothing.
const COLS = 16, ROWS = 9, CELLS = COLS * ROWS, SIDE = 20, W = COLS * SIDE, H = ROWS * SIDE;
const STILL = 0.65, FLAT = 0.25, TEXT = 0.12; // Shares of the cells.
const QUIET = 1, PLAIN = 1.5, STEP = 24, INK = 0.12, MOVING = 2;
const FACE_AREA = 0.015, CORNER = 0.35, WEBCAM_AREA = 0.12, PERSON_AREA = 0.12, FEWEST = 5;
const IS_QUIET = 1, IS_FLAT = 2, IS_TEXT = 4, IS_MOVING = 8;
const SNAPSHOTS = 240;

// Half-size gray. Works on any even-sized picture that is a multiple of 320x180.
export function lumaOf(rgba, width, height) {
  const k = width / W, out = new Uint8Array(W * H);
  if (!Number.isInteger(k) || height !== H * k) throw Error("Unexpected picture size");
  for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i++) {
    let sum = 0;
    for (let v = 0; v < k; v++) for (let u = 0, p = ((y * k + v) * width + x * k) * 4; u < k; u++, p += 4) sum += 77 * rgba[p] + 150 * rgba[p + 1] + 29 * rgba[p + 2];
    out[i] = sum / (256 * k * k);
  }
  return out;
}

// One picture's 16x9 cells, as flags, plus `jump`: the mean change since the last
// picture, which is large when the scene has been cut.
export function gridOf(luma, before) {
  const flags = new Uint8Array(CELLS);
  let jump = 0;
  for (let cell = 0; cell < CELLS; cell++) {
    const left = cell % COLS * SIDE, top = Math.floor(cell / COLS) * SIDE, n = SIDE * SIDE;
    let sum = 0, squares = 0, moved = 0, steep = 0;
    for (let y = top; y < top + SIDE; y++) for (let x = left; x < left + SIDE; x++) {
      const i = y * W + x, v = luma[i];
      sum += v;
      squares += v * v;
      if (before) moved += Math.abs(v - before[i]);
      if (x + 1 < W && Math.abs(luma[i + 1] - v) > STEP || y + 1 < H && Math.abs(luma[i + W] - v) > STEP) steep++;
    }
    moved /= n;
    jump += moved / CELLS;
    flags[cell] = (before && moved < QUIET ? IS_QUIET : 0) | (Math.sqrt(Math.max(0, squares / n - (sum / n) ** 2)) < PLAIN ? IS_FLAT : 0)
      | (steep / n >= INK ? IS_TEXT : 0) | (moved >= MOVING ? IS_MOVING : 0);
  }
  return { flags, jump };
}
const share = (flags, bit) => flags.reduce((n, f) => n + (f & bit ? 1 : 0), 0) / CELLS;

// Shares of the picture that stay still, are one plain colour and hold text.
export function measure(grids) {
  const counts = bit => Array.from({ length: CELLS }, (_, c) => grids.reduce((n, flags) => n + (flags[c] & bit ? 1 : 0), 0) / grids.length);
  const over = (list, least) => list.filter(v => v >= least).length / CELLS;
  return { still: over(counts(IS_QUIET), 0.8), flat: over(counts(IS_FLAT), 0.5), text: over(counts(IS_TEXT), 0.5), moving: counts(IS_MOVING) };
}

const middle = list => { const s = [...list].sort((a, b) => a - b); return s[s.length >> 1]; };
// The box a track's face or body usually has.
function usual(frames, part) {
  const boxes = frames.map(f => f[part]).filter(Boolean);
  return boxes.length ? { x: middle(boxes.map(b => b.x)), y: middle(boxes.map(b => b.y)), w: middle(boxes.map(b => b.w)), h: middle(boxes.map(b => b.h)), n: boxes.length } : null;
}

// Straight edges around the face that stay put through the shot: the webcam's own
// frame. Works in 320x180. Null when any side has none, unless it is the picture's.
function frameAround(face, lumas) {
  const cx = face.x + face.w / 2, cy = face.y + face.h / 2, at = (x, y, across) => lumas.reduce((n, l) => n + (Math.abs(across ? l[y * W + x] - l[y * W + x - 1] : l[y * W + x] - l[(y - 1) * W + x]) > 12 ? 1 : 0), 0) >= 0.7 * lumas.length;
  const line = (across, from, to) => { // the nearest edge going out from the face
    const size = across ? W : H, half = across ? face.h : face.w, along = across ? cy : cx, end = across ? H : W;
    for (let p = Math.round(from), dir = Math.sign(to - from); dir > 0 ? p < Math.min(size, to) : p > Math.max(0, to); p += dir) {
      let hits = 0, all = 0;
      for (let q = Math.max(1, Math.round(along - half * 0.8)); q < Math.min(end, along + half * 0.8); q++, all++) if (at(across ? p : q, across ? q : p, across)) hits++;
      if (all && hits >= 0.8 * all) return p;
    }
    return (dir => dir > 0 ? to >= size ? size : null : to <= 0 ? 0 : null)(to - from);
  };
  const x0 = line(true, face.x - 0.1 * face.w, cx - 4 * face.w), x1 = line(true, face.x + 1.1 * face.w, cx + 4 * face.w);
  const y0 = line(false, face.y - 0.1 * face.h, cy - 3 * face.h), y1 = line(false, face.y + 1.1 * face.h, cy + 3 * face.h);
  return [x0, x1, y0, y1].includes(null) ? null : { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

// Decides about one shot. `grids` are gridOf().flags of its pictures without the
// first, whose change is measured against another shot. `tracks` are the people in
// it. Returns what the planner reads as shot.content, or undefined.
export function screenContent({ grids, tracks, width, height, lumas = [] }) {
  if (grids.length < FEWEST) return;
  const { still, flat, text, moving } = measure(grids), size = width * height;
  if (still < STILL || flat < FLAT || text < TEXT) return;
  const faces = [];
  for (const { id, frames } of tracks) {
    const face = usual(frames, "faceBox"), body = usual(frames, "personBox"), often = part => part && part.n >= 0.2 * frames.length;
    // Somebody large in front of a plain wall is a talk, not a screen.
    if (often(face) && face.w * face.h >= FACE_AREA * size || often(body) && body.w * body.h >= PERSON_AREA * size) return;
    if (often(face)) faces.push({ id, face });
  }
  const content = { screen: {} };
  if (faces.length !== 1) return content;
  const [{ id, face }] = faces, cx = (face.x + face.w / 2) / width, cy = (face.y + face.h / 2) / height;
  if (Math.min(cx, 1 - cx) > CORNER || Math.min(cy, 1 - cy) > CORNER) return content;
  // A photograph on a slide does not move.
  const col = Math.min(COLS - 1, Math.floor(cx * COLS)), row = Math.min(ROWS - 1, Math.floor(cy * ROWS));
  let alive = false;
  for (let r = Math.max(0, row - 1); r <= Math.min(ROWS - 1, row + 1); r++) for (let c = Math.max(0, col - 1); c <= Math.min(COLS - 1, col + 1); c++) if (moving[r * COLS + c] >= 0.2) alive = true;
  if (!alive) return content;
  const sx = width / W, sy = height / H;
  const found = lumas.length >= 3 && frameAround({ x: face.x / sx, y: face.y / sy, w: face.w / sx, h: face.h / sy }, lumas);
  const box = found ? { x: found.x * sx, y: found.y * sy, w: found.w * sx, h: found.h * sy }
    : { x: face.x + face.w / 2 - 1.5 * face.w, y: face.y + face.h / 2 - 1.3 * face.h, w: 3 * face.w, h: 2.6 * face.h };
  const x = Math.max(0, box.x), y = Math.max(0, box.y), rect = { x, y, w: Math.min(width, box.x + box.w) - x, h: Math.min(height, box.y + box.h) - y };
  if (rect.w * rect.h <= WEBCAM_AREA * size) content.webcam = { rect, trackId: id };
  return content;
}

// Collects pictures as they are read, then answers for each shot.
export function createScreenFinder() {
  const seen = [];
  let before = null, kept = [];
  return {
    // Returns gridOf().jump.
    push(rgba, width, height, t) {
      const luma = lumaOf(rgba, width, height), { flags, jump } = gridOf(luma, before);
      before = luma;
      seen.push({ t, flags });
      // Gray pictures are only worth keeping where a webcam's frame may be needed.
      if (share(flags, IS_FLAT) >= FLAT && share(flags, IS_TEXT) >= TEXT && !(t - kept.at(-1)?.t < 1)) {
        kept.push({ t, luma });
        if (kept.length > SNAPSHOTS) kept = kept.filter((_, i) => i % 2);
      }
      return jump;
    },
    content(shot, tracks, { width, height }) {
      const inside = ({ t }) => t >= (shot.cleanFrom ?? shot.start) - 5e-4 && t < (shot.cleanTo ?? shot.end) - 5e-4;
      return screenContent({
        grids: seen.filter(inside).slice(1).map(s => s.flags), lumas: kept.filter(inside).slice(0, 12).map(s => s.luma),
        tracks: tracks.filter(track => track.shot === shot.id && track.kind === "person"), width, height,
      });
    },
  };
}
