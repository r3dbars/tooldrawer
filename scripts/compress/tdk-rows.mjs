#!/usr/bin/env node
// Encode an FP32 ONNX file as a TDK1 compact file (docs/model-compression.md,
// "The .tdk format"): each FP32 weight tensor of at least minValues values gets
// one step per output row (its largest magnitude over 2^(bits-1) - 1, stored as
// FP16) and rANS-coded integer indices (record kind 2). The graph, names and
// every smaller tensor stay byte-identical, so the decoded file has the
// original's size and graph. src/tools/kokoro-compact.js decodes it.
//
//   node scripts/compress/tdk-rows.mjs <in.onnx> <out.tdk> [bits=8] [minValues=4096]
//
// Deterministic. From IS-Net's pinned onnx/model.onnx (60920e99…, 178,648,008
// bytes) with bits 8 it writes the pinned compact object 797754f3… (38,615,315
// bytes) that decodes to e72dcd20… (src/tools/model-files.json, "IS-Net").
// Prints sizes, bits per weight and the weight signal-to-noise ratio.
import { readFileSync, writeFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { guardArgs, refuse } from "../args.mjs";

guardArgs(null, import.meta);
const [input, output, bitsArg = "8", minArg = "4096"] = process.argv.slice(2);
if (!input || !output) refuse("Name the ONNX file to read and the .tdk file to write.", import.meta);
const BITS = Number(bitsArg), MIN = Number(minArg), LEVELS = 2 ** (BITS - 1) - 1;
const buf = readFileSync(input);

// --- Protobuf walk: find FP32 initializers stored as raw_data ---
function varint(b, p) {
  let v = 0n, s = 0n, x;
  do { x = b[p++]; v |= BigInt(x & 0x7f) << s; s += 7n; } while (x & 0x80);
  return [v, p];
}
function fields(b, start, end, visit) {
  let p = start;
  while (p < end) {
    let key; [key, p] = varint(b, p);
    const f = Number(key >> 3n), w = Number(key & 7n);
    if (w === 0) { let v; [v, p] = varint(b, p); visit(f, w, v, p, p); }
    else if (w === 2) { let len; [len, p] = varint(b, p); const s = p; p += Number(len); visit(f, w, null, s, p); }
    else if (w === 5) { visit(f, w, null, p, p + 4); p += 4; }
    else if (w === 1) { visit(f, w, null, p, p + 8); p += 8; }
    else throw new Error("wire type " + w);
  }
}
const tensors = [];
fields(buf, 0, buf.length, (f, w, v, s, e) => {
  if (f !== 7 || w !== 2) return; // ModelProto.graph
  fields(buf, s, e, (g, gw, gv, gs, ge) => {
    if (g !== 5 || gw !== 2) return; // GraphProto.initializer
    const t = { dims: [], type: 0, name: "", raw: null };
    fields(buf, gs, ge, (h, hw, hv, hs, he) => {
      if (h === 1) {
        if (hw === 0) t.dims.push(Number(hv));
        else { let p = hs; while (p < he) { let d; [d, p] = varint(buf, p); t.dims.push(Number(d)); } }
      } else if (h === 2) t.type = Number(hv);
      else if (h === 8) t.name = buf.subarray(hs, he).toString();
      else if (h === 9) t.raw = [hs, he];
    });
    tensors.push(t);
  });
});

// --- FP16 helpers (round to nearest even) ---
const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer);
function toHalf(v) {
  f32[0] = v; const x = u32[0], sign = (x >>> 16) & 0x8000;
  let e = ((x >>> 23) & 0xff) - 127 + 15, m = x & 0x7fffff;
  if (e >= 31) return sign | 0x7c00;
  if (e <= 0) { if (e < -10) return sign; m |= 0x800000; const sh = 14 - e; let h = m >> sh; if ((m >> (sh - 1)) & 1 && ((m & ((1 << (sh - 1)) - 1)) || (h & 1))) h++; return sign | h; }
  let h = (e << 10) | (m >> 13);
  if ((m >> 12) & 1 && ((m & 0xfff) || (h & 1))) h++;
  return sign | h;
}
function fromHalf(h) {
  const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 31, f = h & 1023;
  return e === 0 ? s * f * 2 ** -24 : e === 31 ? (f ? NaN : s * Infinity) : s * (1 + f / 1024) * 2 ** (e - 15);
}

// --- rANS encoder matching ecsq() in kokoro-compact.js ---
const SHIFT = 13, TOTAL = 1 << SHIFT, LOW = 1 << 15, BLOCK = 1 << 16;
function normalize(counts) {
  const n = counts.reduce((a, b) => a + b, 0), freq = new Uint16Array(counts.length);
  let sum = 0;
  for (let i = 0; i < counts.length; i++) if (counts[i]) { freq[i] = Math.max(1, Math.round(counts[i] / n * TOTAL)); sum += freq[i]; }
  // Fix the total by adjusting the largest entries.
  while (sum !== TOTAL) {
    let best = -1;
    for (let i = 0; i < freq.length; i++) if (freq[i] && (best < 0 || freq[i] > freq[best])) best = i;
    if (sum > TOTAL) { if (freq[best] <= 1) throw new Error("cannot normalize"); freq[best]--; sum--; } else { freq[best]++; sum++; }
  }
  return freq;
}
function encodeBlock(sym, freq, cum) {
  const st = [LOW, LOW, LOW, LOW], out = [];
  for (let k = sym.length - 1; k >= 0; k--) {
    const lane = k & 3, s = sym[k], f = freq[s];
    let x = st[lane];
    if (x >= f * (1 << 18)) { out.push(x & 0xffff); x = Math.floor(x / 65536); }
    st[lane] = Math.floor(x / f) * TOTAL + (x % f) + cum[s];
  }
  const words = [];
  for (const x of st) words.push(Math.floor(x / 65536), x & 0xffff);
  for (let i = out.length - 1; i >= 0; i--) words.push(out[i]);
  return words;
}

// --- Build records ---
const sideParts = [];
let sideLen = 0;
function side(bytes) {
  const pad = (4 - (sideLen % 4)) % 4;
  if (pad) { sideParts.push(new Uint8Array(pad)); sideLen += pad; }
  const off = sideLen;
  sideParts.push(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  sideLen += bytes.byteLength;
  return off;
}
const wordChunks = [];
let wordLen = 0;
const records = [];
const skelParts = [];
let cursor = 0, skelLen = 0, coded = 0, err2 = 0, sig2 = 0;
const chosen = tensors.filter(t => t.type === 1 && t.raw && (t.raw[1] - t.raw[0]) / 4 >= MIN && t.dims.length >= 2)
  .sort((a, b) => a.raw[0] - b.raw[0]);
for (const t of chosen) {
  const [s, e] = t.raw, n = (e - s) / 4;
  const w = new Float32Array(buf.buffer.slice(buf.byteOffset + s, buf.byteOffset + e));
  const c = t.dims[0], a = n / c;
  const steps = new Uint16Array(c), q = new Int32Array(n);
  for (let r = 0; r < c; r++) {
    let m = 0;
    for (let i = r * a; i < (r + 1) * a; i++) m = Math.max(m, Math.abs(w[i]));
    let h = toHalf(m / LEVELS || 1e-8);
    if (fromHalf(h) === 0) h = toHalf(6e-8);
    steps[r] = h;
    const st = fromHalf(h);
    for (let i = r * a; i < (r + 1) * a; i++) {
      q[i] = Math.round(w[i] / st);
      const d = q[i] * st - w[i];
      err2 += d * d; sig2 += w[i] * w[i];
    }
  }
  let lo = Infinity, hi = -Infinity;
  for (const v of q) { if (v < lo) lo = v; if (v > hi) hi = v; }
  const A = hi - lo + 1, counts = new Array(A).fill(0);
  for (const v of q) counts[v - lo]++;
  const freq = normalize(counts), cum = new Uint32Array(A);
  for (let i = 1; i < A; i++) cum[i] = cum[i - 1] + freq[i - 1];
  const sym = Uint16Array.from(q, v => v - lo);
  const nblk = Math.ceil(n / BLOCK), lens = new Uint32Array(nblk), wo = wordLen;
  for (let b = 0; b < nblk; b++) {
    const words = encodeBlock(sym.subarray(b * BLOCK, Math.min(n, (b + 1) * BLOCK)), freq, cum);
    lens[b] = words.length;
    wordChunks.push(Uint16Array.from(words));
    wordLen += words.length;
  }
  // Skeleton: everything before this tensor's payload, minus earlier payloads.
  skelParts.push(buf.subarray(cursor, s));
  const off = skelLen + (s - cursor);
  skelLen = off;
  cursor = e;
  records.push([2, off, n, a, c, lo, A, side(steps), side(freq), side(lens), nblk, wo, 0, 0]);
  coded += n;
}
skelParts.push(buf.subarray(cursor));
const skel = Buffer.concat(skelParts);
const header = Buffer.from(JSON.stringify({ skel: skel.length, side: sideLen, onnx: buf.length, t: records }));
const jl = Buffer.alloc(4); jl.writeUInt32LE(header.length);
const sideBuf = Buffer.concat(sideParts.map(p => Buffer.from(p.buffer, p.byteOffset, p.byteLength)));
const meta = deflateRawSync(Buffer.concat([jl, header, skel, sideBuf]), { level: 9 });
const ml = Buffer.alloc(4); ml.writeUInt32LE(meta.length);
const words = new Uint16Array(wordLen);
let p = 0;
for (const ch of wordChunks) { words.set(ch, p); p += ch.length; }
const wordBytes = Buffer.from(words.buffer);
// Words must start at an even byte offset for the decoder's aligned view.
const out = Buffer.concat([Buffer.from("TDK1"), ml, meta, wordBytes]);
writeFileSync(output, out);
console.log(JSON.stringify({ tensors: chosen.length, coded, of: tensors.reduce((a, t) => a + (t.raw ? (t.raw[1] - t.raw[0]) / 4 : 0), 0),
  bytes: out.length, metaBytes: meta.length, wordBytes: wordBytes.length, bitsPerWeight: +(wordBytes.length * 8 / coded).toFixed(3),
  snrDb: +(10 * Math.log10(sig2 / err2)).toFixed(2), aligned: (8 + meta.length) % 2 === 0 }));
