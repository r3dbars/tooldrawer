// Decodes a compact Kokoro download (TDK1) into the ONNX file the model
// loader expects. The graph is unchanged; tensors are entropy coded and the
// weights are lossy. Delivery verifies the compact bytes before decoding and
// the pinned decoded SHA-256 afterwards, so a bad file never reaches a model.
// The iPhone trial passes a callback to defer packed tensors. It verifies
// chunks before invoking each decoder and checks the final file before playback.
// Serialized into model workers: keep it self-contained and dependency free.
export async function decodeKokoroCompact(buf, defer) {
  const BLOCK = 1 << 16, MASK = 8191, SHIFT = 13, LOW = 32768;
  const f16 = new Float32Array(65536);
  for (let h = 0; h < 65536; h++) {
    const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 31, f = h & 1023;
    f16[h] = e === 0 ? s * f * 2 ** -24 : e === 31 ? (f ? NaN : s * Infinity) : s * (1 + f / 1024) * 2 ** (e - 15);
  }

  // Blocked 4-lane static rANS with per-row steps, fused with dequantization.
  function ecsq(words, wo, lens, n, freq, base, delta, steps, a, c, out, zeros) {
    const A = freq.length, cum = new Uint32Array(A), slot = new Uint16Array(MASK + 1), val = new Float64Array(A);
    for (let s = 0, acc = 0; s < A; s++) {
      cum[s] = acc;
      slot.fill(s, acc, acc + freq[s]);
      acc += freq[s];
      const q = s + base;
      val[s] = q > 0 ? q - delta : q < 0 ? q + delta : 0;
    }
    let p = wo;
    for (let b = 0; b < lens.length; b++) {
      const k0 = b * BLOCK, end = k0 + Math.min(BLOCK, n - k0);
      const xs = [(words[p] << 16) | words[p + 1], (words[p + 2] << 16) | words[p + 3],
        (words[p + 4] << 16) | words[p + 5], (words[p + 6] << 16) | words[p + 7]];
      p += 8;
      let r = Math.floor(k0 / a) % c, jj = k0 % a, st = steps[r];
      for (let k = k0, i = 0; k < end; k++, i = (i + 1) & 3) {
        let x = xs[i];
        const sl = x & MASK, s = slot[sl];
        x = freq[s] * (x >> SHIFT) + sl - cum[s];
        if (x < LOW) x = (x << 16) | words[p++];
        xs[i] = x;
        out[k] = val[s] * st + (zeros ? zeros[r] : 0);
        if (++jj === a) { jj = 0; if (++r === c) r = 0; st = steps[r]; }
      }
    }
  }

  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (buf.length < 8 || dv.getUint32(0, true) !== 0x314b4454) throw new Error("Unexpected compact model format");
  const ml = dv.getUint32(4, true);
  if (8 + ml > buf.length) throw new Error("Unexpected compact model format");
  const stream = new Blob([buf.subarray(8, 8 + ml)]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const meta = new Uint8Array(await new Response(stream).arrayBuffer());
  const jl = new DataView(meta.buffer, meta.byteOffset, meta.byteLength).getUint32(0, true);
  const h = JSON.parse(new TextDecoder().decode(meta.subarray(4, 4 + jl)));
  const skel = meta.subarray(4 + jl, 4 + jl + h.skel);
  // Side arrays are 4-byte aligned relative to their start.
  const side = new Uint8Array(h.side);
  side.set(meta.subarray(4 + jl + h.skel, 4 + jl + h.skel + h.side));
  const wordStart = buf.byteOffset + 8 + ml, wordCount = (buf.length - 8 - ml) >> 1;
  let words;
  if (wordStart % 2 === 0) words = new Uint16Array(buf.buffer, wordStart, wordCount);
  else {
    if (defer) throw new Error("Unaligned progressive payload");
    words = new Uint16Array(wordCount);
    new Uint8Array(words.buffer).set(buf.subarray(8 + ml, 8 + ml + wordCount * 2));
  }
  const out = new Uint8Array(h.onnx);
  let p = 0, q = 0;
  for (const rec of h.t) {
    const [kind, off, n] = rec;
    out.set(skel.subarray(p, off), q);
    q += off - p;
    p = off;
    if (defer && (kind === 2 || kind === 3)) {
      const offset = q;
      defer(offset, 8 + ml + rec[11] * 2, () => decode(rec, offset));
    } else decode(rec, q);
    q += kind === 3 ? n : 4 * n;
  }
  out.set(skel.subarray(p), q);
  if (q + skel.length - p !== out.length) throw new Error("Unexpected compact model size");
  return out;

  function decode(rec, q) {
    const [kind, , n] = rec;
    if (kind === 3) {
      // Q8 codes: code = zero[r] + step[r] * (symbol + base)
      const [, , , a, c, base, A, ko, fo, bo, nblk, wo, zo, signed] = rec;
      const kb = new Uint8Array(side.buffer, ko, c), kstep = new Float64Array(c);
      for (let i = 0; i < c; i++) kstep[i] = kb[i];
      if (defer) {
        // The Q8 step is integral. Uint8 assignment wraps signed zero points
        // modulo 256, avoiding a temporary float tensor and a second pass.
        ecsq(words, wo, new Uint32Array(side.buffer, bo, nblk), n, new Uint16Array(side.buffer, fo, A),
          base, 0, kstep, a, c, out.subarray(q, q + n), new Uint8Array(side.buffer, zo, c));
        return;
      }
      const tmp = new Float32Array(n);
      ecsq(words, wo, new Uint32Array(side.buffer, bo, nblk), n, new Uint16Array(side.buffer, fo, A), base, 0, kstep, a, c, tmp);
      const zb = new Uint8Array(side.buffer, zo, c), ob = out.subarray(q, q + n);
      let r = 0, jj = 0, z = signed ? (zb[0] << 24) >> 24 : zb[0];
      for (let i = 0; i < n; i++) {
        ob[i] = (z + tmp[i]) & 255;
        if (++jj === a) { jj = 0; if (++r === c) r = 0; z = signed ? (zb[r] << 24) >> 24 : zb[r]; }
      }
      return;
    }
    let arr;
    if (kind === 4) {
      const kb = new Uint8Array(side.buffer, rec[3], n);
      arr = new Float32Array(n);
      for (let i = 0; i < n; i++) arr[i] = f16[kb[i] << 7];
    } else if (kind === 0) arr = new Float32Array(side.buffer, rec[3], n);
    else if (kind === 1) {
      const hv = new Uint16Array(side.buffer, rec[3], n);
      arr = new Float32Array(n);
      for (let i = 0; i < n; i++) arr[i] = f16[hv[i]];
    } else if (kind === 2) {
      const [, , , a, c, base, A, so, fo, bo, nblk, wo, dbits, sfmt] = rec;
      const steps = new Float64Array(c);
      if (sfmt === 1) {
        const hb = new Uint8Array(side.buffer, so, c);
        for (let i = 0; i < c; i++) steps[i] = f16[hb[i] << 7];
      } else {
        const hs = new Uint16Array(side.buffer, so, c);
        for (let i = 0; i < c; i++) steps[i] = f16[hs[i]];
      }
      arr = new Float32Array(n);
      ecsq(words, wo, new Uint32Array(side.buffer, bo, nblk), n, new Uint16Array(side.buffer, fo, A), base, f16[dbits], steps, a, c, arr);
    } else throw new Error("Unexpected compact model record");
    out.set(new Uint8Array(arr.buffer, arr.byteOffset, 4 * n), q);
  }
}
