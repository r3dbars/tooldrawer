// RNNoise clears steady noise well, but in an echoey room or under chatter it
// also removes parts of the words. Where it hears a voice, keep a tenth of the
// high-passed original under the cleaned track, so the words survive. A frame
// RNNoise cleared to near silence gets none, so pauses stay as quiet as
// before and Shorten pauses still finds them. Measured in docs/model-benchmarks.md#audio-enhancer.
// Shared with packages/tooldrawer (scripts/sync-cli-shared.mjs) and the bench.
export const VOICE_MIX = 0.1;
// Voice threshold, and how fast the mix fades once the voice stops (per 10 ms frame, about 200 ms).
const VOICE = 0.5, RELEASE = 0.9;
// Below this level (about -54 dBFS, the ceiling Shorten pauses treats as quiet) a cleaned frame is a pause.
const QUIET = 0.002;

// Turn RNNoise's voice probability, one per frame, into a mix level per frame.
export function voiceLevels(voice, level = 0) {
  const levels = new Float32Array(voice.length);
  for (let i = 0; i < voice.length; i++) {
    level = voice[i] > VOICE ? 1 : level * RELEASE;
    levels[i] = level;
  }
  return levels;
}

// Adjacent samples of hum move together, unlike broadband hiss. Measure
// lag-one correlation of what the denoiser removed, once per recording
// so the filter cannot pump between syllables.
function measureRemoved(cleaned, original, state, from, to) {
  let { last, energy, pairs } = state;
  for (let i = from; i < to; i++) {
    const residual = original[i] - cleaned[i];
    if (!Number.isFinite(residual)) { last = 0; continue; }
    energy += residual * residual;
    pairs += residual * last;
    last = residual;
  }
  Object.assign(state, { last, energy, pairs });
}

// Only filter the added signal. Keep the full low end of the denoised
// voice and track the low frequencies through pauses to avoid a pop.
function addVoice(cleaned, original, levels, frame, amount, state, from, to) {
  const blend = 1 - Math.exp(-2 * Math.PI * 350 / 48000);
  let { previous, low } = state;
  for (let k = from; k < to; k++) {
    const start = k * frame, end = Math.min(start + frame, cleaned.length);
    let power = 0;
    for (let i = start; i < end; i++) power += cleaned[i] * cleaned[i];
    const next = end > start && Math.sqrt(power / (end - start)) >= QUIET ? levels[k] : 0;
    for (let i = start; i < end; i++) {
      const sample = Number.isFinite(original[i]) ? original[i] : 0;
      low += blend * (sample - low);
      const level = previous + ((next - previous) * (i - start + 1)) / frame;
      if (level) cleaned[i] += VOICE_MIX * level * (sample - amount * low);
    }
    previous = next;
  }
  Object.assign(state, { previous, low });
}

// Add the original under the cleaned samples in place. The level glides from
// one frame to the next so the mix never steps within a sample. This pauses
// after every `frames` frames of either pass, so a page can act in between.
// Run it to the end: the samples are the same for any `frames`.
export function* voiceSteps(cleaned, original, voice, frame, state = {}, frames = Infinity) {
  const levels = voiceLevels(voice, state.level);
  state.level = levels.at(-1);
  for (const key of ["last", "energy", "pairs", "previous", "low"]) state[key] ??= 0;
  const samples = frames * frame;
  for (let i = 0; i < cleaned.length; i += samples) {
    measureRemoved(cleaned, original, state, i, Math.min(i + samples, cleaned.length));
    yield;
  }
  // Fade the filter in from a correlation of 0.5 to 0.8.
  const amount = state.energy ? Math.max(0, Math.min(1, (state.pairs / state.energy - 0.5) / 0.3)) : 0;
  for (let k = 0; k < levels.length; k += frames) {
    addVoice(cleaned, original, levels, frame, amount, state, k, Math.min(k + frames, levels.length));
    yield;
  }
}

// The same mix in one go.
export function keepVoice(cleaned, original, voice, frame, state = {}) {
  for (const _ of voiceSteps(cleaned, original, voice, frame, state));
  return cleaned;
}
