// Synthetic audio for browser QA. Specs build their own signals; this writes
// them the way the app writes a WAV: one channel of 16-bit PCM behind a
// 44-byte RIFF header.

// A mono 16-bit WAV file of `data`: an Int16Array, a Buffer of little-endian
// samples, or a list of either joined in order.
export function wavFile(data, rate) {
  const parts = (Array.isArray(data) ? data : [data])
    .map(part => Buffer.isBuffer(part) ? part : Buffer.from(part.buffer, part.byteOffset, part.byteLength));
  const body = Buffer.concat(parts), head = Buffer.alloc(44);
  head.write("RIFF", 0, "ascii"); head.writeUInt32LE(36 + body.length, 4); head.write("WAVEfmt ", 8, "ascii");
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34); head.write("data", 36, "ascii"); head.writeUInt32LE(body.length, 40);
  return Buffer.concat([head, body]);
}
