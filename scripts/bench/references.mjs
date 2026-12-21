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
export const MERCHANTS = ["Juniper Hardware", "Brightwell Market", "Copper Kettle Cafe", "Northgate Office Supply",
  "Willow Lane Books", "Harbor Paint Co"];
export const ITEMS = ["Paper towels", "Desk lamp", "Printer ink", "Coffee beans", "Packing tape", "Notebooks",
  "Extension cord", "Paint roller", "Light bulbs", "Sticky notes", "Batteries", "Hand soap"];
// A guard set (scripts/bench/guards.mjs) passes its own merchants and items.
export function tableReference(seed, rows, { merchants = MERCHANTS, items = ITEMS } = {}) {
  const r = rng(seed);
  const out = [["Date", "Merchant", "Item", "Qty", "Amount"]];
  for (let i = 0; i < rows; i++) {
    const day = 1 + Math.floor(r() * 28), month = 1 + Math.floor(r() * 12);
    const date = "2026-" + String(month).padStart(2, "0") + "-" + String(day).padStart(2, "0");
    out.push([date, pick(r, merchants), pick(r, items), String(1 + Math.floor(r() * 12)), money(150 + Math.floor(r() * 19850))]);
  }
  return out;
}

// Missing receipts: one receipt per merchant, with the fields the tool extracts.
export function receiptReferences(seed, count, { merchants = MERCHANTS, items = ITEMS } = {}) {
  const r = rng(seed);
  return Array.from({ length: count }, (_, i) => {
    const lines = Array.from({ length: 2 + Math.floor(r() * 3) }, () => [pick(r, items), 150 + Math.floor(r() * 4850)]);
    const subtotal = lines.reduce((t, [, c]) => t + c, 0), tax = Math.round(subtotal * 0.08);
    const day = 1 + Math.floor(r() * 28), month = 1 + Math.floor(r() * 12);
    return {
      merchant: merchants[(i + Math.floor(r() * merchants.length)) % merchants.length],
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

// Trace My Toy: a toy built from ellipses. The reference outline is every border between two
// colours (parts of one colour merge), computed from the shapes, not the drawing.
const TOY_COLORS = ["#c8743c", "#e9b97a", "#5b8fd6", "#e5534b", "#68b36b", "#f2d04b", "#8d63c8"];
export function toyLayout(seed, { width, height }) {
  const r = rng(seed), cx = width / 2 + (r() - 0.5) * width * 0.1, cy = height * 0.55;
  const s = Math.min(width, height) * (0.17 + r() * 0.04);
  const body = pick(r, TOY_COLORS), patch = pick(r, TOY_COLORS.filter((c) => c !== body));
  // Back to front: later parts cover earlier ones.
  const parts = [
    { x: cx - s * 0.95, y: cy - s * 1.9, rx: s * 0.38, ry: s * 0.38, color: body },
    { x: cx + s * 0.95, y: cy - s * 1.9, rx: s * 0.38, ry: s * 0.38, color: body },
    { x: cx, y: cy + s * 0.35, rx: s * 1.05, ry: s * 1.2, color: body },
    { x: cx - s * 1.05, y: cy + s * 0.15, rx: s * 0.3, ry: s * 0.62, color: body, angle: 0.5 },
    { x: cx + s * 1.05, y: cy + s * 0.15, rx: s * 0.3, ry: s * 0.62, color: body, angle: -0.5 },
    { x: cx, y: cy + s * 0.5, rx: s * 0.6, ry: s * 0.7, color: patch },
    { x: cx, y: cy - s * 1.25, rx: s * 0.95, ry: s * 0.85, color: body },
    { x: cx, y: cy - s * 1.0, rx: s * 0.42, ry: s * 0.3, color: patch },
    { x: cx - s * 0.36, y: cy - s * 1.45, rx: s * 0.12, ry: s * 0.14, color: "#1d1a19" },
    { x: cx + s * 0.36, y: cy - s * 1.45, rx: s * 0.12, ry: s * 0.14, color: "#1d1a19" },
    { x: cx, y: cy - s * 1.1, rx: s * 0.13, ry: s * 0.09, color: "#1d1a19" },
  ];
  return parts.map((p) => ({ angle: 0, ...p }));
}
// The colour of the topmost part at each pixel centre: 0 for background, 1.. for each colour.
export function toyLabels(parts, width, height) {
  const labels = new Uint8Array(width * height), colors = [...new Set(parts.map((p) => p.color))];
  parts.forEach((p) => {
    const k = colors.indexOf(p.color);
    const c = Math.cos(p.angle), s = Math.sin(p.angle), reach = Math.max(p.rx, p.ry);
    for (let y = Math.max(0, Math.floor(p.y - reach)); y < Math.min(height, Math.ceil(p.y + reach)); y++)
      for (let x = Math.max(0, Math.floor(p.x - reach)); x < Math.min(width, Math.ceil(p.x + reach)); x++) {
        const dx = x + 0.5 - p.x, dy = y + 0.5 - p.y, u = dx * c + dy * s, v = -dx * s + dy * c;
        if ((u / p.rx) ** 2 + (v / p.ry) ** 2 <= 1) labels[y * width + x] = k + 1;
      }
  });
  return labels;
}

// Who Said What: a two-person call cut from the shipped voice samples. Each voice's draft and
// story recordings are split at their pauses into phrases; turns alternate between the two
// voices, and B sometimes speaks twice in a row.
export const DIALOGUES = [
  { name: "two-voices", seed: 61, voices: { A: "am_michael", B: "af_heart" }, db: null },
  { name: "similar-voices-10dB", seed: 63, voices: { A: "af_nova", B: "af_sky" }, db: 10 },
];
export function dialogueTurns(seed, turns = 12) {
  const r = rng(seed), out = [];
  for (let i = 0; i < turns; i++) {
    const who = !i ? "A" : out[i - 1].who === "A" ? "B" : r() < 0.25 ? "B" : "A";
    out.push({ who, gap: i ? 0.2 + r() * 0.5 : 0.5 });
  }
  return out;
}

// Clean Contacts: fictional people, some listed more than once with the variations a merged
// address book has. person is the true identity of each row; the panel never sees it.
export const FIRST = ["Avery", "Jordan", "Riley", "Morgan", "Casey", "Quinn", "Harper", "Rowan", "Emerson", "Sawyer",
  "Marlowe", "Tatum", "Linden", "Sutton", "Kendall", "Blair", "Hollis", "Ellery", "Peyton", "Reese"];
export const LAST = ["Abbott", "Brennan", "Calloway", "Delacroix", "Ellison", "Fairbanks", "Galloway", "Holloway",
  "Iverson", "Jardine", "Kingsley", "Lockwood", "Merriweather", "Northcott", "Oakley", "Pemberton", "Quillon",
  "Radcliffe", "Stanhope", "Thornbury"];
export const CITIES = ["Dover", "York", "Bristol", "Salem", "Auburn", "Fairview", "Milton", "Clayton"];
const DOMAINS = ["example.com", "example.org", "example.net"];
const VARIANTS = {
  // Same email, the name written another way.
  email: (c) => [[c.first.toUpperCase()[0] + ".", c.last].join(" "), c.email.toUpperCase(), ""],
  // One letter wrong in the name, a different address.
  typo: (c, r) => {
    const name = c.first + " " + c.last, i = 1 + Math.floor(r() * (name.length - 2));
    return [name.slice(0, i) + name[i + 1] + name[i] + name.slice(i + 2), c.first.toLowerCase() + "@" + c.domain2, c.city];
  },
  // Extra spaces and case; email left blank.
  spacing: (c) => [" " + (c.first + "  " + c.last).toLowerCase() + " ", "", c.city],
  // The name in the other order, a new address.
  order: (c) => [c.last + " " + c.first, c.first.toLowerCase() + "." + c.last.toLowerCase() + "@" + c.domain2, c.city],
};
// lookalikes adds that many different people whose name is one letter off someone listed.
// A guard set passes its own first names, last names and cities.
export function contactList(seed, { people, duplicates, variants, lookalikes = 0, first: firsts = FIRST, last: lasts = LAST,
  cities = CITIES }) {
  const r = rng(seed), used = new Set(), list = [];
  while (list.length < people) {
    const first = pick(r, firsts), last = pick(r, lasts);
    if (used.has(first + last)) continue;
    used.add(first + last);
    const domain = pick(r, DOMAINS);
    list.push({ first, last, email: first.toLowerCase() + "." + last.toLowerCase() + "@" + domain,
      domain2: pick(r, DOMAINS.filter((d) => d !== domain)), city: pick(r, cities) });
  }
  for (let k = 0; k < lookalikes; k++) {
    const c = list[k], i = 1 + Math.floor(r() * (c.last.length - 1)), letter = pick(r, [..."aeioulnrst"].filter((l) => l !== c.last[i]));
    const last = c.last.slice(0, i) + letter + c.last.slice(i + 1);
    list.push({ ...c, last, email: c.first.toLowerCase() + "." + last.toLowerCase() + "@" + c.domain2, city: pick(r, cities) });
  }
  const rows = list.map((c, person) => ({ person, cells: [c.first + " " + c.last, c.email, c.city] }));
  for (let k = 0; k < duplicates; k++) {
    const person = lookalikes + Math.floor(r() * (people - lookalikes));
    rows.push({ person, cells: VARIANTS[variants[k % variants.length]](list[person], r) });
  }
  // Shuffle so duplicates are not next to their originals.
  for (let i = rows.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [rows[i], rows[j]] = [rows[j], rows[i]];
  }
  return { headers: ["Name", "Email", "City"], rows: rows.map((x) => x.cells), person: rows.map((x) => x.person) };
}

// Find a Screenshot: each screenshot has a title, its key line and filler. words is what a
// person remembers word for word; related asks for it in other words.
export const SCREENSHOTS = [
  { title: "Settings", key: "Your plan renews on March 3 for 9.99", words: "plan renews", related: "when does my subscription get charged again" },
  { title: "Boarding pass", key: "Flight BX 214 to Lisbon boards at gate 12", words: "gate 12", related: "which door for my plane" },
  { title: "Network", key: "Guest Wi-Fi password maple river 42", words: "guest wi-fi password", related: "internet login for visitors" },
  { title: "Orders", key: "Order 4821 shipped and arrives Friday", words: "order 4821", related: "when will my package be delivered" },
  { title: "Calendar", key: "Dentist appointment Tuesday at 3:40 PM", words: "dentist appointment", related: "teeth cleaning visit time" },
  { title: "Library", key: "Two books are due back on Saturday", words: "books are due", related: "return borrowed novels deadline" },
  { title: "Messages", key: "Dinner moved to the Juniper Room at seven", words: "juniper room", related: "where are we eating tonight" },
  { title: "Parking", key: "Your car is parked on level 4 space 118", words: "level 4", related: "where did I leave the vehicle" },
  { title: "Recipe", key: "Bake the bread at 220 degrees for 35 minutes", words: "bake the bread", related: "oven temperature for the loaf" },
  { title: "Bank", key: "Transfer of 250.00 to savings is complete", words: "transfer of 250", related: "money moved into my reserve account" },
];
// The crowded tier puts one look-alike next to each screenshot: same topic, other details.
export const SCREENSHOT_LOOKALIKES = [
  { title: "Settings", key: "Your old plan ended on January 3" },
  { title: "Boarding pass", key: "Flight BX 412 to Porto boards at gate 21" },
  { title: "Network", key: "Home Wi-Fi network name is Orchard Lane" },
  { title: "Orders", key: "Order 4812 was cancelled and refunded" },
  { title: "Calendar", key: "Eye doctor appointment moved to Thursday" },
  { title: "Library", key: "Your library card expires in June" },
  { title: "Messages", key: "Lunch is at the Cedar Room at noon" },
  { title: "Parking", key: "The garage closes at 11 PM on level 2" },
  { title: "Recipe", key: "Bake the cookies at 180 degrees for 12 minutes" },
  { title: "Bank", key: "Transfer of 520.00 to checking is pending" },
];
export const SCREEN_FILLER = ["Updated just now", "Tap for more details", "Share", "Back", "Help and support",
  "Last synced 2 minutes ago", "Edit", "Notifications are on"];
