// Clean Up Audio keeps distinct channels on the website and in chat. Put the
// same seeded speech on each side in turn, with a pause for the filter tail.
import { encodeStereoWav } from "../../src/tools/remove-music/core.js";

const RATE = 48000, PASSAGE = 3 * RATE, GAP = RATE / 2, FRAMES = PASSAGE * 2 + GAP;

export function stereoCleanup(speech) {
  if (speech.length < PASSAGE) throw Error("The stereo comparison needs three seconds of speech");
  const left = new Float32Array(FRAMES), right = new Float32Array(FRAMES);
  left.set(speech.subarray(0, PASSAGE));
  right.set(speech.subarray(0, PASSAGE), PASSAGE + GAP);
  return Buffer.from(encodeStereoWav(left, right, RATE, { softLimit: false }));
}

// Agreement alone misses two identical downmixes. Require an audible passage
// in the expected channel and at least 20 dB of separation in each direction.
export function keepsStereo({ channels, rate, samples }) {
  if (channels !== 2 || rate !== RATE || samples.length !== FRAMES * 2) return false;
  for (const side of [0, 1]) {
    let active = 0, other = 0;
    for (let i = 0; i < PASSAGE; i++) {
      const frame = 2 * (i + side * (PASSAGE + GAP));
      active += samples[frame + side] ** 2;
      other += samples[frame + 1 - side] ** 2;
    }
    if (active < PASSAGE * 32 ** 2 || other * 100 > active) return false;
  }
  return true;
}
