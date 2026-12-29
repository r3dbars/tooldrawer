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

// A clip-on microphone often fills one side and leaves faint hiss on the other. Averaging the two
// halves the voice, so a mono copy uses the loud side alone. A side is nearly silent when none of its short stretches passes -50 dB and the
// other side reaches at least 24 dB more. A person who speaks once, or quietly, is above that.
const STRETCH = 2048, NEARLY_SILENT = 0.00316, LOUDER = 16;
export function sideMeter() {
  const loudest = [0, 0], sums = [0, 0];
  let held = 0;
  const close = () => {
    for (const c of [0, 1]) {
      loudest[c] = Math.max(loudest[c], Math.sqrt(sums[c] / STRETCH));
      sums[c] = 0;
    }
    held = 0;
  };
  return {
    // True once both sides carry sound, so ordinary stereo stops after its first words.
    push(left, right, from = 0, to = left.length) {
      for (let i = from; i < to; i++) {
        sums[0] += left[i] * left[i];
        sums[1] += right[i] * right[i];
        if (++held === STRETCH) {
          close();
          if (loudest[0] > NEARLY_SILENT && loudest[1] > NEARLY_SILENT) return true;
        }
      }
      return false;
    },
    // The one side to use, or -1 for the average. A damaged sample keeps the average.
    side() {
      close();
      const loud = loudest[0] >= loudest[1] ? 0 : 1, quiet = loudest[1 - loud];
      return Number.isFinite(loudest[loud]) && quiet <= NEARLY_SILENT && loudest[loud] > quiet * LOUDER ? loud : -1;
    },
  };
}

// Two copies of one microphone can differ by a dither step or two, far below hearing.
// Anything more is a second side.
export function sidesDiffer(left, right, from = 0, to = left.length) {
  for (let i = from; i < to; i++) if (Math.abs(left[i] - right[i]) > 4 / 32768) return true;
  return false;
}

// Whether a decoded recording has a left and a right to keep. The same sound twice, or
// a mic cable wired backwards, is one microphone.
export async function twoSides(decoded, pause) {
  if (decoded.numberOfChannels !== 2) return false;
  const pair = [decoded.getChannelData(0), decoded.getChannelData(1)];
  for (let at = 0; at < decoded.length; at += MIX_STEP) {
    if (at) await pause();
    if (sidesDiffer(...pair, at, Math.min(decoded.length, at + MIX_STEP))) {
      return !await invertedStereo(decoded.length, (i, c) => pair[c][i], pause);
    }
  }
  return false;
}

export async function mixRecording(decoded, pause) {
  if (decoded.numberOfChannels === 2 && decoded.length) {
    const pair = [decoded.getChannelData(0), decoded.getChannelData(1)];
    if (await invertedStereo(decoded.length, (i, c) => pair[c][i], pause)) return pair[0];
  }
  return mixInSteps(decoded, pause);
}
