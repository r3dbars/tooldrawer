// Minimal WAV reader and writer for trial fixtures and checks. Reads PCM 16-bit, 24-bit, 32-bit
// and 32-bit float, mono or interleaved (mixed down to mono). Writes 16-bit mono PCM.

export function readWav(buf) {
  if (buf.length < 12 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") throw Error("not a WAV file");
  let off = 12, fmt = null, data = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString("ascii", off, off + 4), size = buf.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === "fmt ") fmt = { format: buf.readUInt16LE(body), channels: buf.readUInt16LE(body + 2), sampleRate: buf.readUInt32LE(body + 4), bits: buf.readUInt16LE(body + 14), sub: size >= 26 ? buf.readUInt16LE(body + 24) : 0 };
    // A writer that streams cannot know the size and leaves a huge one. Any other gap is a cut file.
    if (id === "data" && size < 0x7ffff000 && size > buf.length - body) throw Error("WAV is cut short");
    if (id === "data") data = buf.subarray(body, Math.min(buf.length, body + size));
    off = body + size + (size & 1);
  }
  if (!fmt || !data) throw Error("WAV is missing fmt or data");
  const { channels, bits } = fmt;
  const float = fmt.format === 3 || (fmt.format === 0xfffe && fmt.sub === 3);
  const step = bits / 8, frames = Math.floor(data.length / (step * channels));
  const samples = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let c = 0; c < channels; c++) {
      const p = (i * channels + c) * step;
      sum += float ? data.readFloatLE(p)
        : bits === 16 ? data.readInt16LE(p) / 32768
          : bits === 24 ? data.readIntLE(p, 3) / 8388608
            : bits === 32 ? data.readInt32LE(p) / 2147483648
              : (data[p] - 128) / 128;
    }
    samples[i] = sum / channels;
  }
  return { sampleRate: fmt.sampleRate, channels, bits, samples, durationSec: frames / fmt.sampleRate };
}

export function writeWav(samples, sampleRate) {
  const buf = Buffer.alloc(44 + samples.length * 2);
  buf.write("RIFF", 0); buf.writeUInt32LE(36 + samples.length * 2, 4); buf.write("WAVE", 8);
  buf.write("fmt ", 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24); buf.writeUInt32LE(sampleRate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write("data", 36); buf.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), 44 + i * 2);
  return buf;
}

// RMS in dBFS over [fromSec, toSec).
export function rmsDb(wav, fromSec, toSec) {
  const a = Math.max(0, Math.floor(fromSec * wav.sampleRate)), b = Math.min(wav.samples.length, Math.floor(toSec * wav.sampleRate));
  if (b <= a) return null;
  let s = 0;
  for (let i = a; i < b; i++) s += wav.samples[i] ** 2;
  return 10 * Math.log10(s / (b - a) + 1e-12);
}
