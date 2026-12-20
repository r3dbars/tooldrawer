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

  // The iPhone trial decodes byte weights while later tensors download.
  // Pack a signed symbol, frequency and slot remainder into a single lookup.
  // Wider alphabets or frequencies use the general decoder instead.
  let packed; // One 32 KiB table per progressive download, reused across tensors.
  function unpackBytes(words, p, blocks, n, freq, base, steps, a, c, dst, zeros) {
    if (base < -128 || base + freq.length > 128) return false;
    const table = packed ??= new Int32Array(MASK + 1);
    let slot = 0;
    for (let s = 0; s < freq.length; s++) {
      const count = freq[s];
      if (count >= 4096) return false;
      const entry = ((s + base) << 24) | (count << 12);
      for (let j = 0; j < count; j++) table[slot++] = entry | j;
    }
    if (slot !== table.length) return false;
    for (let b = 0; b < blocks; b++) {
      const start = b * BLOCK, end = Math.min(n, start + BLOCK);
      // Rotate the four rANS states in registers, consuming one symbol at a time.
      let x0 = (words[p] << 16) | words[p + 1], x1 = (words[p + 2] << 16) | words[p + 3];
      let x2 = (words[p + 4] << 16) | words[p + 5], x3 = (words[p + 6] << 16) | words[p + 7];
      p += 8;
      let r = Math.floor(start / a) % c, col = start % a;
      for (let k = start; k < end; k++) {
        const e = table[x0 & MASK];
        let next = Math.imul((e >> 12) & 4095, x0 >> SHIFT) + (e & 4095);
        if (next < LOW) next = (next << 16) | words[p++];
        dst[k] = Math.imul(e >> 24, steps[r]) + zeros[r];
        x0 = x1; x1 = x2; x2 = x3; x3 = next;
        if (++col === a) { col = 0; if (++r === c) r = 0; }
      }
    }
    return true;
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
    q += kind === 3 ? n : kind === 5 ? 2 * n : kind === 6 ? 34 * n : 4 * n;
  }
  out.set(skel.subarray(p), q);
  if (q + skel.length - p !== out.length) throw new Error("Unexpected compact model size");
  return out;

  function decode(rec, q) {
    const [kind, , n] = rec;
    if (kind === 5) {
      // BF16 weights: rANS indices * per-row u8 minifloat steps, rounded to BF16.
      const [, , , a, c, base, A, so, fo, bo, nblk, wo] = rec;
      const hb = new Uint8Array(side.buffer, so, c);
      const steps = new Float64Array(c);
      for (let i = 0; i < c; i++) steps[i] = f16[hb[i] << 7];
      const tmp = new Float32Array(n);
      ecsq(words, wo, new Uint32Array(side.buffer, bo, nblk), n,
        new Uint16Array(side.buffer, fo, A), base, 0, steps, a, c, tmp);
      const u = new Uint32Array(tmp.buffer), bf = new Uint16Array(n);
      for (let i = 0; i < n; i++) {
        const v = u[i];
        bf[i] = (v + 0x7fff + ((v >>> 16) & 1)) >>> 16;
      }
      out.set(new Uint8Array(bf.buffer), q);
      return;
    }
    if (kind === 6) {
      // GGUF Q8_0 blocks: 2-byte FP16 scale from side + 32 rANS int8 codes scaled by k.
      const [, , nblocks, step, base, A, sco, fo, , nblk, wo] = rec;
      const freq = new Uint16Array(side.buffer, fo, A);
      const cum = new Uint32Array(A), slot = new Uint16Array(MASK + 1);
      for (let s = 0, acc = 0; s < A; s++) { cum[s] = acc; slot.fill(s, acc, acc + freq[s]); acc += freq[s]; }
      const scales = new Uint8Array(side.buffer, sco, nblocks * 2);
      const total = nblocks * 32;
      let wp = wo, blk = 0, lane = 0, dst = q;
      for (let b = 0; b < nblk; b++) {
        const k0 = b * BLOCK, end = Math.min(total, k0 + BLOCK);
        const xs = [(words[wp] << 16) | words[wp + 1], (words[wp + 2] << 16) | words[wp + 3],
          (words[wp + 4] << 16) | words[wp + 5], (words[wp + 6] << 16) | words[wp + 7]];
        wp += 8;
        for (let k = k0, i = 0; k < end; k++, i = (i + 1) & 3) {
          let x = xs[i];
          const sl = x & MASK, s = slot[sl];
          x = freq[s] * (x >> SHIFT) + sl - cum[s];
          if (x < LOW) x = (x << 16) | words[wp++];
          xs[i] = x;
          if (lane === 0) {
            out[dst++] = scales[blk * 2];
            out[dst++] = scales[blk * 2 + 1];
            blk++;
          }
          out[dst++] = ((s + base) * step) & 255;
          if (++lane === 32) lane = 0;
        }
      }
      return;
    }
    if (kind === 3) {
      // Q8 codes: code = zero[r] + step[r] * (symbol + base)
      const [, , , a, c, base, A, ko, fo, bo, nblk, wo, zo, signed] = rec;
      const kb = new Uint8Array(side.buffer, ko, c);
      const freq = new Uint16Array(side.buffer, fo, A);
      if (defer && unpackBytes(words, wo, nblk, n, freq, base, kb, a, c,
          out.subarray(q, q + n), new Uint8Array(side.buffer, zo, c))) return;
      const kstep = new Float64Array(c);
      for (let i = 0; i < c; i++) kstep[i] = kb[i];
      if (defer) {
        // The Q8 step is integral. Uint8 assignment wraps signed zero points
        // modulo 256, avoiding a temporary float tensor and a second pass.
        ecsq(words, wo, new Uint32Array(side.buffer, bo, nblk), n, freq,
          base, 0, kstep, a, c, out.subarray(q, q + n), new Uint8Array(side.buffer, zo, c));
        return;
      }
      const tmp = new Float32Array(n);
      ecsq(words, wo, new Uint32Array(side.buffer, bo, nblk), n, freq, base, 0, kstep, a, c, tmp);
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
