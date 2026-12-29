import { MIX_STEP, mixInSteps } from "./mono.js";

export const audibleMicSample = sample => Math.abs(sample) > 0.001;

// Some stereo mic cables record the same signal with opposite polarity.
// Use one copy only when the entire pair cancels to within one 16-bit step.
// Stop at the first independent sample so ordinary stereo stays inexpensive.
export async function invertedStereo(frames, sampleAt, pause, allowQuiet = false) {
  let audible = allowQuiet;
  for (let i = 0; i < frames; i++) {
    if (i && (i & (MIX_STEP - 1)) === 0) await pause();
    const left = sampleAt(i, 0), sum = left + sampleAt(i, 1);
    if (!Number.isFinite(sum) || Math.abs(sum) > 1 / 32768) return false;
    if (audibleMicSample(left)) audible = true;
  }
  return audible;
}

export async function mixRecording(decoded, pause) {
  if (decoded.numberOfChannels === 2 && decoded.length) {
    const pair = [decoded.getChannelData(0), decoded.getChannelData(1)];
    if (await invertedStereo(decoded.length, (i, c) => pair[c][i], pause)) return pair[0];
  }
  return mixInSteps(decoded, pause);
}
