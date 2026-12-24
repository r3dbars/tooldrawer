// Seeded reference data for tool-fixtures.mjs. Pure and DOM free: the benchmark page draws or
// synthesizes inputs from these, and Node tests check them.
import { rng } from "./quality.mjs";

const pick = (r, list) => list[Math.floor(r() * list.length)];

// Speech recognition, harder tier: the shipped voice sample recordings (Kokoro and Kitten
// voices) joined into multi-speaker clips. Texts match the samples in src/tools/voice.js.
export const SPEECH_TEXTS = {
  draft: "Quick update before Friday. The launch is still on track, but I need two more days for testing. " +
    "Can we move the review to Tuesday? Hearing a draft out loud makes the clumsy parts easy to spot.",
  story: "The lighthouse keeper climbed the stairs one last time. Below him, the sea was calm and silver. " +
    "He lit the lamp, sat down in his old chair, and waited for the boats to come home.",
};
// Each case: clips in order, noise kind and signal-to-noise ratio in dB.
export const HARD_SPEECH = [
  { name: "two-voices-5dB", clips: ["af_heart-draft", "bm_george-story"], noise: "white", db: 5 },
  { name: "four-voices-babble-3dB", clips: ["af_nova-story", "am_michael-draft", "bf_emma-story", "am_adam-draft"],
    noise: "babble", babble: ["af_sky-draft", "bm_george-draft", "af_bella-story"], db: 3 },
  { name: "small-voices-0dB", clips: ["quick_rosie-draft", "quick_bruno-story"], noise: "white", db: 0 },
];
export const speechText = (clip) => SPEECH_TEXTS[clip.split("-").at(-1)];

// Cutout, harder tier: thin strokes around a solid shape (hair, grass, stems).
export function strokeLayout(seed, { count, cx, cy, radius, length }) {
  const r = rng(seed);
  return Array.from({ length: count }, () => {
    const a = r() * Math.PI * 2, l = length * (0.5 + r() * 0.5), bend = (r() * 2 - 1) * 0.6;
    const x0 = cx + Math.cos(a) * radius * 0.9, y0 = cy + Math.sin(a) * radius * 0.9;
    return { x0, y0, x1: x0 + Math.cos(a + bend) * l, y1: y0 + Math.sin(a + bend) * l,
      qx: x0 + Math.cos(a) * l * 0.6, qy: y0 + Math.sin(a) * l * 0.6, width: 1 + r() * 2 };
  });
}

// Image Upscaler: shapes and lines of text drawn at three times the input size. The input is
// that drawing shrunk by averaging each 3 by 3 block, so the drawing is the exact answer.
const WORDS = ["harbor", "maple", "lantern", "orchard", "copper", "meadow", "pebble", "willow", "summit", "violet",
  "canyon", "biscuit", "ferry", "garden", "thistle", "marble"];
export function upscaleScene(seed, { width, height, shapes, lines }) {
  const r = rng(seed), hue = () => Math.floor(r() * 360);
  return {
    background: hue(),
    shapes: Array.from({ length: shapes }, () => ({
      kind: pick(r, ["circle", "rect", "stripes"]), x: r() * width, y: r() * height,
      size: 20 + r() * Math.min(width, height) * 0.25, hue: hue(), light: 25 + Math.floor(r() * 50), angle: r() * Math.PI,
    })),
    lines: Array.from({ length: lines }, (_, i) => ({
      text: Array.from({ length: 2 + Math.floor(r() * 3) }, () => pick(r, WORDS)).join(" "),
      x: 10 + r() * width * 0.2, y: ((i + 1) * height) / (lines + 1), size: 24 + Math.floor(r() * 30),
    })),
  };
}
