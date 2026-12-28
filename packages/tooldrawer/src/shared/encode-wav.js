// Streamed WAVs can use a placeholder near 2 or 4 GB. For known lengths
// compare whole frames, so an unused padding byte never counts as audio.
export function missingWavFrames(stated, available, frameBytes) {
  if (stated >= 0xfffff000 || (stated >= 0x7ffff000 && stated <= 0x80000000)) return false;
  return Math.floor(available / frameBytes) < Math.floor(stated / frameBytes);
}

// Uncompressed samples use one container per channel. A corrupt block size
// would skip samples and could turn a small read into a multi-gigabyte one.
// Compressed formats define their own block sizes.
export function invalidWavFrame(encoding, channels, bits, frameBytes) {
  const pcm = encoding === 1 && [8, 16, 24, 32].includes(bits);
  const float = encoding === 3 && [32, 64].includes(bits);
  return (pcm || float) && (!channels || frameBytes !== channels * bits / 8);
}

// The 44-byte header of a 16-bit PCM WAV that holds `bytes` of samples.
export function wavHeader(bytes, sampleRate, channels = 1) {
  const buffer = new ArrayBuffer(44);
  const view = new DataView(buffer);
  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + bytes, true);
  writeStr(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2 * channels, true);
  view.setUint16(32, 2 * channels, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, bytes, true);
  return buffer;
}
export function encodeWav(chunks, sampleRate, channels = 1) {
  const bytes = chunks.reduce((total, chunk) => total + (chunk.byteLength ?? chunk.size), 0);
  return new Blob([wavHeader(bytes, sampleRate, channels), ...chunks], { type: "audio/wav" });
}
