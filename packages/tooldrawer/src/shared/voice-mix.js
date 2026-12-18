// RNNoise clears steady noise well, but in an echoey room or under chatter it
// also removes parts of the words. Where it hears a voice, keep a tenth of the
// original (-20 dB) under the cleaned track, so the words survive and pauses
// stay fully cleaned. Measured in docs/model-benchmarks.md#audio-enhancer.
// Shared with packages/tooldrawer (scripts/sync-cli-shared.mjs) and the bench.
export const VOICE_MIX = 0.1;
// Voice threshold, and how fast the mix fades once the voice stops (per 10 ms frame, about 200 ms).
const VOICE = 0.5, RELEASE = 0.9;

// Turn RNNoise's voice probability, one per frame, into a mix level per frame.
export function voiceLevels(voice) {
  const levels = new Float32Array(voice.length);
  let level = 0;
  for (let i = 0; i < voice.length; i++) {
    level = voice[i] > VOICE ? 1 : level * RELEASE;
    levels[i] = level;
  }
  return levels;
}

// Add the original under the cleaned samples in place. The level glides from
// one frame to the next so the mix never steps within a sample.
export function keepVoice(cleaned, original, voice, frame) {
  const levels = voiceLevels(voice);
  let previous = 0;
  for (let k = 0; k < levels.length; k++) {
    const start = k * frame, end = Math.min(start + frame, cleaned.length), next = levels[k];
    if (previous || next) {
      for (let i = start; i < end; i++) {
        const level = previous + ((next - previous) * (i - start + 1)) / frame;
        cleaned[i] += VOICE_MIX * level * original[i];
      }
    }
    previous = next;
  }
  return cleaned;
}
