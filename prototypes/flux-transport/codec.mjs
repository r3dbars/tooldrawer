import { createHash } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";

export const block = 4 * 1024 ** 2;
export const digest = bytes => createHash("sha256").update(bytes).digest("base64");

// One mode byte. Mode 0 is literal. Mode 1 stores sign and fraction
// verbatim, followed by a gzip member containing only exponent bytes.
export function pack(raw) {
  if (!raw.length || raw.length > block) throw Error("Invalid block size");
  const half = raw.length >>> 1;
  if (half > 0 && raw.length % 2 === 0) {
    const bits = Buffer.allocUnsafe(half);
    const exponents = Buffer.allocUnsafe(half);
    for (let i = 0; i < half; i++) {
      const lo = raw[2*i], hi = raw[2*i+1];
      bits[i] = (hi & 128) | (lo & 127);
      exponents[i] = (hi << 1) | (lo >>> 7);
    }
    const compressed = gzipSync(exponents, { level: 1 });
    if (compressed.length < half) return Buffer.concat([Buffer.of(1), bits, compressed]);
  }
  return Buffer.concat([Buffer.of(0), raw]);
}

export function unpack(frame, size, pin) {
  if (!Number.isInteger(size) || size < 1 || size > block || frame.length > size + 1)
    throw Error("Invalid length");
  let raw;
  if (frame[0] === 0 && frame.length === size + 1) {
    raw = Buffer.from(frame.subarray(1));
  } else if (frame[0] === 1 && size % 2 === 0) {
    const half = size / 2;
    const exponents = gunzipSync(frame.subarray(1 + half), { maxOutputLength: half });
    if (exponents.length !== half) throw Error("Invalid exponent count");
    raw = Buffer.allocUnsafe(size);
    for (let i = 0; i < half; i++) {
      const bits = frame[1+i], exp = exponents[i];
      raw[2*i] = (bits & 127) | (exp << 7);
      raw[2*i+1] = (bits & 128) | (exp >>> 1);
    }
  } else throw Error("Invalid frame");
  if (digest(raw) !== pin) throw Error("Decoded block failed verification");
  return raw;
}
