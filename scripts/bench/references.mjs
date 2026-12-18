// Seeded reference data for the tool quality fixtures. Pure and DOM free: the benchmark page
// draws or synthesizes inputs from these, and Node tests check them. Every merchant, person and
// address is fictional; addresses use example domains.
import { rng } from "./quality.mjs";

const pick = (r, list) => list[Math.floor(r() * list.length)];
const money = (cents) => (cents / 100).toFixed(2);

// Caption: short sentences, each word synthesized on its own so its true span is known.
export const CAPTION_SENTENCES = [
  "Pack the green tent before the storm",
  "Maya found seven shells near the dock",
  "Turn left at the bakery and wait for me",
  "The quiet owl watched the empty field",
];

// Gaps in seconds between words of the caption fixture: short inside a sentence, long between.
export function captionGaps(seed, sentences = CAPTION_SENTENCES) {
  const r = rng(seed);
  return sentences.map((s) => s.split(" ").map((_, i) => (i ? 0.06 + r() * 0.18 : 0.45 + r() * 0.35)));
}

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

// Spreadsheet: a purchase table with fictional merchants and items.
const MERCHANTS = ["Juniper Hardware", "Brightwell Market", "Copper Kettle Cafe", "Northgate Office Supply",
  "Willow Lane Books", "Harbor Paint Co"];
const ITEMS = ["Paper towels", "Desk lamp", "Printer ink", "Coffee beans", "Packing tape", "Notebooks",
  "Extension cord", "Paint roller", "Light bulbs", "Sticky notes", "Batteries", "Hand soap"];
export function tableReference(seed, rows) {
  const r = rng(seed);
  const out = [["Date", "Merchant", "Item", "Qty", "Amount"]];
  for (let i = 0; i < rows; i++) {
    const day = 1 + Math.floor(r() * 28), month = 1 + Math.floor(r() * 12);
    const date = "2026-" + String(month).padStart(2, "0") + "-" + String(day).padStart(2, "0");
    out.push([date, pick(r, MERCHANTS), pick(r, ITEMS), String(1 + Math.floor(r() * 12)), money(150 + Math.floor(r() * 19850))]);
  }
  return out;
}

// Missing receipts: one receipt per merchant, with the fields the tool extracts.
export function receiptReferences(seed, count) {
  const r = rng(seed);
  return Array.from({ length: count }, (_, i) => {
    const lines = Array.from({ length: 2 + Math.floor(r() * 3) }, () => [pick(r, ITEMS), 150 + Math.floor(r() * 4850)]);
    const subtotal = lines.reduce((t, [, c]) => t + c, 0), tax = Math.round(subtotal * 0.08);
    const day = 1 + Math.floor(r() * 28), month = 1 + Math.floor(r() * 12);
    return {
      merchant: MERCHANTS[(i + Math.floor(r() * MERCHANTS.length)) % MERCHANTS.length],
      date: String(month).padStart(2, "0") + "/" + String(day).padStart(2, "0") + "/2026",
      lines: lines.map(([item, c]) => [item, money(c)]),
      subtotal: money(subtotal), tax: money(tax), total: money(subtotal + tax),
      contact: "billing@example.com",
    };
  });
}

// Blur Faces: where to draw cartoon faces. size is the face height in pixels.
export function faceLayout(seed, { count, width, height, min, max, tilt = 0 }) {
  const r = rng(seed), faces = [];
  for (let tries = 0; faces.length < count && tries < 500; tries++) {
    const size = min + r() * (max - min), w = size * 0.8;
    const cx = w / 2 + r() * (width - w), cy = size / 2 + r() * (height - size);
    const tone = Math.floor(r() * 4), hair = Math.floor(r() * 3), angle = (r() * 2 - 1) * tilt;
    // Keep faces apart so each reference mask belongs to one face.
    if (faces.some((f) => Math.abs(f.cx - cx) < (f.size * 0.8 + w) / 2 + 8 && Math.abs(f.cy - cy) < (f.size + size) / 2 + 8)) continue;
    faces.push({ cx, cy, size, tone, hair, angle });
  }
  return faces;
}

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
