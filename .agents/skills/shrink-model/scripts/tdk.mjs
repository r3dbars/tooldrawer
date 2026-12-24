// TDK1 kind 3, static four-lane rANS. The input already holds rounded Q8
// weights, so unit steps and a zero origin reproduce those codes exactly.
import { deflateRawSync } from "node:zlib";
import assert from "node:assert/strict";
import { decodeKokoroCompact } from "../../../../src/tools/kokoro-compact.js";

function encode(bytes) {
  const counts = new Uint32Array(256);
  for (const b of bytes) counts[b]++;
  const freq = Uint16Array.from(counts, n => n ? 1 + Math.floor(7936 * n / bytes.length) : 0);
  const largest = counts.indexOf(Math.max(...counts));
  freq[largest] += 8192 - freq.reduce((a,b) => a+b);
  const start = new Uint16Array(256);
  for (let i = 1; i < 256; i++) start[i] = start[i-1] + freq[i-1];
  const lens = [], blocks = [];
  for (let k = 0; k < bytes.length; k += 65536) {
    const x = [32768, 32768, 32768, 32768], stream = [];
    for (let i = Math.min(k + 65536, bytes.length) - 1; i >= k; i--) {
      const b = bytes[i], f = freq[b], lane = i & 3;
      let state = x[lane];
      if (state >= f * 262144) {
        stream.push(state & 65535);
        state >>>= 16;
      }
      x[lane] = Math.floor(state / f) * 8192 + state % f + start[b];
    }
    const words = Uint16Array.from([...x.flatMap(v => [v >>> 16, v & 65535]), ...stream.reverse()]);
    lens.push(words.length);
    blocks.push(Buffer.from(words.buffer));
  }
  return { freq, lens, words: Buffer.concat(blocks) };
}

export async function pack(data, offsets) {
  const parts = [], side = [], payload = [], t = [];
  let p = 0, skel = 0, so = 0, wo = 0;
  for (const [pos, n] of offsets) {
    assert(pos >= p && n > 0 && pos + n <= data.length);
    parts.push(data.subarray(p, pos));
    skel += pos - p;
    const { freq, lens, words } = encode(data.subarray(pos, pos+n));
    t.push([3, skel, n, n, 1, 0, 256, so, so+4, so+516, lens.length, wo, so+1, 0]);
    side.push(Buffer.from([1, 0, 0, 0]), Buffer.from(freq.buffer), Buffer.from(Uint32Array.from(lens).buffer));
    so += 516 + 4 * lens.length;
    payload.push(words);
    wo += words.length / 2;
    p = pos + n;
  }
  parts.push(data.subarray(p));
  const json = Buffer.from(JSON.stringify({ onnx: data.length, skel: skel + data.length - p, side: so, t }));
  const length = Buffer.alloc(4);
  length.writeUInt32LE(json.length);
  const meta = deflateRawSync(Buffer.concat([length, json, ...parts, ...side]), { level: 9 });
  const header = Buffer.from("TDK1....");
  header.writeUInt32LE(meta.length, 4);
  const packed = Buffer.concat([header, meta, ...payload]);
  assert(data.equals(await decodeKokoroCompact(packed)), "TDK1 round trip failed");
  return packed;
}
