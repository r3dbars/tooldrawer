// Synthetic files for the chosen-file iPhone proof, and the measurements that compare each
// tool's saved result with what the file should give. Every input is made here from fixed
// numbers, so its correct result is known exactly: the words that were spoken, the subject's
// pixel mask, the clean speech under the noise, the picture before it was enlarged.
// Pure functions, unit tested in tests/qa-iphone-files.test.mjs.
import { deflateSync } from "node:zlib";
import { parseWav } from "./voice-wav.mjs";

// A fixed fictional sentence for Speech to Text and the clean speech under Audio Enhancer's noise.
export const TRANSCRIBE_TEXT = "Marta packed seven blue lanterns into the wagon before the river fog rolled across the quiet meadow.";
export const CLEAN_TEXT = "Please bring the copper kettle and two warm blankets to the cabin by the lake tonight.";

// Small seeded generator, so every run builds the same bytes.
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---- Encoders.

const CRC = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(buf) {
  let c = -1;
  for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

// RGBA to an 8-bit RGBA PNG.
export function encodePng({ width, height, rgba }) {
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(raw, y * (1 + width * 4) + 1);
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length);
    out.write(type, 4, "ascii");
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

// Float samples in [-1, 1] to a 16-bit PCM mono WAV.
export function encodeWav(samples, rate) {
  const data = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), i * 2);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0, "ascii");
  h.writeUInt32LE(36 + data.length, 4);
  h.write("WAVEfmt ", 8, "ascii");
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36, "ascii");
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

// A 16-bit PCM WAV to mono floats, averaging channels.
export function readPcm(buf) {
  const w = parseWav(buf);
  if (w.problems.length || w.fmt.format !== 1 || w.fmt.bits !== 16) throw Error("not a 16-bit PCM WAV");
  const ch = w.fmt.channels, n = Math.floor((w.data.end - w.data.start) / 2 / ch), out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let c = 0; c < ch; c++) s += buf.readInt16LE(w.data.start + 2 * (i * ch + c));
    out[i] = s / ch / 32768;
  }
  return { rate: w.fmt.sample_rate, channels: ch, samples: out };
}

// ---- Pictures.

const clamp = v => v < 0 ? 0 : v > 255 ? 255 : Math.round(v);

// A teal mug with a handle on a striped, graded backdrop, at an odd size. The subject mask is
// the shape itself, so the cutout's alpha can be scored pixel by pixel.
export function cutoutPicture(width = 641, height = 481) {
  const rgba = new Uint8ClampedArray(width * height * 4), mask = new Uint8Array(width * height);
  const cx = width * 0.47, top = height * 0.27, bottom = height * 0.82, half = width * 0.17, r = 26;
  const hx = cx + half, hy = (top + bottom) / 2 - 8, outer = height * 0.15, inner = outer * 0.58;
  const inBody = (x, y) => {
    if (x < cx - half || x > cx + half || y < top || y > bottom) return false;
    const dx = Math.max(cx - half + r - x, 0, x - (cx + half - r)), dy = Math.max(top + r - y, 0, y - (bottom - r));
    return dx * dx + dy * dy <= r * r;
  };
  const inHandle = (x, y) => {
    const d = Math.hypot(x - hx, y - hy);
    return x > hx - 4 && d <= outer && d >= inner;
  };
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x, o = i * 4, px = x + 0.5, py = y + 0.5;
    let c;
    if (inBody(px, py)) {
      // Cylindrical shading: brightest a little left of center, a darker rim band at the top.
      const u = (px - cx) / half, light = 0.55 + 0.45 * Math.cos((u + 0.3) * 1.25), rim = py < top + 16 ? 0.78 : 1;
      c = [30 + 40 * light * rim, 120 + 95 * light * rim, 125 + 90 * light * rim];
      mask[i] = 1;
    } else if (inHandle(px, py)) {
      const t = (Math.hypot(px - hx, py - hy) - inner) / (outer - inner), light = 0.6 + 0.4 * Math.sin(t * Math.PI);
      c = [25 + 40 * light, 105 + 90 * light, 112 + 85 * light];
      mask[i] = 1;
    } else {
      // Warm-to-cool vertical grade with faint diagonal stripes.
      const g = y / height, stripe = ((x + y) >> 4) & 1 ? 7 : 0;
      c = [236 - 28 * g + stripe, 228 - 10 * g + stripe, 214 + 14 * g + stripe];
    }
    rgba[o] = clamp(c[0]); rgba[o + 1] = clamp(c[1]); rgba[o + 2] = clamp(c[2]); rgba[o + 3] = 255;
  }
  return { width, height, rgba, mask };
}

// A detailed picture at an odd size for the upscaler: color grades, rings, a fine checker,
// thin diagonal strokes and soft dots, all at frequencies a 3x enlargement must keep.
export function detailPicture(width = 211, height = 157) {
  const rgba = new Uint8ClampedArray(width * height * 4), rand = rng(7);
  const dots = Array.from({ length: 14 }, () => [rand() * width, rand() * height, 4 + rand() * 10, rand() * 360]);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const o = (y * width + x) * 4, px = x + 0.5, py = y + 0.5;
    let r = 60 + 150 * (px / width), g = 70 + 120 * (py / height), b = 180 - 110 * (px / width);
    const ring = Math.sin(Math.hypot(px - width * 0.3, py - height * 0.4) / 2.2);
    r += 35 * ring; g += 35 * ring; b += 35 * ring;
    if (px > width * 0.62 && py < height * 0.45 && ((x >> 2) + (y >> 2)) & 1) { r -= 70; g -= 70; b -= 70; }
    if (py > height * 0.55 && Math.abs(((px - py * 0.7) % 9 + 9) % 9 - 4.5) < 1.1) { r = 245; g = 240; b = 230; }
    for (const [dx, dy, rad, hue] of dots) {
      const d = Math.hypot(px - dx, py - dy);
      if (d < rad) {
        const k = 1 - d / rad;
        r += k * 90 * Math.cos(hue); g += k * 90 * Math.cos(hue + 2.1); b += k * 90 * Math.cos(hue + 4.2);
      }
    }
    rgba[o] = clamp(r); rgba[o + 1] = clamp(g); rgba[o + 2] = clamp(b); rgba[o + 3] = 255;
  }
  return { width, height, rgba };
}

// ---- Audio.

// Clean 24 kHz speech raised to 48 kHz (linear), normalized to a -6 dBFS peak, with `lead`
// and `tail` seconds of room around it, plus seeded white noise at `noiseDbfs` RMS over the
// whole clip. Returns the clean and noisy tracks and where the speech sits.
export function noisyClip(speech24k, { lead = 1.5, tail = 1, noiseDbfs = -32, seed = 11 } = {}) {
  const rate = 48000, up = new Float32Array(speech24k.length * 2);
  for (let i = 0; i < speech24k.length; i++) {
    up[2 * i] = speech24k[i];
    up[2 * i + 1] = i + 1 < speech24k.length ? (speech24k[i] + speech24k[i + 1]) / 2 : speech24k[i];
  }
  let peak = 0;
  for (const v of up) peak = Math.max(peak, Math.abs(v));
  const gain = peak ? 0.5 / peak : 1, start = Math.round(lead * rate);
  const clean = new Float32Array(start + up.length + Math.round(tail * rate));
  for (let i = 0; i < up.length; i++) clean[start + i] = up[i] * gain;
  const rand = rng(seed), sigma = 10 ** (noiseDbfs / 20), noisy = new Float32Array(clean.length);
  for (let i = 0; i < clean.length; i++) {
    // Box-Muller, Gaussian noise with RMS sigma.
    const n = Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());
    noisy[i] = clean[i] + sigma * n;
  }
  return { rate, clean, noisy, speech: [start, start + up.length], noise_dbfs: noiseDbfs };
}

const rmsDb = (x, a, b) => {
  let s = 0;
  for (let i = a; i < b; i++) s += x[i] * x[i];
  const r = Math.sqrt(s / Math.max(1, b - a));
  return r > 0 ? Math.round(2000 * Math.log10(r)) / 100 : -120;
};

// Pearson correlation of x against y over [a, b), with x shifted by `lag` samples.
function corr(x, y, a, b, lag) {
  let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, n = 0;
  for (let i = a; i < b; i++) {
    const j = i + lag;
    if (j < 0 || j >= x.length) continue;
    const u = x[j], v = y[i];
    sx += u; sy += v; sxx += u * u; syy += v * v; sxy += u * v; n++;
  }
  const den = Math.sqrt((sxx - sx * sx / n) * (syy - sy * sy / n));
  return den ? (sxy - sx * sy / n) / den : 0;
}

// Compare the enhanced track with the known clean and noisy tracks. The noise-only room before
// and after the speech gives the noise floor; over the speech, the enhanced track should follow
// the clean speech (best lag within +-maxLagMs) at least as well as the noisy input did.
export function cleanCompare(out, clip, maxLagMs = 30) {
  const { rate, clean, noisy, speech: [s0, s1] } = clip;
  const pad = Math.round(0.25 * rate);
  // Noise-only windows, skipping the first and last 250 ms of each so a denoiser's start-up
  // and the speech edges do not count.
  const rooms = [[pad, s0 - pad], [s1 + pad, clean.length - pad]].filter(([a, b]) => b - a > rate * 0.2);
  const floor = x => {
    let s = 0, n = 0;
    for (const [a, b] of rooms) for (let i = a; i < Math.min(b, x.length); i++) { s += x[i] * x[i]; n++; }
    return n ? Math.round(1000 * Math.log10(s / n + 1e-24)) / 100 : null;
  };
  const maxLag = Math.round(maxLagMs * rate / 1000);
  let best = { r: -2, lag: 0 };
  for (let lag = -maxLag; lag <= maxLag; lag += 4) {
    const r = corr(out, clean, s0, s1, lag);
    if (r > best.r) best = { r, lag };
  }
  for (let lag = best.lag - 3; lag <= best.lag + 3; lag++) {
    const r = corr(out, clean, s0, s1, lag);
    if (r > best.r) best = { r, lag };
  }
  const r3 = x => Math.round(x * 1000) / 1000;
  return { samples: out.length, input_samples: clean.length, rate,
    noise_floor_in_dbfs: floor(noisy), noise_floor_out_dbfs: floor(out),
    speech_in_dbfs: rmsDb(noisy, s0, s1), speech_out_dbfs: rmsDb(out, s0, s1),
    corr_clean_out: r3(best.r), corr_clean_in: r3(corr(noisy, clean, s0, s1, 0)), lag_ms: Math.round(best.lag / rate * 1e4) / 10 };
}

// ---- Cutout and upscale scores.

// Intersection over union of the cutout's alpha (>= 128 counts as subject) with the known mask,
// plus how much of the backdrop stayed and how much of the subject was lost.
export function maskIou({ width, height, rgba }, truth) {
  if (width !== truth.width || height !== truth.height) return { width, height, iou: null };
  let both = 0, either = 0, kept = 0, lost = 0, back = 0, subj = 0;
  for (let i = 0; i < width * height; i++) {
    const a = rgba[i * 4 + 3] >= 128, m = truth.mask[i] === 1;
    if (a && m) both++;
    if (a || m) either++;
    if (m) { subj++; if (!a) lost++; } else { back++; if (a) kept++; }
  }
  const f = x => Math.round(x * 1e4) / 1e4;
  return { width, height, iou: f(either ? both / either : 0), backdrop_kept: f(back ? kept / back : 0),
    subject_lost: f(subj ? lost / subj : 1), subject_fraction: f(subj / (width * height)) };
}
