import { mixMono } from "./mono.js";

// Use one real clip in the tour and the full editor. The editor still runs
// speech recognition and word alignment just as it does for an uploaded file.
export const sampleRate = 24000;
export const join = Math.round(1.63 * sampleRate);
const repeatStart = Math.round(.22 * sampleRate);
export const repeatDuration = (join - repeatStart) / sampleRate;

export async function editSample(buffer) {
  const decoder = new OfflineAudioContext(1, 1, sampleRate);
  const take = await decoder.decodeAudioData(buffer);
  // Repeat “When life gives you lemons” in the pause before the next clause.
  const sentence = Int16Array.from(mixMono(take).subarray(0, 3 * sampleRate),
    value => Math.round(Math.max(-1, Math.min(1, value)) * 32767));
  const repeat = sentence.subarray(repeatStart, join);
  const original = new Int16Array(sentence.length + repeat.length);
  original.set(sentence.subarray(0, join));
  original.set(repeat, join);
  original.set(sentence.subarray(join), join + repeat.length);
  return [original, sentence];
}
