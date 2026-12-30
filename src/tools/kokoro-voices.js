// The names on their own, in the order of the table. Reports need only these, so the pages without a voice leave the table out.
export const KOKORO_VOICE_IDS = "af_heart af_bella af_nova af_sky am_michael am_adam bf_emma bm_george".split(" ");

// The last number is the voice's level: it brings that voice to about -20 LUFS, so all of them
// are equally loud. Each was measured over several scripts on the website and the command line.
export const KOKORO_VOICES = /* @__PURE__ */ [
  ["Heart", "US", "Warm", 11, 0.84, 0.16, 0.1, 0.22, 0.3, 1.0, 523.25, 1.32],
  ["Bella", "US", "Soft", 23, 0.66, 0.12, 0.05, 0.16, 0.2, 0.97, 587.33, 1.21],
  ["Nova", "US", "Bright", 37, 0.92, 0.26, 0.22, 0.1, 0.46, 1.05, 783.99, 2.05],
  ["Sky", "US", "Airy", 41, 0.6, 0.22, 0.28, 0.08, 0.38, 1.03, 880.0, 1.49],
  ["Michael", "US", "Deep", 53, 0.95, 0.1, 0.04, 0.3, 0.16, 0.93, 329.63, 1.52],
  ["Adam", "US", "Crisp", 67, 0.88, 0.24, 0.16, 0.2, 0.42, 1.02, 392.0, 0.82],
  ["Emma", "UK", "Clear", 71, 0.8, 0.18, 0.11, 0.24, 0.34, 0.99, 659.25, 0.99],
  ["George", "UK", "Classic", 89, 0.9, 0.14, 0.07, 0.32, 0.26, 0.95, 440.0, 1.19],
].map(([name, reg, tone, seed, base, varr, rough, fall, syl, rate, hz, gain], i) =>
  ({ id: KOKORO_VOICE_IDS[i], name, reg, tone, seed, base, varr, rough, fall, syl, rate, hz, gain }));
