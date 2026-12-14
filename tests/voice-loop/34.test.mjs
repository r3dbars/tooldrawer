import test from "node:test";
import assert from "node:assert/strict";
import { splitSentences } from "../../src/tools/voice.js";

// Astral letters (two UTF-16 units each) that the letter filter keeps on their own.
const ASTRAL_LETTERS = ["𐐀", "𝒜", "𠀀", "𓀀", "𞤀"];
// Astral symbols that are not letters, so they always travel next to a letter.
const ASTRAL_SYMBOLS = ["😀", "🎉", "🧪", "🏳️‍🌈", "👩‍👩‍👧", "🇯🇵", "👍🏽"];
const BMP_WORDS = ["hello", "naïve", "café", "Ελλάδα", "мир", "שלום", "مرحبا", "नमस्ते", "日本語", "한국어", "éclair", "Zoë", "fiancée"];
const SPACES = [" ", "  ", "\n", "\t", " ", "　", " \n "];
const ENDS = [".", "!", "?", "?!", "…", ".”", "!)", ""];

// Deterministic generator so every run sees the same synthetic scripts.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function script(seed) {
  const r = rng(seed), pick = list => list[Math.floor(r() * list.length)];
  const word = () => {
    const roll = r();
    if (roll < 0.35) return pick(BMP_WORDS);
    if (roll < 0.6) return pick(ASTRAL_LETTERS).repeat(1 + Math.floor(r() * 4));
    if (roll < 0.8) return pick(BMP_WORDS) + pick(ASTRAL_SYMBOLS);
    if (roll < 0.95) return pick(ASTRAL_SYMBOLS) + pick(ASTRAL_LETTERS) + pick(BMP_WORDS);
    // An unbroken run longer than the 220-unit limit forces hard cuts at shifting offsets.
    let run = "x".repeat(Math.floor(r() * 3));
    const target = 230 + Math.floor(r() * 500);
    while (run.length < target) run += r() < 0.5 ? pick(ASTRAL_LETTERS) : pick(ASTRAL_SYMBOLS) + "k";
    return run + pick(ASTRAL_LETTERS);
  };
  let out = "";
  const sentences = 20 + Math.floor(r() * 40);
  for (let s = 0; s < sentences; s++) {
    const words = 1 + Math.floor(r() * 30);
    for (let w = 0; w < words; w++) out += (w ? pick(SPACES) : "") + word();
    out += pick(ENDS) + pick(SPACES);
  }
  return out;
}

function check(text, label) {
  const parts = splitSentences(text);
  const clean = text.replace(/\s+/g, " ").trim();
  assert.ok(parts.length > 0, label);
  parts.forEach((p, i) => {
    assert.ok(p.isWellFormed(), `${label}: part ${i} has a lone surrogate at ${JSON.stringify(p.slice(0, 2))}…${JSON.stringify(p.slice(-2))}`);
    assert.ok(p.length > 0 && p.length <= 220, `${label}: part ${i} length ${p.length}`);
    assert.equal(p, p.trim(), `${label}: part ${i} has edge whitespace`);
  });
  // No letter, number or symbol is lost or duplicated. Punctuation is left out because a hard cut
  // can strand a closing "." that the letter filter then drops; that is not a surrogate issue.
  const spoken = s => s.replace(/[\s\p{P}]/gu, "");
  assert.equal(spoken(parts.join("")), spoken(clean), label);
  return parts;
}

test("long mixed Unicode scripts never split a surrogate pair or drop a spoken character", () => {
  let hardCuts = 0;
  for (let seed = 1; seed <= 300; seed++) {
    const text = script(seed);
    assert.ok(text.isWellFormed(), `seed ${seed} input`);
    const parts = check(text, `seed ${seed}`);
    hardCuts += parts.filter(p => p.length >= 219 && !p.includes(" ")).length;
  }
  // The scripts must actually reach the hard-cut path, not only word-boundary cuts.
  assert.ok(hardCuts > 100, `only ${hardCuts} hard cuts exercised`);
});

test("a hard cut at every offset keeps each astral character whole", () => {
  for (const ch of [...ASTRAL_LETTERS, "😀", "🇯🇵"]) {
    for (let k = 0; k <= 240; k++) {
      // "Go " puts the only space before 90 units, so the splitter must cut by length.
      const text = "Go " + "x".repeat(k) + ch + "y".repeat(250) + ".";
      const parts = check(text, `${ch} at ${3 + k}`);
      if (3 + k === 219 && ch.length === 2) {
        // The pair occupies units 219-220, so the first part stops before it.
        assert.equal(parts[0].length, 219, `${ch} straddling the limit`);
        assert.ok(parts[1].startsWith(ch), `${ch} starts the next part`);
      }
    }
  }
});

test("runs made only of astral letters split at either parity without lone halves", () => {
  for (const ch of ASTRAL_LETTERS) {
    for (let lead = 0; lead <= 3; lead++) {
      for (const count of [109, 110, 111, 220, 221, 500]) {
        const text = "A " + "z".repeat(lead) + ch.repeat(count) + " and " + (ch + "q").repeat(count) + "!";
        check(text, `${ch} lead ${lead} count ${count}`);
      }
    }
  }
});
