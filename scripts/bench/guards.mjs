// Guard sets for the quality hill-climb targets (scripts/loop/targets.mjs, "guard"). A fixer
// tunes against a target's own cases; it never sees these. Each guard case is built at run time by
// the same synthesis code and scored by the same code as the tuning case of the same name, but
// from its own seeds, voices and recordings. A fix that only fits the tuning cases leaves a guard
// flat or drops it; a real fix lifts both.
//
// Pure and DOM free, so Node tests can check that every guard is disjoint from the tuning set.
//
// Never show a fixer this file, its cases or their outputs, and never let a fix edit it:
// guardPaths() and protectedPaths() in scripts/loop/targets.mjs list it for loop:fix and loop:auto.

// The two shipped sample scripts the tuning clips never use (src/tools/voice.js): the Pitch sample
// and the default Radio line. Every shipped voice has a recording of each.
export const GUARD_SPEECH_TEXTS = {
  pitch: "ToolDrawer gives you free AI tools that run on your own device. " +
    "No uploads. No sign-up. No waiting on a server. Open it, pick a tool, and it just works.",
  radio: "A tiny radio sat on the windowsill. Every morning at seven, it played the sound of the sea.",
};
export const guardSpeechText = (clip) => GUARD_SPEECH_TEXTS[clip.split("-").at(-1)];

// Transcribe, harder tier: the same three kinds of trouble (two voices in noise, babble, small
// voices at 0 dB) over the other scripts, other voices and another noise seed.
export const GUARD_HARD_SPEECH = [
  { name: "two-voices-5dB", clips: ["af_bella-pitch", "am_adam-radio", "af_bella-radio", "am_adam-pitch"], noise: "white", db: 5,
    noiseSeed: 1073 },
  { name: "four-voices-babble-3dB", clips: ["af_sky-radio", "bm_george-pitch", "bf_emma-radio", "am_michael-pitch", "af_nova-radio"],
    noise: "babble", babble: ["af_heart-radio", "am_adam-pitch", "af_nova-pitch"], db: 3 },
  { name: "small-voices-0dB", clips: ["quick_luna-pitch", "quick_jasper-radio", "quick_luna-radio", "quick_jasper-pitch"],
    noise: "white", db: 0, noiseSeed: 1079 },
];

// The bench tasks (scripts/bench/run.mjs) that have a guard set.
export const GUARD_TASKS = ["transcribe-hard"];
