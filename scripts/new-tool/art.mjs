// Starter artwork generators for `npm run new-tool`:
// - Editable glyph fragment (art/tools/<id>.svgfrag)
// - Directory/switcher illustration (public/art/tools/<id>.svg)
// - Flat icon (public/art/flat/<id>.svg)
// - Valid, deterministic 360x360 transparent VP8X+VP8L WebP (public/art/<id>.webp)
// All four use high-entropy SHA-256 seeds so sequential generated tools never collide.
import { createHash } from "node:crypto";

const escXml = (s) => String(s ?? "").replace(/[&<>"]/g, "");

function digest(id) {
  return createHash("sha256").update("tooldrawer-art:" + id).digest();
}

// Editable source glyph for scripts/render-tool-icons.mjs (uses #main, #soft, #accent).
export function glyph(o, todo) {
  const h = digest(o.id);
  const rot = (h[0] % 29) - 14;
  const bar1 = 30 + (h[1] % 20);
  const bar2 = 22 + (h[2] % 24);
  const bar3 = 18 + (h[3] % 26);
  const dotX = 76 + (h[4] % 15);
  const dotY = 76 + (h[5] % 15);
  const dotR = 11 + (h[6] % 5);
  const corner = 10 + (h[7] % 8);
  return `<!-- ${todo}: draw the real glyph, then render it with node scripts/render-tool-icons.mjs ${o.id} -->
<g transform="rotate(${rot} 60 58)">
  <rect x="24" y="24" width="70" height="66" rx="${corner}" fill="url(#main)"/>
  <rect x="35" y="38" width="${bar1}" height="7" rx="3.5" fill="url(#soft)"/>
  <rect x="35" y="51" width="${bar2}" height="7" rx="3.5" fill="url(#soft)"/>
  <rect x="35" y="64" width="${bar3}" height="7" rx="3.5" fill="url(#soft)"/>
</g>
<circle cx="${dotX}" cy="${dotY}" r="${dotR}" fill="url(#accent)"/>
`;
}

// Flat icon for chat host headers (public/art/flat/<id>.svg).
export function flatIcon(o, todo) {
  const h = digest(o.id);
  const x = 6 + (h[0] % 9);
  const y = 6 + (h[1] % 9);
  const rx = 6 + (h[2] % 7);
  const cx = 42 + (h[3] % 9);
  const cy = 42 + (h[4] % 9);
  const r = 9 + (h[5] % 5);
  const barW = 16 + (h[6] % 14);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="180" height="180" viewBox="0 0 64 64" role="img" aria-label="${escXml(o.title)}">
  <!-- ${todo}: replace this placeholder flat icon. -->
  <rect x="${x}" y="${y}" width="38" height="38" rx="${rx}" fill="#5915BD"/>
  <rect x="${x + 7}" y="${y + 11}" width="${barW}" height="5" rx="2.5" fill="#EDE4FF"/>
  <circle cx="${cx}" cy="${cy}" r="${r}" fill="#FF591F"/>
</svg>
`;
}

// Website directory and switcher illustration (public/art/tools/<id>.svg, 88x60).
export function toolArt(o, todo) {
  const h = digest(o.id);
  const barA = 14 + (h[0] % 16);
  const barB = 12 + (h[1] % 18);
  const barC = 10 + (h[2] % 16);
  const cx = 56 + (h[3] % 14);
  const cy = 24 + (h[4] % 14);
  const r = 7 + (h[5] % 4);
  const motif = o.category === "Audio"
    ? `<path d="M18 ${30 - (barA >> 1)}v${barA}m7 ${-(barB >> 1) - (barA >> 1)}v${barB}m7 ${-(barC >> 1) - (barB >> 1)}v${barC}m7 -6v12" stroke="#ff623b" stroke-width="3"/>`
    : o.category === "Images"
      ? `<rect x="16" y="18" width="28" height="24" rx="4" stroke="#aaaab0" stroke-width="2.2"/><path d="M20 36l7-8 6 6 4-4 5 6" stroke="#ff623b" stroke-width="2.4"/>`
      : o.category === "Video"
        ? `<rect x="15" y="18" width="30" height="24" rx="4" stroke="#aaaab0" stroke-width="2.2"/><polygon points="27,24 37,30 27,36" fill="#ff623b"/>`
        : `<path d="M17 22h${barA}M17 30h${barB}M17 38h${barC}" stroke="#aaaab0" stroke-width="2.6"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 88 60" fill="none" stroke-linecap="round" stroke-linejoin="round">
  <!-- ${todo}: replace this starter switcher/directory illustration. -->
  <rect x="5" y="9" width="78" height="42" rx="8" fill="#1e1e21" stroke="#92a5ff" stroke-width="1.6"/>
  ${motif}
  <circle cx="${cx}" cy="${cy}" r="${r}" stroke="#ff623b" stroke-width="2.6"/>
</svg>
`;
}

// ---- Pure-JS 360x360 VP8X + VP8L transparent WebP encoder -------------------------------
// Encodes a 4-color 360x360 tile icon deterministically with zero external dependencies.
// Palette indices: 0 = transparent, 1 = cream tile, 2 = plum glyph, 3 = orange accent.
const PALETTE = [
  [0x00, 0x00, 0x00, 0x00], // 0: transparent
  [0xff, 0xf8, 0xed, 0xff], // 1: cream tile (#fff8ed)
  [0x59, 0x15, 0xbd, 0xff], // 2: plum glyph (#5915bd)
  [0xff, 0x59, 0x1f, 0xff], // 3: orange accent (#ff591f)
];

class BitWriter {
  constructor() { this.bytes = []; this.acc = 0; this.bits = 0; }
  write(value, count) {
    let v = value >>> 0;
    for (let i = 0; i < count; i++) {
      this.acc |= (v & 1) << this.bits;
      this.bits++;
      v >>>= 1;
      if (this.bits === 8) { this.bytes.push(this.acc); this.acc = 0; this.bits = 0; }
    }
  }
  finish() {
    if (this.bits > 0) { this.bytes.push(this.acc); this.acc = 0; this.bits = 0; }
    return Buffer.from(this.bytes);
  }
}

function reverseBits(code, len) {
  let out = 0;
  for (let i = 0; i < len; i++) { out = (out << 1) | (code & 1); code >>>= 1; }
  return out;
}

// Build length-limited canonical Huffman code lengths (maxBits <= 15).
function buildCodeLengths(freqs, maxBits = 15) {
  const active = [];
  for (let i = 0; i < freqs.length; i++) if (freqs[i] > 0) active.push([freqs[i], i]);
  const lengths = new Uint8Array(freqs.length);
  if (active.length === 0) return lengths;
  if (active.length === 1) { lengths[active[0][1]] = 1; return lengths; }

  // Build Huffman tree by repeatedly combining the two lowest-weight nodes.
  const nodes = active.map(([w, sym]) => ({ w, sym, left: null, right: null }));
  while (nodes.length > 1) {
    nodes.sort((a, b) => a.w - b.w);
    const a = nodes.shift(), b = nodes.shift();
    nodes.push({ w: a.w + b.w, sym: -1, left: a, right: b });
  }
  const assign = (node, depth) => {
    if (node.sym >= 0) { lengths[node.sym] = depth; return; }
    assign(node.left, depth + 1);
    assign(node.right, depth + 1);
  };
  assign(nodes[0], 0);

  // Enforce maxBits via Kraft-sum redistribution if any code exceeds maxBits.
  let maxDepth = 0;
  for (const l of lengths) if (l > maxDepth) maxDepth = l;
  if (maxDepth > maxBits) {
    const syms = active.map(([, s]) => s);
    let kraft = 0;
    for (const s of syms) {
      if (lengths[s] > maxBits) lengths[s] = maxBits;
      kraft += 1 << (maxBits - lengths[s]);
    }
    const target = 1 << maxBits;
    // Sort by frequency descending so rarer symbols get lengthened first.
    syms.sort((a, b) => freqs[a] - freqs[b]);
    while (kraft > target) {
      for (const s of syms) {
        if (lengths[s] < maxBits) {
          kraft -= 1 << (maxBits - lengths[s] - 1);
          lengths[s]++;
          if (kraft <= target) break;
        }
      }
    }
    // Fill any slack to satisfy Kraft equality = target.
    syms.reverse();
    while (kraft < target) {
      for (const s of syms) {
        if (lengths[s] > 1) {
          const add = 1 << (maxBits - lengths[s]);
          if (kraft + add <= target) { kraft += add; lengths[s]--; break; }
        }
      }
    }
  }
  return lengths;
}

function canonicalCodes(lengths) {
  let maxLen = 0;
  for (const l of lengths) if (l > maxLen) maxLen = l;
  const blCount = new Uint32Array(maxLen + 1);
  for (const l of lengths) if (l > 0) blCount[l]++;
  const nextCode = new Uint32Array(maxLen + 1);
  let code = 0;
  for (let bits = 1; bits <= maxLen; bits++) {
    code = (code + blCount[bits - 1]) << 1;
    nextCode[bits] = code;
  }
  const codes = new Uint32Array(lengths.length);
  for (let s = 0; s < lengths.length; s++) {
    const l = lengths[s];
    if (l > 0) codes[s] = reverseBits(nextCode[l]++, l);
  }
  return codes;
}

const CL_ORDER = [17, 18, 0, 1, 2, 3, 4, 5, 16, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];

// Write one VP8L prefix code group and return { codes, lengths }.
function writePrefixCode(bw, freqs) {
  const used = [];
  for (let i = 0; i < freqs.length; i++) if (freqs[i] > 0) used.push(i);
  if (used.length === 0) {
    bw.write(1, 1); bw.write(0, 1); bw.write(0, 1); bw.write(0, 1);
    return { codes: new Uint32Array(freqs.length), lengths: new Uint8Array(freqs.length) };
  }
  if (used.length === 1 && used[0] < 256) {
    const s0 = used[0];
    bw.write(1, 1); // is_simple = 1
    bw.write(0, 1); // num_symbols - 1 = 0
    const is8 = s0 > 1 ? 1 : 0;
    bw.write(is8, 1);
    bw.write(s0, is8 ? 8 : 1);
    return { codes: new Uint32Array(freqs.length), lengths: new Uint8Array(freqs.length) };
  }
  if (used.length === 2 && used[0] < 256 && used[1] < 256) {
    const [s0, s1] = used;
    bw.write(1, 1); // is_simple = 1
    bw.write(1, 1); // num_symbols - 1 = 1
    const is8 = s0 > 1 ? 1 : 0;
    bw.write(is8, 1);
    bw.write(s0, is8 ? 8 : 1);
    bw.write(s1, 8);
    const codes = new Uint32Array(freqs.length);
    const lengths = new Uint8Array(freqs.length);
    codes[s0] = 0; lengths[s0] = 1;
    codes[s1] = 1; lengths[s1] = 1;
    return { codes, lengths };
  }

  // Normal prefix code.
  const lengths = buildCodeLengths(freqs, 15);
  const codes = canonicalCodes(lengths);
  bw.write(0, 1); // is_simple = 0

  // RLE-encode `lengths` using symbols 0..15, 17 (zero 3..10), 18 (zero 11..138).
  const rle = [];
  for (let i = 0; i < lengths.length; ) {
    if (lengths[i] === 0) {
      let run = 1;
      while (i + run < lengths.length && lengths[i + run] === 0 && run < 138) run++;
      if (run >= 11) { rle.push([18, run - 11, 7]); i += run; }
      else if (run >= 3) { rle.push([17, run - 3, 3]); i += run; }
      else { rle.push([0, 0, 0]); i++; }
    } else {
      rle.push([lengths[i], 0, 0]);
      i++;
    }
  }
  const clFreqs = new Uint32Array(19);
  for (const [sym] of rle) clFreqs[sym]++;
  const clLengths = buildCodeLengths(clFreqs, 7);
  const clCodes = canonicalCodes(clLengths);

  let numCl = 19;
  while (numCl > 4 && clLengths[CL_ORDER[numCl - 1]] === 0) numCl--;
  bw.write(numCl - 4, 4);
  for (let i = 0; i < numCl; i++) bw.write(clLengths[CL_ORDER[i]], 3);
  bw.write(0, 1); // use_max_symbol = 0 (decode full alphabet)
  for (const [sym, extra, extraBits] of rle) {
    bw.write(clCodes[sym], clLengths[sym]);
    if (extraBits) bw.write(extra, extraBits);
  }
  return { codes, lengths };
}

function encodeLength(len) {
  if (len <= 4) return [len - 1, 0, 0];
  let extraBits = 1;
  while (true) {
    const low = 2 << extraBits;
    const mid = 3 << extraBits;
    const high = 4 << extraBits;
    if (len <= mid) return [2 * extraBits + 2, len - low - 1, extraBits];
    if (len <= high) return [2 * extraBits + 3, len - mid - 1, extraBits];
    extraBits++;
  }
}

// Rasterize a deterministic 360x360 4-color tile icon into palette indices (0..3).
function rasterizeTile(o) {
  const W = 360, H = 360;
  const h = digest(o.id);
  const px = new Uint8Array(W * H); // 0 = transparent

  const fillRoundedRect = (x0, y0, w, hh, r, color) => {
    const x1 = x0 + w, y1 = y0 + hh, r2 = r * r;
    const ix0 = Math.max(0, Math.floor(x0)), ix1 = Math.min(W, Math.ceil(x1));
    const iy0 = Math.max(0, Math.floor(y0)), iy1 = Math.min(H, Math.ceil(y1));
    for (let y = iy0; y < iy1; y++) {
      const dy = y < y0 + r ? (y0 + r - y) : y >= y1 - r ? (y - (y1 - r) + 1) : 0;
      const row = y * W;
      for (let x = ix0; x < ix1; x++) {
        const dx = x < x0 + r ? (x0 + r - x) : x >= x1 - r ? (x - (x1 - r) + 1) : 0;
        if (dx === 0 || dy === 0 || dx * dx + dy * dy <= r2) px[row + x] = color;
      }
    }
  };
  const fillCircle = (cx, cy, r, color) => {
    const r2 = r * r;
    const ix0 = Math.max(0, Math.floor(cx - r)), ix1 = Math.min(W, Math.ceil(cx + r));
    const iy0 = Math.max(0, Math.floor(cy - r)), iy1 = Math.min(H, Math.ceil(cy + r));
    for (let y = iy0; y < iy1; y++) {
      const dy = y - cy, dy2 = dy * dy, row = y * W;
      for (let x = ix0; x < ix1; x++) {
        const dx = x - cx;
        if (dx * dx + dy2 <= r2) px[row + x] = color;
      }
    }
  };

  // Cream rounded tile matching ToolDrawer's 120x120 -> 360x360 icon grid.
  fillRoundedRect(21, 15, 318, 318, 78, 1);
  // Plum central card with seeded offsets and corner radius.
  const cardX = 70 + (h[0] % 18);
  const cardY = 66 + (h[1] % 18);
  const cardR = 24 + (h[2] % 18);
  fillRoundedRect(cardX, cardY, 204, 192, cardR, 2);
  // Three cream cutouts inside the plum card (unique widths from SHA-256).
  fillRoundedRect(cardX + 30, cardY + 38, 76 + (h[3] % 64), 20, 10, 1);
  fillRoundedRect(cardX + 30, cardY + 78, 60 + (h[4] % 78), 20, 10, 1);
  fillRoundedRect(cardX + 30, cardY + 118, 52 + (h[5] % 74), 20, 10, 1);
  // Orange accent badge (seeded position and radius).
  fillCircle(234 + (h[6] % 34), 232 + (h[7] % 34), 34 + (h[8] % 12), 3);
  return px;
}

export function starterWebp(o) {
  const W = 360, H = 360;
  const px = rasterizeTile(o);
  // Pack 4 pixels (2 bits each) per byte for VP8L COLOR_INDEXING_TRANSFORM (4-color palette).
  const PW = W / 4; // 90
  const packed = new Uint8Array(PW * H);
  for (let y = 0; y < H; y++) {
    const srcRow = y * W, dstRow = y * PW;
    for (let x = 0; x < PW; x++) {
      const i = srcRow + x * 4;
      packed[dstRow + x] = px[i] | (px[i + 1] << 2) | (px[i + 2] << 4) | (px[i + 3] << 6);
    }
  }

  // Greedy LZ77 using only 2 distances: symbol 0 = pixel above (PW), symbol 1 = pixel left (1).
  const tokens = []; // [type=0, literal] | [type=1, lenCode, extra, extraBits, distSym]
  const gFreqs = new Uint32Array(280);
  const dFreqs = new Uint32Array(40);
  const N = packed.length;
  for (let i = 0; i < N; ) {
    let bestLen = 0, bestDist = 0;
    // Check row repeat (distance = PW -> distSym 0)
    if (i >= PW && packed[i] === packed[i - PW]) {
      let len = 1;
      while (len < 4096 && i + len < N && packed[i + len] === packed[i + len - PW]) len++;
      if (len > bestLen) { bestLen = len; bestDist = 0; }
    }
    // Check horizontal run (distance = 1 -> distSym 1)
    if (i >= 1 && packed[i] === packed[i - 1]) {
      let len = 1;
      while (len < 4096 && i + len < N && packed[i + len] === packed[i + len - 1]) len++;
      if (len > bestLen) { bestLen = len; bestDist = 1; }
    }
    if (bestLen >= 2) {
      const [lenCode, extra, extraBits] = encodeLength(bestLen);
      tokens.push([1, 256 + lenCode, extra, extraBits, bestDist]);
      gFreqs[256 + lenCode]++;
      dFreqs[bestDist]++;
      i += bestLen;
    } else {
      const lit = packed[i];
      tokens.push([0, lit]);
      gFreqs[lit]++;
      i++;
    }
  }

  const bw = new BitWriter();
  // VP8L signature + header
  bw.write(0x2f, 8);
  bw.write(W - 1, 14);
  bw.write(H - 1, 14);
  bw.write(1, 1); // alpha_is_used = 1
  bw.write(0, 3); // version = 0

  // Transform 1: COLOR_INDEXING_TRANSFORM (4 colors, delta-coded RGBA)
  bw.write(1, 1); // transform present
  bw.write(3, 2); // COLOR_INDEXING_TRANSFORM
  bw.write(PALETTE.length - 1, 8);

  // Delta-encoded palette pixels (channel order in VP8L: G, R, B, A)
  const deltas = [];
  for (let i = 0; i < PALETTE.length; i++) {
    const cur = PALETTE[i], prev = i === 0 ? [0, 0, 0, 0] : PALETTE[i - 1];
    deltas.push([
      (cur[1] - prev[1]) & 0xff, // G
      (cur[0] - prev[0]) & 0xff, // R
      (cur[2] - prev[2]) & 0xff, // B
      (cur[3] - prev[3]) & 0xff, // A
    ]);
  }
  bw.write(0, 1); // palette sub-image: use_color_cache = 0
  const palTrees = [0, 1, 2, 3].map((ch) => {
    const f = new Uint32Array(ch === 0 ? 280 : 256);
    for (const d of deltas) f[d[ch]]++;
    return writePrefixCode(bw, f);
  });
  writePrefixCode(bw, new Uint32Array(40)); // unused distance tree
  for (const d of deltas) {
    for (let ch = 0; ch < 4; ch++) {
      const len = palTrees[ch].lengths[d[ch]];
      if (len > 0) bw.write(palTrees[ch].codes[d[ch]], len);
    }
  }

  // End of transforms
  bw.write(0, 1);
  // Main image header: no color cache, no meta prefix
  bw.write(0, 1); // use_color_cache = 0
  bw.write(0, 1); // use_meta_prefix = 0

  const gTree = writePrefixCode(bw, gFreqs);
  const zero256 = new Uint32Array(256); zero256[0] = 1;
  writePrefixCode(bw, zero256); // R = 0
  writePrefixCode(bw, zero256); // B = 0
  writePrefixCode(bw, zero256); // A = 0
  const dTree = writePrefixCode(bw, dFreqs);

  for (const tok of tokens) {
    if (tok[0] === 0) {
      const sym = tok[1];
      bw.write(gTree.codes[sym], gTree.lengths[sym]);
    } else {
      const [, sym, extra, extraBits, distSym] = tok;
      bw.write(gTree.codes[sym], gTree.lengths[sym]);
      if (extraBits) bw.write(extra, extraBits);
      if (dTree.lengths[distSym] > 0) bw.write(dTree.codes[distSym], dTree.lengths[distSym]);
    }
  }

  const vp8l = bw.finish();
  const pad = vp8l.length % 2 === 1 ? Buffer.from([0]) : Buffer.alloc(0);

  // Wrap VP8X + VP8L in RIFF/WEBP container.
  const vp8x = Buffer.alloc(18);
  vp8x.write("VP8X", 0, 4, "ascii");
  vp8x.writeUInt32LE(10, 4);
  vp8x[8] = 0x10; // Alpha flag
  vp8x.writeUIntLE(W - 1, 12, 3);
  vp8x.writeUIntLE(H - 1, 15, 3);

  const vp8lHeader = Buffer.alloc(8);
  vp8lHeader.write("VP8L", 0, 4, "ascii");
  vp8lHeader.writeUInt32LE(vp8l.length, 4);

  const body = Buffer.concat([Buffer.from("WEBP", "ascii"), vp8x, vp8lHeader, vp8l, pad]);
  const riff = Buffer.alloc(8);
  riff.write("RIFF", 0, 4, "ascii");
  riff.writeUInt32LE(body.length, 4);
  return Buffer.concat([riff, body]);
}
