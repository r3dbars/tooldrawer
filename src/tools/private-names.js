// The replacement behind Private Copy, shared with the quality benchmark (scripts/bench) so it
// scores the panel's own copy. Imports only the shared contact pattern.
import { addressStart, maskPattern } from "./formats.js";

// The names editor's first text: each name the detector found, once, one per line. detected is
// the model's list of names per page, or null when detection failed.
export const suggestedNames = (detected) => [...new Set(detected?.flat())].join("\n");
// The names to hide from the editor's text, one per line.
export const nameList = (value) => value.split("\n");

// Each detected name and every email and phone number becomes [Private n]; the same text,
// in any case, keeps one alias. changes lists each alias with the first text it replaced.
export function substitute(text, names) {
  const map = new Map();
  let number = 1;
  // Aliases already in the text, found in one pass rather than one search each.
  const taken = new Set(text.match(/\[Private \d+\]/g));
  const terms = [...new Set(names.map((s) => s.trim()).filter(Boolean))].sort((a, b) => b.length - a.length);
  const esc = (s) => s.replace(/[.*+?^$()|[\]\\]/g, "\\$&");
  const contacts = maskPattern(text).source;
  const pattern = new RegExp([contacts, ...terms.map(esc)].join("|"), "gi");
  const copy = text.replace(pattern, (whole, offset) => {
    // "London. alex@example.org" keeps "London. " outside the alias.
    const cut = addressStart(text, offset, offset + whole.length) - offset;
    const match = whole.slice(cut);
    const key = match.toLowerCase();
    if (!map.has(key)) {
      while (taken.has("[Private " + number + "]")) number++;
      map.set(key, { alias: "[Private " + number + "]", match });
      number++;
    }
    return whole.slice(0, cut) + map.get(key).alias;
  });
  return { copy, changes: [...map.values()] };
}
