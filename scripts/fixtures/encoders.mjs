// Pure-Node deterministic binary encoders, pixel/audio/PDF primitives, and bitexact
// ffmpeg/ffprobe wrappers for the ToolDrawer versioned fixture suite.
// Zero npm dependencies so generation and validation run in any checkout and stay
// byte-for-byte deterministic across runs.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { deflateSync, inflateSync } from "node:zlib";

// ---- Hashing & deterministic PRNG -------------------------------------------

export function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

export function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seededSigned(seed) {
  const next = mulberry32(seed);
  return () => next() * 2 - 1;
}

// ---- CRC32 & Pure-JS PNG encoder / decoder ----------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

/**
 * Encodes an RGBA or Grayscale buffer to a deterministic PNG (no timestamps,
 * fixed zlib compression level). colorType: 6 = RGBA, 2 = RGB, 0 = Gray8.
 */
export function encodePng(width, height, pixels, colorType = 6) {
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 1;
  const stride = width * channels;
  if (pixels.length !== stride * height) {
    throw new Error(`PNG buffer length ${pixels.length} does not match ${width}x${height}x${channels}`);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = colorType;
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // non-interlaced

  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    raw.set(pixels.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    PNG_SIG,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/**
 * Independent PNG parser for validation. Checks signature, chunk CRCs, IHDR,
 * and decompresses IDAT scanlines (supports 8-bit Gray, RGB, Gray+Alpha, RGBA).
 */
export function parsePng(buffer) {
  if (buffer.length < 33 || !buffer.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error("Invalid PNG signature");
  }
  let offset = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0;
  const idatChunks = [];
  let sawIhdr = false, sawIend = false;
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buffer.length) throw new Error(`Truncated PNG chunk ${type}`);
    const expectedCrc = buffer.readUInt32BE(dataEnd);
    const actualCrc = crc32(buffer.subarray(offset + 4, dataEnd));
    if (expectedCrc !== actualCrc) throw new Error(`CRC mismatch in PNG chunk ${type}`);
    const data = buffer.subarray(dataStart, dataEnd);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      sawIhdr = true;
    } else if (type === "IDAT") {
      idatChunks.push(data);
    } else if (type === "IEND") {
      sawIend = true;
      break;
    }
    offset = dataEnd + 4;
  }
  if (!sawIhdr || !sawIend || !idatChunks.length) throw new Error("Incomplete PNG structure");
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  if (!channels || bitDepth !== 8) {
    return { width, height, bitDepth, colorType, hasAlpha: colorType === 4 || colorType === 6, pixels: null };
  }
  const inflated = inflateSync(Buffer.concat(idatChunks));
  const stride = width * channels;
  if (inflated.length !== (stride + 1) * height) {
    throw new Error(`Unexpected PNG scanline length: ${inflated.length}`);
  }
  const pixels = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = inflated[y * (stride + 1)];
    const srcOff = y * (stride + 1) + 1;
    const dstOff = y * stride;
    for (let i = 0; i < stride; i++) {
      const x = inflated[srcOff + i];
      const a = i >= channels ? pixels[dstOff + i - channels] : 0;
      const b = y > 0 ? pixels[dstOff - stride + i] : 0;
      const c = y > 0 && i >= channels ? pixels[dstOff - stride + i - channels] : 0;
      let val;
      if (filter === 0) val = x;
      else if (filter === 1) val = (x + a) & 0xff;
      else if (filter === 2) val = (x + b) & 0xff;
      else if (filter === 3) val = (x + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) val = (x + paeth(a, b, c)) & 0xff;
      else throw new Error(`Unknown PNG filter ${filter}`);
      pixels[dstOff + i] = val;
    }
  }
  return { width, height, bitDepth, colorType, channels, hasAlpha: colorType === 4 || colorType === 6, pixels };
}

// ---- Deterministic pure-JS RGBA surface & 5x7 bitmap font -------------------

export class Surface {
  constructor(width, height, fill = [0, 0, 0, 0]) {
    this.width = width;
    this.height = height;
    this.data = new Uint8Array(width * height * 4);
    if (fill[0] || fill[1] || fill[2] || fill[3]) this.fillRect(0, 0, width, height, fill);
  }

  blendPixel(x, y, [r, g, b, a = 255], coverage = 1) {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height || coverage <= 0) return;
    const sa = (a / 255) * Math.max(0, Math.min(1, coverage));
    if (sa <= 0) return;
    const idx = (y * this.width + x) * 4;
    const da = this.data[idx + 3] / 255;
    const outA = sa + da * (1 - sa);
    if (outA <= 0) return;
    this.data[idx] = Math.round((r * sa + this.data[idx] * da * (1 - sa)) / outA);
    this.data[idx + 1] = Math.round((g * sa + this.data[idx + 1] * da * (1 - sa)) / outA);
    this.data[idx + 2] = Math.round((b * sa + this.data[idx + 2] * da * (1 - sa)) / outA);
    this.data[idx + 3] = Math.round(outA * 255);
  }

  setPixel(x, y, [r, g, b, a = 255]) {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    const idx = (y * this.width + x) * 4;
    this.data[idx] = r;
    this.data[idx + 1] = g;
    this.data[idx + 2] = b;
    this.data[idx + 3] = a;
  }

  pixelAt(x, y) {
    const idx = (y * this.width + x) * 4;
    return [this.data[idx], this.data[idx + 1], this.data[idx + 2], this.data[idx + 3]];
  }

  fillRect(x0, y0, w, h, color) {
    const minX = Math.max(0, Math.floor(x0));
    const minY = Math.max(0, Math.floor(y0));
    const maxX = Math.min(this.width, Math.ceil(x0 + w));
    const maxY = Math.min(this.height, Math.ceil(y0 + h));
    for (let y = minY; y < maxY; y++) {
      for (let x = minX; x < maxX; x++) this.blendPixel(x, y, color, 1);
    }
  }

  fillGradientY(cTop, cBot) {
    for (let y = 0; y < this.height; y++) {
      const t = this.height > 1 ? y / (this.height - 1) : 0;
      const c = [
        Math.round(cTop[0] + (cBot[0] - cTop[0]) * t),
        Math.round(cTop[1] + (cBot[1] - cTop[1]) * t),
        Math.round(cTop[2] + (cBot[2] - cTop[2]) * t),
        255,
      ];
      for (let x = 0; x < this.width; x++) this.setPixel(x, y, c);
    }
  }

  fillEllipse(cx, cy, rx, ry, color) {
    const minX = Math.max(0, Math.floor(cx - rx - 1));
    const maxX = Math.min(this.width - 1, Math.ceil(cx + rx + 1));
    const minY = Math.max(0, Math.floor(cy - ry - 1));
    const maxY = Math.min(this.height - 1, Math.ceil(cy + ry + 1));
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const dx = (x + 0.5 - cx) / rx;
        const dy = (y + 0.5 - cy) / ry;
        const d = Math.hypot(dx, dy);
        if (d <= 1) {
          const edge = Math.min(1, (1 - d) * Math.min(rx, ry));
          this.blendPixel(x, y, color, edge);
        }
      }
    }
  }

  fillRoundRect(x0, y0, w, h, radius, color) {
    const r = Math.min(radius, w / 2, h / 2);
    const minX = Math.max(0, Math.floor(x0));
    const maxX = Math.min(this.width - 1, Math.ceil(x0 + w));
    const minY = Math.max(0, Math.floor(y0));
    const maxY = Math.min(this.height - 1, Math.ceil(y0 + h));
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const px = x + 0.5, py = y + 0.5;
        if (px < x0 || px > x0 + w || py < y0 || py > y0 + h) continue;
        const cx = Math.max(x0 + r, Math.min(x0 + w - r, px));
        const cy = Math.max(y0 + r, Math.min(y0 + h - r, py));
        const dist = Math.hypot(px - cx, py - cy);
        if (dist <= r + 0.5) {
          this.blendPixel(x, y, color, Math.min(1, r + 0.5 - dist));
        }
      }
    }
  }

  strokeRing(cx, cy, radius, thickness, color, startAngle = 0, endAngle = Math.PI * 2) {
    const half = thickness / 2;
    const outer = radius + half + 1;
    const minX = Math.max(0, Math.floor(cx - outer));
    const maxX = Math.min(this.width - 1, Math.ceil(cx + outer));
    const minY = Math.max(0, Math.floor(cy - outer));
    const maxY = Math.min(this.height - 1, Math.ceil(cy + outer));
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
        const d = Math.hypot(dx, dy);
        const diff = Math.abs(d - radius);
        if (diff > half + 0.5) continue;
        let angle = Math.atan2(dy, dx);
        if (angle < 0) angle += Math.PI * 2;
        if (endAngle - startAngle < Math.PI * 2 - 1e-4) {
          const s = ((startAngle % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
          const e = ((endAngle % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
          const inArc = s <= e ? (angle >= s && angle <= e) : (angle >= s || angle <= e);
          if (!inArc) continue;
        }
        this.blendPixel(x, y, color, Math.min(1, half + 0.5 - diff));
      }
    }
  }

  drawSegment(x0, y0, x1, y1, width, color) {
    const half = width / 2;
    const minX = Math.max(0, Math.floor(Math.min(x0, x1) - half - 1));
    const maxX = Math.min(this.width - 1, Math.ceil(Math.max(x0, x1) + half + 1));
    const minY = Math.max(0, Math.floor(Math.min(y0, y1) - half - 1));
    const maxY = Math.min(this.height - 1, Math.ceil(Math.max(y0, y1) + half + 1));
    const vx = x1 - x0, vy = y1 - y0;
    const len2 = vx * vx + vy * vy || 1;
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const t = Math.max(0, Math.min(1, ((x + 0.5 - x0) * vx + (y + 0.5 - y0) * vy) / len2));
        const dist = Math.hypot(x + 0.5 - (x0 + t * vx), y + 0.5 - (y0 + t * vy));
        if (dist <= half + 0.5) this.blendPixel(x, y, color, Math.min(1, half + 0.5 - dist));
      }
    }
  }

  drawQuadCurve(x0, y0, qx, qy, x1, y1, width, color, steps = 12) {
    let px = x0, py = y0;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps, u = 1 - t;
      const nx = u * u * x0 + 2 * u * t * qx + t * t * x1;
      const ny = u * u * y0 + 2 * u * t * qy + t * t * y1;
      this.drawSegment(px, py, nx, ny, width, color);
      px = nx;
      py = ny;
    }
  }

  compositeOver(other) {
    const out = new Surface(this.width, this.height);
    out.data.set(other.data);
    for (let y = 0; y < this.height; y++) {
      for (let x = 0; x < this.width; x++) {
        const idx = (y * this.width + x) * 4;
        const a = this.data[idx + 3];
        if (a) out.blendPixel(x, y, [this.data[idx], this.data[idx + 1], this.data[idx + 2], a], 1);
      }
    }
    return out;
  }

  extractAlphaPng() {
    const mask = new Uint8Array(this.width * this.height);
    for (let i = 0; i < mask.length; i++) mask[i] = this.data[i * 4 + 3];
    return encodePng(this.width, this.height, mask, 0);
  }

  toPng() {
    return encodePng(this.width, this.height, this.data, 6);
  }

  toRgbBuffer() {
    const rgb = new Uint8Array(this.width * this.height * 3);
    for (let i = 0, j = 0; i < this.data.length; i += 4, j += 3) {
      rgb[j] = this.data[i];
      rgb[j + 1] = this.data[i + 1];
      rgb[j + 2] = this.data[i + 2];
    }
    return rgb;
  }
}

// Compact 5x7 uppercase + digits + punctuation bitmap font for 100% OS-independent OCR/document PNGs.
const FONT_5X7 = {
  " ": [0, 0, 0, 0, 0, 0, 0],
  A: [14, 17, 17, 31, 17, 17, 17], B: [30, 17, 17, 30, 17, 17, 30], C: [14, 17, 16, 16, 16, 17, 14],
  D: [30, 17, 17, 17, 17, 17, 30], E: [31, 16, 16, 30, 16, 16, 31], F: [31, 16, 16, 30, 16, 16, 16],
  G: [14, 17, 16, 19, 17, 17, 15], H: [17, 17, 17, 31, 17, 17, 17], I: [14, 4, 4, 4, 4, 4, 14],
  J: [7, 2, 2, 2, 18, 18, 12], K: [17, 18, 20, 24, 20, 18, 17], L: [16, 16, 16, 16, 16, 16, 31],
  M: [17, 27, 21, 21, 17, 17, 17], N: [17, 25, 21, 19, 17, 17, 17], O: [14, 17, 17, 17, 17, 17, 14],
  P: [30, 17, 17, 30, 16, 16, 16], Q: [14, 17, 17, 17, 21, 18, 13], R: [30, 17, 17, 30, 20, 18, 17],
  S: [15, 16, 16, 14, 1, 1, 30], T: [31, 4, 4, 4, 4, 4, 4], U: [17, 17, 17, 17, 17, 17, 14],
  V: [17, 17, 17, 17, 17, 10, 4], W: [17, 17, 17, 21, 21, 27, 17], X: [17, 17, 10, 4, 10, 17, 17],
  Y: [17, 17, 10, 4, 4, 4, 4], Z: [31, 1, 2, 4, 8, 16, 31],
  "0": [14, 17, 19, 21, 25, 17, 14], "1": [4, 12, 4, 4, 4, 4, 14], "2": [14, 17, 1, 6, 8, 16, 31],
  "3": [30, 1, 1, 14, 1, 1, 30], "4": [2, 6, 10, 18, 31, 2, 2], "5": [31, 16, 30, 1, 1, 17, 14],
  "6": [14, 16, 30, 17, 17, 17, 14], "7": [31, 1, 2, 4, 8, 8, 8], "8": [14, 17, 17, 14, 17, 17, 14],
  "9": [14, 17, 17, 15, 1, 2, 12],
  ".": [0, 0, 0, 0, 0, 12, 12], ",": [0, 0, 0, 0, 4, 4, 8], ":": [0, 12, 12, 0, 12, 12, 0],
  "-": [0, 0, 0, 31, 0, 0, 0], "/": [1, 2, 2, 4, 8, 8, 16], "$": [4, 15, 20, 14, 5, 30, 4],
  "@": [14, 17, 23, 21, 23, 16, 14], "#": [10, 10, 31, 10, 31, 10, 10], "%": [25, 26, 2, 4, 8, 11, 19],
  "(": [2, 4, 8, 8, 8, 4, 2], ")": [8, 4, 2, 2, 2, 4, 8], "!": [4, 4, 4, 4, 4, 0, 4],
  "?": [14, 17, 1, 6, 4, 0, 4], "+": [0, 4, 4, 31, 4, 4, 0], "=": [0, 0, 31, 0, 31, 0, 0],
};

export function drawBitmapText(surface, text, x, y, scale, color) {
  const upper = text.toUpperCase();
  let cursor = x;
  for (const ch of upper) {
    const glyph = FONT_5X7[ch] ?? FONT_5X7[" "];
    for (let row = 0; row < 7; row++) {
      const bits = glyph[row];
      for (let col = 0; col < 5; col++) {
        if ((bits >> (4 - col)) & 1) {
          surface.fillRect(cursor + col * scale, y + row * scale, scale, scale, color);
        }
      }
    }
    cursor += 6 * scale;
  }
  return { x, y, width: upper.length * 6 * scale - scale, height: 7 * scale };
}

/** Exact integer box-average downsampling (e.g. 3x -> 1x) for Upscaler ground truth. */
export function downsampleBox(surface, factor) {
  const w = Math.floor(surface.width / factor);
  const h = Math.floor(surface.height / factor);
  const out = new Surface(w, h);
  const area = factor * factor;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let dy = 0; dy < factor; dy++) {
        for (let dx = 0; dx < factor; dx++) {
          const idx = ((y * factor + dy) * surface.width + (x * factor + dx)) * 4;
          r += surface.data[idx];
          g += surface.data[idx + 1];
          b += surface.data[idx + 2];
          a += surface.data[idx + 3];
        }
      }
      out.setPixel(x, y, [Math.round(r / area), Math.round(g / area), Math.round(b / area), Math.round(a / area)]);
    }
  }
  return out;
}

/** Bilinear pixel sampler for deterministic rotation/skew and book-page curvature warps. */
export function sampleBilinear(surface, fx, fy, fallback = [255, 255, 255, 255]) {
  if (fx < 0 || fy < 0 || fx >= surface.width - 1 || fy >= surface.height - 1) return fallback;
  const x0 = Math.floor(fx), y0 = Math.floor(fy);
  const dx = fx - x0, dy = fy - y0;
  const p00 = surface.pixelAt(x0, y0), p10 = surface.pixelAt(x0 + 1, y0);
  const p01 = surface.pixelAt(x0, y0 + 1), p11 = surface.pixelAt(x0 + 1, y0 + 1);
  return [0, 1, 2, 3].map((k) =>
    Math.round(
      p00[k] * (1 - dx) * (1 - dy) +
      p10[k] * dx * (1 - dy) +
      p01[k] * (1 - dx) * dy +
      p11[k] * dx * dy
    )
  );
}

// ---- WAV 16-bit PCM encoder & independent parser ----------------------------

export function encodeWavPcm16(channelsData, sampleRate) {
  const channels = Array.isArray(channelsData) ? channelsData : [channelsData];
  const numChannels = channels.length;
  const frames = channels[0].length;
  const dataBytes = frames * numChannels * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVEfmt ", 8, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * numChannels * 2, 28);
  buf.writeUInt16LE(numChannels * 2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);
  let pos = 44;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < numChannels; c++) {
      const s = Math.max(-1, Math.min(1, channels[c][i] ?? 0));
      buf.writeInt16LE(s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff), pos);
      pos += 2;
    }
  }
  return buf;
}

export function parseWavPcm16(buffer) {
  if (buffer.length < 44) throw new Error(`WAV too short: ${buffer.length} bytes`);
  if (buffer.toString("ascii", 0, 4) !== "RIFF" || buffer.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("Missing RIFF/WAVE header");
  }
  let fmt = null, data = null, offset = 12;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString("ascii", offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (start + size > buffer.length) throw new Error(`Truncated WAV chunk ${id}`);
    if (id === "fmt ") {
      fmt = {
        audioFormat: buffer.readUInt16LE(start),
        channels: buffer.readUInt16LE(start + 2),
        sampleRate: buffer.readUInt32LE(start + 4),
        bitsPerSample: buffer.readUInt16LE(start + 14),
      };
    } else if (id === "data") {
      data = buffer.subarray(start, start + size);
    }
    offset = start + size + (size & 1);
  }
  if (!fmt || !data) throw new Error("WAV missing fmt or data chunk");
  if (fmt.audioFormat !== 1 || fmt.bitsPerSample !== 16) {
    throw new Error(`Unsupported WAV PCM format=${fmt.audioFormat}, bits=${fmt.bitsPerSample}`);
  }
  const frames = Math.floor(data.length / 2 / fmt.channels);
  const mono = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let c = 0; c < fmt.channels; c++) sum += data.readInt16LE((i * fmt.channels + c) * 2) / 32768;
    mono[i] = sum / fmt.channels;
  }
  return {
    ...fmt,
    frames,
    durationSec: frames / fmt.sampleRate,
    mono,
    rms: computeRms(mono),
  };
}

export function computeRms(samples, start = 0, end = samples.length) {
  const from = Math.max(0, Math.floor(start));
  const to = Math.min(samples.length, Math.floor(end));
  if (to <= from) return 0;
  let sum = 0;
  for (let i = from; i < to; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / (to - from));
}

// ---- Pure-JS deterministic PDF 1.4 generator & parser -----------------------

function pdfEscapeText(str) {
  return str.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function buildPdfFromObjects(objects, rootId) {
  const chunks = [Buffer.from("%PDF-1.4\n%\xFF\xFF\xFF\xFF\n", "binary")];
  const offsets = [0];
  let byteOffset = chunks[0].length;
  for (let i = 0; i < objects.length; i++) {
    offsets.push(byteOffset);
    const id = i + 1;
    const header = Buffer.from(`${id} 0 obj\n`, "ascii");
    const body = Buffer.isBuffer(objects[i]) ? objects[i] : Buffer.from(objects[i], "ascii");
    const footer = Buffer.from("\nendobj\n", "ascii");
    chunks.push(header, body, footer);
    byteOffset += header.length + body.length + footer.length;
  }
  const xrefPos = byteOffset;
  const xrefLines = [`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`];
  for (let i = 1; i <= objects.length; i++) {
    xrefLines.push(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root ${rootId} 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  chunks.push(Buffer.from(xrefLines.join("") + trailer, "ascii"));
  return Buffer.concat(chunks);
}

/**
 * Generates a deterministic multi-page PDF 1.4 with embedded Helvetica text.
 * pages: Array<{ lines: Array<{ text: string, x: number, y: number, size: number }> }>
 */
export function buildTextPdf(pages) {
  const objects = [];
  const catalogId = 1;
  const pagesId = 2;
  const fontId = 3;
  objects.push(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  objects.push(""); // placeholder for /Pages
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");

  const pageIds = [];
  for (const page of pages) {
    const contentLines = ["BT"];
    for (const line of page.lines) {
      contentLines.push(`/F1 ${line.size} Tf 1 0 0 1 ${line.x} ${line.y} Tm (${pdfEscapeText(line.text)}) Tj`);
    }
    contentLines.push("ET");
    const streamStr = contentLines.join("\n");
    const contentId = objects.length + 1;
    objects.push(`<< /Length ${Buffer.byteLength(streamStr, "ascii")} >>\nstream\n${streamStr}\nendstream`);
    const pageId = objects.length + 1;
    pageIds.push(pageId);
    objects.push(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] ` +
      `/Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`
    );
  }
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;
  return buildPdfFromObjects(objects, catalogId);
}

/**
 * Generates a deterministic 1-page scanned-image-only PDF 1.4 (zero BT/ET text
 * operators, FlateDecode RGB XObject) to test OCR fallback detection.
 */
export function buildImageOnlyPdf(surface) {
  const rgb = surface.toRgbBuffer();
  const compressed = deflateSync(rgb, { level: 9 });
  const imgHeader = Buffer.from(
    `<< /Type /XObject /Subtype /Image /Width ${surface.width} /Height ${surface.height} ` +
    `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${compressed.length} >>\nstream\n`,
    "ascii"
  );
  const imgObj = Buffer.concat([imgHeader, compressed, Buffer.from("\nendstream", "ascii")]);
  const drawW = 540;
  const drawH = Math.round((surface.height / surface.width) * drawW);
  const contentStr = `q ${drawW} 0 0 ${drawH} 36 ${756 - drawH} cm /Im0 Do Q`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>",
    imgObj,
    `<< /Length ${Buffer.byteLength(contentStr, "ascii")} >>\nstream\n${contentStr}\nendstream`,
  ];
  return buildPdfFromObjects(objects, 1);
}

/** Independent structural PDF parser for validator checks. */
export function inspectPdf(buffer) {
  const text = buffer.toString("latin1");
  const hasHeader = text.startsWith("%PDF-1.");
  const hasXref = /\bxref\b/.test(text);
  const hasEof = /%%EOF\s*$/.test(text);
  const pageMatches = text.match(/\/Type\s*\/Page\b(?!s)/g) ?? [];
  const hasTextOperators = /\bBT\b[\s\S]*?\bET\b/.test(text);
  const hasImageXObject = /\/Subtype\s*\/Image\b/.test(text);
  const extractedStrings = [...text.matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj/g)]
    .map((m) => m[1].replace(/\\([()\\])/g, "$1"));
  return {
    valid: hasHeader && hasXref && hasEof && pageMatches.length > 0,
    hasHeader,
    hasXref,
    hasEof,
    pageCount: pageMatches.length,
    hasTextOperators,
    hasImageXObject,
    extractedText: extractedStrings.join("\n"),
  };
}

// ---- Bitexact ffmpeg & ffprobe helpers --------------------------------------

let cachedFfmpegAvailable = null;

export function hasFfmpeg() {
  if (cachedFfmpegAvailable !== null) return cachedFfmpegAvailable;
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    execFileSync("ffprobe", ["-version"], { stdio: "ignore" });
    cachedFfmpegAvailable = true;
  } catch {
    cachedFfmpegAvailable = false;
  }
  return cachedFfmpegAvailable;
}

export function runFfmpeg(args, options = {}) {
  return execFileSync("ffmpeg", ["-v", "error", "-y", ...args], {
    stdio: ["pipe", "pipe", "pipe"],
    maxBuffer: 64 << 20,
    ...options,
  });
}

/** Decodes any cleared audio/video file to deterministic mono float32 PCM via ffmpeg. */
export function decodeAudioMono(filePath, sampleRate) {
  const raw = runFfmpeg([
    "-i", filePath,
    "-vn", "-ac", "1", "-ar", String(sampleRate),
    "-f", "f32le", "-",
  ]);
  const copy = new Uint8Array(raw.length);
  copy.set(raw);
  return new Float32Array(copy.buffer);
}

/** Independently probes audio/video containers via ffprobe. */
export function probeMedia(filePath) {
  const out = execFileSync("ffprobe", [
    "-v", "error",
    "-show_entries", "format=format_name,duration,size",
    "-show_entries", "stream=codec_type,codec_name,width,height,sample_rate,channels,nb_frames",
    "-of", "json",
    filePath,
  ], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 8 << 20 });
  const parsed = JSON.parse(out);
  const streams = parsed.streams ?? [];
  const video = streams.find((s) => s.codec_type === "video") ?? null;
  const audio = streams.find((s) => s.codec_type === "audio") ?? null;
  return {
    formatName: parsed.format?.format_name ?? "",
    durationSec: Number(parsed.format?.duration ?? 0),
    sizeBytes: Number(parsed.format?.size ?? 0),
    hasVideo: Boolean(video),
    hasAudio: Boolean(audio),
    video: video ? { codec: video.codec_name, width: Number(video.width), height: Number(video.height) } : null,
    audio: audio ? { codec: audio.codec_name, sampleRate: Number(audio.sample_rate), channels: Number(audio.channels) } : null,
  };
}
