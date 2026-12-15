const IS_LE = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
const WAV_OPTIONS = { type: "audio/wav" };
const HEADER_BYTES = new Uint8Array(44);
// Pre-populate static RIFF/WAVEfmt /PCM/mono/16-bit/data fields once.
// Blob synchronously copies BufferSource inputs, so the 44-byte header can be
// populated and reused without per-call ArrayBuffer/DataView allocations.
const HEADER_U32 = IS_LE ? new Uint32Array(HEADER_BYTES.buffer) : null;
const HEADER_VIEW = IS_LE ? null : new DataView(HEADER_BYTES.buffer);
if (IS_LE) {
  HEADER_U32[0] = 0x46464952; // "RIFF"
  HEADER_U32[2] = 0x45564157; // "WAVE"
  HEADER_U32[3] = 0x20746d66; // "fmt "
  HEADER_U32[4] = 16;
  HEADER_U32[5] = 0x00010001; // PCM (1), mono (1)
  HEADER_U32[8] = 0x00100002; // blockAlign (2), bitsPerSample (16)
  HEADER_U32[9] = 0x61746164; // "data"
} else {
  const staticBytes = [
    0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45,
    0x66, 0x6d, 0x74, 0x20, 16, 0, 0, 0, 1, 0, 1, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 16, 0,
    0x64, 0x61, 0x74, 0x61, 0, 0, 0, 0,
  ];
  HEADER_BYTES.set(staticBytes);
}

export function encodeWav(chunks, sampleRate) {
  const n = chunks.length;
  let bytes = 0;
  let parts;
  if (n === 0) {
    parts = [HEADER_BYTES];
  } else if (n === 1) {
    const chunk = chunks[0];
    bytes = chunk.byteLength;
    parts = [HEADER_BYTES, chunk];
  } else {
    parts = [HEADER_BYTES];
    for (let i = 0; i < n; i++) {
      const chunk = chunks[i];
      bytes += chunk.byteLength;
      parts.push(chunk);
    }
  }
  if (IS_LE) {
    HEADER_U32[1] = 36 + bytes;
    HEADER_U32[6] = sampleRate;
    HEADER_U32[7] = sampleRate * 2;
    HEADER_U32[10] = bytes;
  } else {
    HEADER_VIEW.setUint32(4, 36 + bytes, true);
    HEADER_VIEW.setUint32(24, sampleRate, true);
    HEADER_VIEW.setUint32(28, sampleRate * 2, true);
    HEADER_VIEW.setUint32(40, bytes, true);
  }
  return new Blob(parts, WAV_OPTIONS);
}
