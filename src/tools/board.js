import { control, reportError } from "../ui/metrics.js";

const LE = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
const INV256 = 1 / 256;

// M-LSD predicts center logits, then four planes of endpoint offsets.
// Rank the longest near-horizontal or vertical segments on each side.
export function corners(t) {
  const edges = [null, null, null, null];
  for (let i = 257; i < 65279; i++) {
    const v = t[i];
    if (
      v < -2.197 ||
      t[i - 1] > v ||
      t[i + 1] > v ||
      t[i - 256] > v ||
      t[i + 256] > v ||
      t[i - 257] > v ||
      t[i - 255] > v ||
      t[i + 255] > v ||
      t[i + 257] > v
    )
      continue;
    const t1 = t[i + 65536],
      t2 = t[i + 131072];
    const dx0 = (t[i + 196608] - t1) * INV256,
      dy0 = (t[i + 262144] - t2) * INV256;
    const adx = dx0 < 0 ? -dx0 : dx0,
      ady = dy0 < 0 ? -dy0 : dy0;
    const vertical = ady > adx;
    const aMajor = vertical ? ady : adx;
    if (aMajor < 0.24) continue;
    const m = vertical ? dx0 / dy0 : dy0 / dx0;
    if (m > 0.55 || m < -0.55) continue;
    const x0 = ((i & 255) + t1) * INV256,
      y0 = ((i >> 8) + t2) * INV256;
    const b = vertical ? x0 - m * y0 : y0 - m * x0,
      mid = b + 0.5 * m;
    const dist = mid >= 0.5 ? mid - 0.5 : 0.5 - mid;
    if (dist < 0.15) continue;
    const slot = (vertical ? 2 : 0) + (mid > 0.5 ? 1 : 0);
    const w = 0.2 + dist;
    const score = (aMajor * (w * w)) / (1 + 0.05 * Math.exp(-v));
    const cur = edges[slot];
    if (!cur) edges[slot] = { m, b, score };
    else if (cur.score < score) {
      cur.m = m;
      cur.b = b;
      cur.score = score;
    }
  }
  return [
    [0, 2],
    [0, 3],
    [1, 3],
    [1, 2],
  ].map(([row, col]) => {
    const a = edges[row] || { m: 0, b: row ? 0.96 : 0.04 },
      b = edges[col] || { m: 0, b: col === 3 ? 0.96 : 0.04 };
    const x = (b.m * a.b + b.b) / (1 - b.m * a.m);
    const y = a.m * x + a.b;
    return [x < 0 ? 0 : x > 1 ? 1 : x, y < 0 ? 0 : y > 1 ? 1 : y];
  });
}

// Sum as (1 + g*s) + h*t and x + ax*s + ex*t, then round like Math.round. Reordering the sums
// or rounding with (v + 0.5) | 0 picks a neighboring pixel on exact half-pixel ties.
// (v + HALF) | 0 equals Math.round(v) for -0.5 <= v < 2^31, which covers clamped corners.
const HALF = 0.49999999999999994;
function rectifyRaw(srcW, w, k, x, y, ax, ex, by, fy0, g, h, data, outData, src32, out32) {
  const w1 = w - 1,
    k1 = k - 1;
  if (src32) {
    let outIdx = 0;
    for (let j = 0; j < k; j++) {
      const t = j / k1;
      const rowZ = h * t,
        rowX = ex * t,
        rowY = fy0 * t;
      for (let i = 0; i < w; i++) {
        const s = i / w1;
        const z = 1 + g * s + rowZ;
        const px = ((x + ax * s + rowX) / z + HALF) | 0;
        const py = ((y + by * s + rowY) / z + HALF) | 0;
        out32[outIdx++] = src32[py * srcW + px];
      }
    }
    return;
  }
  let index = 0;
  for (let j = 0; j < k; j++) {
    const t = j / k1;
    const rowZ = h * t,
      rowX = ex * t,
      rowY = fy0 * t;
    for (let i = 0; i < w; i++, index += 4) {
      const s = i / w1;
      const z = 1 + g * s + rowZ;
      const px = Math.round((x + ax * s + rowX) / z),
        py = Math.round((y + by * s + rowY) / z);
      const offset = (py * srcW + px) << 2;
      outData[index] = data[offset];
      outData[index + 1] = data[offset + 1];
      outData[index + 2] = data[offset + 2];
      outData[index + 3] = data[offset + 3];
    }
  }
}

function rectifyClean(srcW, w, k, x, y, ax, ex, by, fy0, g, h, data, outData, src32, out32) {
  const w1 = w - 1,
    k1 = k - 1;
  // Use local paper brightness to normalize uneven lighting while retaining colored ink.
  const stride = Math.ceil(w / 48),
    rows = Math.ceil(k / 48),
    light = new Uint8Array(stride * rows);
  const fxArr = new Float64Array(w),
    omfxArr = new Float64Array(w);
  for (let i = 0; i < w; i++) {
    const sx = i / 48 - 0.5;
    const sxc = sx > 0 ? sx : 0;
    const fx = sxc - (sxc | 0);
    fxArr[i] = fx;
    omfxArr[i] = 1 - fx;
  }
  const lut = new Uint8ClampedArray(256);
  let lutDenom = -1;
  const headEnd = 24 < w ? 24 : w;

  // Band-fuse warp + shadow softening in 48-row tiles so rectified pixels stay hot in L2 cache.
  let cleanedUntil = 0;
  for (let tr = 0; tr < rows; tr++) {
    const jStart = tr * 48,
      jEnd = jStart + 48 < k ? jStart + 48 : k;
    const tileRowOff = tr * stride;
    if (src32) {
      for (let j = jStart; j < jEnd; j++) {
        const t = j / k1;
        const rowZ = h * t,
          rowX = ex * t,
          rowY = fy0 * t;
        let outIdx = j * w;
        for (let tx = 0; tx < stride; tx++) {
          const iStart = tx * 48;
          const iEnd = iStart + 48 < w ? iStart + 48 : w;
          let cellMax = light[tileRowOff + tx];
          if (cellMax === 255) {
            for (let i = iStart; i < iEnd; i++) {
              const s = i / w1;
              const z = 1 + g * s + rowZ;
              const px = ((x + ax * s + rowX) / z + HALF) | 0;
              const py = ((y + by * s + rowY) / z + HALF) | 0;
              out32[outIdx++] = src32[py * srcW + px];
            }
          } else {
            for (let i = iStart; i < iEnd; i++) {
              const s = i / w1;
              const z = 1 + g * s + rowZ;
              const px = ((x + ax * s + rowX) / z + HALF) | 0;
              const py = ((y + by * s + rowY) / z + HALF) | 0;
              const pix = src32[py * srcW + px];
              out32[outIdx++] = pix;
              const r = pix & 255;
              if (r > cellMax) {
                const g0 = (pix >>> 8) & 255;
                if (g0 > cellMax) {
                  const b0 = (pix >>> 16) & 255;
                  if (b0 > cellMax) cellMax = r < g0 ? (r < b0 ? r : b0) : g0 < b0 ? g0 : b0;
                }
              }
            }
            light[tileRowOff + tx] = cellMax;
          }
        }
      }
    } else {
      for (let j = jStart; j < jEnd; j++) {
        const t = j / k1;
        const rowZ = h * t,
          rowX = ex * t,
          rowY = fy0 * t;
        let index = (j * w) << 2;
        for (let tx = 0; tx < stride; tx++) {
          const iStart = tx * 48;
          const iEnd = iStart + 48 < w ? iStart + 48 : w;
          let cellMax = light[tileRowOff + tx];
          for (let i = iStart; i < iEnd; i++, index += 4) {
            const s = i / w1;
            const z = 1 + g * s + rowZ;
            const px = Math.round((x + ax * s + rowX) / z),
              py = Math.round((y + by * s + rowY) / z);
            const offset = (py * srcW + px) << 2;
            const r = data[offset],
              g0 = data[offset + 1],
              b0 = data[offset + 2];
            outData[index] = r;
            outData[index + 1] = g0;
            outData[index + 2] = b0;
            outData[index + 3] = data[offset + 3];
            const m = r < g0 ? (r < b0 ? r : b0) : g0 < b0 ? g0 : b0;
            if (m > cellMax) cellMax = m;
          }
          light[tileRowOff + tx] = cellMax;
        }
      }
    }
    // Interpolate between tile centers so a shadow does not turn into visible blocks.
    const readyEnd = tr === rows - 1 ? k : Math.min(k, tr * 48 + 25);
    for (let j = cleanedUntil; j < readyEnd; j++) {
      const sy = j / 48 - 0.5;
      const syc = sy > 0 ? sy : 0;
      const top = syc | 0;
      const fy = syc - top,
        omfy = 1 - fy;
      const bottom = fy === 0 ? top : top + 1 < rows ? top + 1 : rows - 1;
      const topOff = top * stride,
        botOff = bottom * stride;
      let pixIdx = j * w;
      let idx = pixIdx << 2;
      {
        const bg = light[topOff] * omfy + light[botOff] * fy;
        const denom = bg > 100 ? bg : 100;
        const hi = Math.ceil(denom * 0.983);
        if (out32) {
          if (denom === lutDenom) {
            for (let i = 0; i < headEnd; i++, pixIdx++) {
              const pix = out32[pixIdx];
              out32[pixIdx] =
                (pix & 0xff000000) |
                (lut[(pix >>> 16) & 255] << 16) |
                (lut[(pix >>> 8) & 255] << 8) |
                lut[pix & 255];
            }
            idx = pixIdx << 2;
          } else {
            for (let i = 0; i < headEnd; i++, pixIdx++, idx += 4) {
              const pix = out32[pixIdx];
              const r = pix & 255,
                g0 = (pix >>> 8) & 255,
                b0 = (pix >>> 16) & 255;
              if (r >= hi && g0 >= hi && b0 >= hi) {
                out32[pixIdx] = pix | 0x00ffffff;
              } else {
                outData[idx] = r >= hi ? 255 : ((r * 266) / denom - 30) * 1.1;
                outData[idx + 1] = g0 >= hi ? 255 : ((g0 * 266) / denom - 30) * 1.1;
                outData[idx + 2] = b0 >= hi ? 255 : ((b0 * 266) / denom - 30) * 1.1;
              }
            }
          }
        } else {
          for (let i = 0; i < headEnd; i++, pixIdx++, idx += 4) {
            outData[idx] = ((outData[idx] * 266) / denom - 30) * 1.1;
            outData[idx + 1] = ((outData[idx + 1] * 266) / denom - 30) * 1.1;
            outData[idx + 2] = ((outData[idx + 2] * 266) / denom - 30) * 1.1;
          }
        }
      }
      let i = headEnd;
      for (let l = 0; i < w; ) {
        const rIdx = l + 1 < stride ? l + 1 : stride - 1;
        const tl = light[topOff + l],
          trv = light[topOff + rIdx],
          bl = light[botOff + l],
          br = light[botOff + rIdx];
        if ((tl === trv && bl === br) || (tl <= 100 && trv <= 100 && bl <= 100 && br <= 100)) {
          const dark = tl <= 100 && trv <= 100 && bl <= 100 && br <= 100;
          let lEnd = l + 1;
          while (lEnd < stride) {
            const nr = lEnd + 1 < stride ? lEnd + 1 : stride - 1;
            const ntl = light[topOff + lEnd],
              ntr = light[topOff + nr],
              nbl = light[botOff + lEnd],
              nbr = light[botOff + nr];
            if (dark ? ntl <= 100 && ntr <= 100 && nbl <= 100 && nbr <= 100 : ntl === tl && ntr === tl && nbl === bl && nbr === bl) {
              lEnd++;
            } else break;
          }
          const spanEnd = lEnd * 48 + 24;
          const iEnd = spanEnd < w ? spanEnd : w;
          const denom = dark ? 100 : Math.max(100, tl * omfy + bl * fy);
          if (iEnd - i >= 96 || denom === lutDenom) {
            if (denom !== lutDenom) {
              lutDenom = denom;
              for (let v0 = 0; v0 < 256; v0++) lut[v0] = ((v0 * 266) / denom - 30) * 1.1;
            }
            if (out32) {
              for (; i < iEnd; i++, pixIdx++) {
                const pix = out32[pixIdx];
                out32[pixIdx] =
                  (pix & 0xff000000) |
                  (lut[(pix >>> 16) & 255] << 16) |
                  (lut[(pix >>> 8) & 255] << 8) |
                  lut[pix & 255];
              }
              idx = pixIdx << 2;
            } else {
              for (; i < iEnd; i++, pixIdx++, idx += 4) {
                outData[idx] = lut[outData[idx]];
                outData[idx + 1] = lut[outData[idx + 1]];
                outData[idx + 2] = lut[outData[idx + 2]];
              }
            }
          } else {
            const hi = Math.ceil(denom * 0.983);
            if (out32) {
              for (; i < iEnd; i++, pixIdx++, idx += 4) {
                const pix = out32[pixIdx];
                const r = pix & 255,
                  g0 = (pix >>> 8) & 255,
                  b0 = (pix >>> 16) & 255;
                if (r >= hi && g0 >= hi && b0 >= hi) {
                  out32[pixIdx] = pix | 0x00ffffff;
                } else {
                  outData[idx] = r >= hi ? 255 : ((r * 266) / denom - 30) * 1.1;
                  outData[idx + 1] = g0 >= hi ? 255 : ((g0 * 266) / denom - 30) * 1.1;
                  outData[idx + 2] = b0 >= hi ? 255 : ((b0 * 266) / denom - 30) * 1.1;
                }
              }
            } else {
              for (; i < iEnd; i++, pixIdx++, idx += 4) {
                outData[idx] = ((outData[idx] * 266) / denom - 30) * 1.1;
                outData[idx + 1] = ((outData[idx + 1] * 266) / denom - 30) * 1.1;
                outData[idx + 2] = ((outData[idx + 2] * 266) / denom - 30) * 1.1;
              }
            }
          }
          l = lEnd;
        } else {
          const spanEnd = (l + 1) * 48 + 24;
          const iEnd = spanEnd < w ? spanEnd : w;
          const maxBg = Math.max(tl, trv, bl, br);
          const spanHi = Math.ceil((maxBg > 100 ? maxBg : 100) * 0.983);
          const minBg = Math.min(tl, trv, bl, br);
          const spanLo = Math.floor((minBg > 100 ? minBg : 100) * 0.114);
          if (out32) {
            for (; i < iEnd; i++, pixIdx++, idx += 4) {
              const pix = out32[pixIdx];
              const r = pix & 255,
                g0 = (pix >>> 8) & 255,
                b0 = (pix >>> 16) & 255;
              if (r >= spanHi && g0 >= spanHi && b0 >= spanHi) {
                out32[pixIdx] = pix | 0x00ffffff;
                continue;
              }
              const fx = fxArr[i],
                omfx = omfxArr[i];
              const bg = (tl * omfx + trv * fx) * omfy + (bl * omfx + br * fx) * fy;
              const denom = bg > 100 ? bg : 100;
              outData[idx] = r >= spanHi ? 255 : r <= spanLo ? 0 : ((r * 266) / denom - 30) * 1.1;
              outData[idx + 1] = g0 >= spanHi ? 255 : g0 <= spanLo ? 0 : ((g0 * 266) / denom - 30) * 1.1;
              outData[idx + 2] = b0 >= spanHi ? 255 : b0 <= spanLo ? 0 : ((b0 * 266) / denom - 30) * 1.1;
            }
          } else {
            for (; i < iEnd; i++, pixIdx++, idx += 4) {
              const fx = fxArr[i],
                omfx = omfxArr[i];
              const bg = (tl * omfx + trv * fx) * omfy + (bl * omfx + br * fx) * fy;
              const denom = bg > 100 ? bg : 100;
              outData[idx] = ((outData[idx] * 266) / denom - 30) * 1.1;
              outData[idx + 1] = ((outData[idx + 1] * 266) / denom - 30) * 1.1;
              outData[idx + 2] = ((outData[idx + 2] * 266) / denom - 30) * 1.1;
            }
          }
          l++;
        }
      }
    }
    cleanedUntil = readyEnd;
  }
}

// Unit square to source quadrilateral. Reject folded or degenerate selections.
export function rectify(src, points, dst, clean) {
  const srcW = src.width,
    srcH = src.height;
  const p = points.map(([x, y]) => [x * (srcW - 1), y * (srcH - 1)]);
  const lengths = p.map(([x, y], i) => {
    const [a, b] = p[(i + 1) % 4],
      [c, d] = p[(i + 2) % 4];
    if ((a - x) * (d - y) - (b - y) * (c - x) < 4)
      throw Object.assign(Error("Keep corners in clockwise order with space between them."), { code: "bad_format" });
    return Math.hypot(a - x, b - y);
  });
  const [[x, y], [a, b], [c, d], [e, f]] = p;
  const det = (a - c) * (f - d) - (e - c) * (b - d),
    u = x - a + c - e,
    v = y - b + d - f;
  const g = (u * (f - d) - v * (e - c)) / det,
    h = (v * (a - c) - u * (b - d)) / det;
  const width = Math.max(lengths[0], lengths[2]),
    height = Math.max(lengths[1], lengths[3]);
  const scale = Math.min(1, 2400 / Math.max(width, height));
  const w = (dst.width = Math.max(2, Math.round(width * scale))),
    k = (dst.height = Math.max(2, Math.round(height * scale)));
  const data = src.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, srcW, srcH).data,
    ctx = dst.getContext("2d", { willReadFrequently: true }),
    out = ctx.createImageData(w, k),
    outData = out.data;
  const ax = (1 + g) * a - x,
    ex = (1 + h) * e - x,
    by = (1 + g) * b - y,
    fy0 = (1 + h) * f - y;
  const use32 =
    LE &&
    data.buffer instanceof ArrayBuffer &&
    (data.byteOffset & 3) === 0 &&
    outData.buffer instanceof ArrayBuffer &&
    (outData.byteOffset & 3) === 0;
  const src32 = use32 ? new Uint32Array(data.buffer, data.byteOffset, srcW * srcH) : null;
  const out32 = use32 ? new Uint32Array(outData.buffer, outData.byteOffset, w * k) : null;
  if (clean) rectifyClean(srcW, w, k, x, y, ax, ex, by, fy0, g, h, data, outData, src32, out32);
  else rectifyRaw(srcW, w, k, x, y, ax, ex, by, fy0, g, h, data, outData, src32, out32);
  ctx.putImageData(out, 0, 0);
}

// Whiteboard telemetry. Listeners only observe the existing handlers and never
// read positions, pixels or key text beyond "is this an arrow key".
const TOOL = "whiteboard";
const clock = () => globalThis.performance?.now?.() ?? Date.now();

// One "board.corner_drag" per finished pointer gesture on a corner handle and
// one "board.corner_nudge" per focus visit that moved a corner with arrow keys.
export function watchCorners(handles) {
  try {
    handles.forEach((handle, index) => {
      let start = null,
        moved = false,
        nudges = 0;
      const end = () => {
        if (start === null) return;
        if (moved) control("board.corner_drag", { tool: TOOL, index, drag: true, drag_ms: clock() - start });
        start = null;
        moved = false;
      };
      handle.addEventListener("pointerdown", () => {
        start = clock();
        moved = false;
      });
      handle.addEventListener("pointermove", () => {
        if (start !== null) moved = true;
      });
      for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) handle.addEventListener(type, end);
      handle.addEventListener("keydown", (e) => {
        if (typeof e.key === "string" && e.key.startsWith("Arrow")) nudges++;
      });
      handle.addEventListener("blur", () => {
        if (nudges) control("board.corner_nudge", { tool: TOOL, index, count: nudges });
        nudges = 0;
      });
    });
  } catch {}
}

// "board.finish" when a person picks Soften shadows (on: true) or Original color.
export function watchFinish(select) {
  try {
    select.addEventListener("change", () => control("board.finish", { tool: TOOL, on: select.value === "clean" }));
  } catch {}
}

// Report a straighten failure that happens outside a run (a finish change),
// with the original error. Runs already report their own failures.
export function boardFailed(err) {
  reportError("output", err, { tool: TOOL });
}
