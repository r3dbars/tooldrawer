// The passage search behind Find the Source and Find a Screenshot, shared with the quality
// benchmark (scripts/bench) so it ranks the way the panel does. Pure, no imports.

// A PDF page's text layer as the panels read it: each item's text, a line break where the
// item ends a line, else a space. items is pdf.js getTextContent().items.
export const pageText = (items) =>
  items
    .map((i) => (i.str || "") + (i.hasEOL ? "\n" : " "))
    .join("")
    .trim();

// Pages split into passages of up to 640 characters. Adjacent passages overlap by 100, so a
// match across a boundary stays quotable. lower holds each passage lowercased once.
export function passagesOf(pages) {
  const passages = [],
    lower = [];
  for (const p of pages) {
    for (let i = 0; i < p.text.length; i += 540) {
      const text = p.text.slice(i, i + 640).trim();
      if (text) {
        passages.push({ ...p, text });
        lower.push(text.toLowerCase());
      }
      if (i + 640 >= p.text.length) break;
    }
  }
  return { passages, lower };
}

const STOP = ["which", "of", "these", "is", "what", "the", "in", "and", "to", "a", "my", "does", "where"];
// The search phrase as the panel compares it: lowercased and trimmed.
export const searchPhrase = (query) => String(query ?? "").toLowerCase().trim();

// Up to 25 passages, best first, with their score. Exact search scores 2 for the whole phrase,
// else the share of its words found. Related wording (vectors and target given) scores the dot
// product of unit embeddings. Passages under the cutoff are left out.
export function rankPassages(passages, lower, q, { vectors, target } = {}) {
  const semantic = !!vectors;
  const terms = q.match(/[\p{L}\d]+/gu)?.filter((w) => !STOP.includes(w)) || [];
  return passages
    .map((p, i) => {
      const s = lower[i];
      const score = semantic
        ? vectors[i].reduce((sum, v, j) => sum + v * target[j], 0)
        : s.includes(q)
          ? 2
          : terms.filter((t) => s.includes(t)).length / Math.max(terms.length, 1);
      return { ...p, score };
    })
    .filter((p) => p.score >= (semantic ? 0.35 : 0.4))
    .sort((a, b) => b.score - a.score)
    .slice(0, 25);
}

// Find the Source's search: exact words, or related wording through embed(q), which returns
// { vectors, target } for the passages and the phrase. Related wording is offered for up to
// RELATED_LIMIT passages.
export const RELATED_LIMIT = 250;
export async function searchPassages(passages, lower, query, embed) {
  const q = searchPhrase(query);
  if (!q) throw Error("Enter a search phrase.");
  if (!embed) return rankPassages(passages, lower, q);
  if (passages.length > RELATED_LIMIT)
    throw Error("Use exact search or select fewer than 250 passages for related wording.");
  return rankPassages(passages, lower, q, await embed(q));
}
