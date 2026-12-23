import { missingWavFrames } from "./encode-wav.js";

export const INCOMPLETE_WAV = "This WAV file is incomplete. Wait for the copy or download to finish, or choose a complete recording.";

// Web Audio can decode a partial copy as if it were complete. Check the
// sound chunk before decodeAudioData detaches the buffer. Leave other
// formats and recordings without a known length to the browser.
export function incompleteWav(buffer) {
  if (buffer.byteLength < 12) return false;
  const view = new DataView(buffer);
  const tag = at => view.getUint32(at);
  if (tag(0) !== 0x52494646 || tag(8) !== 0x57415645) return false; // RIFF, WAVE
  let frameBytes = 0;
  for (let at = 12; at + 8 <= buffer.byteLength;) {
    const id = tag(at), length = view.getUint32(at + 4, true);
    const start = at + 8, available = buffer.byteLength - start;
    if (id === 0x666d7420 && length >= 16 && available >= 16) { // fmt
      frameBytes = view.getUint16(start + 12, true);
    }
    if (id === 0x64617461 && frameBytes) { // data
      return missingWavFrames(length, available, frameBytes);
    }
    at = start + length + (length & 1);
  }
  return false;
}
