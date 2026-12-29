import { invalidWavFrame, missingWavFrames } from "./encode-wav.js";
import { loadCheck, UNCHECKED } from "./load-check.js";

export const EMPTY_WAV = "This WAV has no audio samples. Wait for the recording to finish saving, or choose another copy.";
export const INCOMPLETE_WAV = "This WAV file is incomplete. Wait for the copy or download to finish, or choose a complete recording.";
export const INVALID_WAV = "This WAV file has a damaged header. Export a new WAV from the original recording.";
export const INCOMPLETE_AUDIO = "This recording is incomplete. Wait for the copy or download to finish, or choose a complete recording.";
export const AUDIO_ADVICE = [EMPTY_WAV, INCOMPLETE_WAV, INVALID_WAV, INCOMPLETE_AUDIO, UNCHECKED];

// Web Audio can decode a partial copy as if it were complete. Check the
// sound chunk before decodeAudioData detaches the buffer. Leave other
// formats and recordings without a known length to the browser.
export function wavProblem(buffer, size = buffer.byteLength) {
  const found = inspectWav(buffer, size);
  return typeof found === "string" ? found : null;
}

// The streaming decoder may clamp the duration of a partial copy. Read only
// header pages, skipping over artwork or other large chunks by their length.
export async function wavFileProblem(file, signal) {
  let page = { offset: 0, frameBytes: 0 };
  for (let i = 0; i < 32; i++) {
    signal.throwIfAborted();
    const bytes = await file.slice(page.offset, page.offset + 4096).arrayBuffer();
    signal.throwIfAborted();
    page = inspectWav(bytes, file.size, page.offset, page.frameBytes);
    if (!page || typeof page === "string") return page;
  }
  return null;
}

// Returns advice, null, or where to read next when the header goes on.
function inspectWav(buffer, size, offset = 0, frameBytes = 0) {
  const view = new DataView(buffer);
  const tag = at => view.getUint32(at);
  if (!offset && (buffer.byteLength < 12 || tag(0) !== 0x52494646 || tag(8) !== 0x57415645)) return null; // RIFF, WAVE
  for (let at = offset ? 0 : 12; offset + at + 8 <= size;) {
    // The longest fmt header read below is 40 bytes plus its eight-byte name.
    if (at + 48 > buffer.byteLength && offset + buffer.byteLength < size) return { offset: offset + at, frameBytes };
    const id = tag(at), length = view.getUint32(at + 4, true);
    const start = at + 8, available = size - offset - start;
    if (id === 0x666d7420) { // fmt
      if (available < length) return INCOMPLETE_WAV;
      if (length < 16) return INVALID_WAV;
      if (start + 16 > buffer.byteLength) return null;
      const channels = view.getUint16(start + 2, true), rate = view.getUint32(start + 4, true);
      if (!channels || !rate || rate > 768000) return INVALID_WAV;
      frameBytes = view.getUint16(start + 12, true);
      let encoding = view.getUint16(start, true);
      if (encoding === 0xfffe && length >= 40 && start + 40 <= buffer.byteLength) encoding = view.getUint16(start + 24, true);
      if (invalidWavFrame(encoding, channels, view.getUint16(start + 14, true), frameBytes)) return INVALID_WAV;
    }
    if (id === 0x64617461 && frameBytes) { // data
      if (missingWavFrames(length, available, frameBytes)) return INCOMPLETE_WAV;
      // The chunk exists, but it has no samples. A streamed WAV can use a
      // placeholder size, so leave it to the decoder if there are bytes.
      return available < frameBytes ? EMPTY_WAV : null;
    }
    at = start + length + (length & 1);
  }
  return null;
}

// Check the usual header before choosing a streaming decoder or requesting
// speech weights. Compare against the whole file, never just the prefix.
export async function recordingHeaderProblem(file, job) {
  if (!(file instanceof Blob)) return null;
  return recordingProblem(await file.slice(0, 65536).arrayBuffer(), file, job);
}

const loadAudioCopy = () => import("./audio-copy.js");
// Fetch the checks for other formats when a tool opens, so a file chosen after
// the connection goes can still be checked.
export const warmRecordingCheck = () => loadAudioCopy().catch(() => {});

// job: the signal that Cancel aborts, and status() for the progress line.
export async function recordingProblem(buffer, file, job) {
  const size = file?.size ?? buffer.byteLength;
  const problem = wavProblem(buffer, size);
  if (problem) return problem;
  const bytes = new Uint8Array(buffer);
  const read = async (at, count) => !file || at + count <= bytes.length
    ? bytes.subarray(at, at + count)
    : new Uint8Array(await file.slice(at, at + count).arrayBuffer());
  // A WAV is settled above, and WebM states no length to compare.
  if (bytes[0] === 0x52 && bytes[3] === 0x46 || bytes[0] === 0x1a) {
    warmRecordingCheck();
    return null;
  }
  const check = await loadCheck(loadAudioCopy, job);
  return await check.incompleteAudio(read, size) ? INCOMPLETE_AUDIO : null;
}

// decodeAudioData detaches the buffer. Check the first box size before
// decoding so a rejected WAV or MP3 doesn't trigger another full file read.
// Zero means "to the end" and one introduces a 64-bit size.
export function mayBeMp4(buffer) {
  if (buffer.byteLength < 8) return false;
  const size = new DataView(buffer).getUint32(0);
  return size === 0 || size === 1 || (size >= 8 && size <= buffer.byteLength);
}

// The AAC track of a video the browser could not decode, or null. Few files need
// this, so the code loads then.
export async function rescueAudio(bytes, job) {
  return (await loadCheck(() => import("./mp4-audio.js"), job)).audioFallback(bytes);
}
