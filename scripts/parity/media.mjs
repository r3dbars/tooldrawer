// Small readers and writers for the files the surfaces return: 16-bit WAV and PNG.
// sharp comes from the tooldrawer package, which the parity run executes anyway.
import { createRequire } from "node:module";
import { createHash } from "node:crypto";

const require = createRequire(new URL("../../packages/tooldrawer/package.json", import.meta.url));
export const sharp = require("sharp");
export const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

// Float PCM in [-1, 1] to a 16-bit mono WAV, rounded the same way for every case.
export function wavBytes(pcm, rate) {
  const out = Buffer.alloc(44 + pcm.length * 2);
  out.write("RIFF", 0, "ascii");
  out.writeUInt32LE(36 + pcm.length * 2, 4);
  out.write("WAVEfmt ", 8, "ascii");
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write("data", 36, "ascii");
  out.writeUInt32LE(pcm.length * 2, 40);
  for (let i = 0; i < pcm.length; i++) out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, pcm[i])) * 32767), 44 + 2 * i);
  return out;
}

// A PCM WAV's rate, channel count and samples (Int16 values), walking chunks to "data".
export function readWav(bytes) {
  if (bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WAVE") throw Error("Not a WAV file");
  let at = 12, fmt = null;
  while (at + 8 <= bytes.length) {
    const id = bytes.toString("ascii", at, at + 4), size = bytes.readUInt32LE(at + 4), start = at + 8;
    if (id === "fmt ") fmt = { format: bytes.readUInt16LE(start), channels: bytes.readUInt16LE(start + 2), rate: bytes.readUInt32LE(start + 4), bits: bytes.readUInt16LE(start + 14) };
    if (id === "data") {
      if (!fmt || fmt.format !== 1 || fmt.bits !== 16) throw Error("Expected 16-bit PCM");
      const end = Math.min(start + size, bytes.length), samples = new Int16Array((end - start) >> 1);
      for (let i = 0; i < samples.length; i++) samples[i] = bytes.readInt16LE(start + 2 * i);
      return { rate: fmt.rate, channels: fmt.channels, samples };
    }
    at = start + size + (size & 1);
  }
  throw Error("No data chunk");
}

// Any image sharp reads, as RGBA bytes.
export async function readImage(bytes) {
  const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, rgba: data };
}
