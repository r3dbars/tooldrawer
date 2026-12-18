// Shared tool search. Its only import is the plain search-boundary module, which
// scripts/site-assets.mjs inlines ahead of it for the /tools page. Aliases are
// phrases: an exact phrase hit beats a phrase that only contains the query, so
// "remove background" prefers Cutout over "remove background noise".
import { searchBoundary } from "../../tools/search-boundary.js";

const aliases = {
  youtube: ["transcribe", "youtube link", "link", "url", "subtitles", "captions", "transcript", "video"],
  voice: [
    "tts", "text to speech", "text to audio", "read it aloud", "read aloud", "read out loud", "speak",
    "narration", "narrate", "voiceover", "voice over", "generate voice", "read directions", "half speed",
    "hear", "listen", "voices", "narrator", "read back", "out loud",
  ],
  transcribe: [
    "stt", "speech to text", "audio to text", "video to text", "recording to text", "voice to text",
    "transcript", "transcription", "captions", "subtitles", "meeting recording", "notes",
    "extract spoken words", "mp4", "lecture", "interview", "typed out", "type out", "word for word", "verbatim",
  ],
  cutout: [
    "remove background", "remove bg", "erase background", "background remover", "transparent png",
    "transparent background", "cut out", "isolate subject", "photo", "image", "picture",
  ],
  "clean-audio": [
    "remove background noise", "background noise", "remove noise", "reduce noise", "noise reduction",
    "denoise", "hiss", "hum", "echo", "clean up audio", "enhance voice", "recording", "sound",
    "shorten pauses", "pauses", "silence", "silences", "dead air", "gaps", "clean up",
  ],
  extract: ["pdf to text", "image to text", "photo to text", "picture to text", "screenshot to text", "scan to text"],
  "searchable-pdf": [
    "searchable pdf", "merge pdfs", "merge pdf", "combine pdfs", "combine pdf", "can search", "search inside",
  ],
  upscale: [
    "enlarge", "sharpen", "enhance image", "photo", "picture", "higher resolution", "improve quality",
    "bigger", "clearer", "unblur", "2x", "4x",
  ],
};

const stop =
  /^(a|an|the|my|our|your|this|that|these|those|it|some|to|into|from|of|for|with|make|turn|convert|please|i|want|need|me|can|you|could|would|how|do)$/;

const normalize = (value) =>
  String(value ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

// Optimal string alignment distance, so a swapped pair ("transcirbe") costs 1.
function distance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev2 = null;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let d = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost);
      if (prev2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d = Math.min(d, prev2[j - 2] + 1);
      }
      row.push(d);
      if (d < best) best = d;
    }
    if (best > max) return max + 1;
    prev2 = prev;
    prev = row;
  }
  return prev[b.length];
}

// Limited typo tolerance: words of 5+ letters, same first letter, one edit
// (two for 8+ letters). Also matches a mistyped prefix of a longer word.
function nearMiss(word, tokens) {
  if (word.length < 5) return false;
  const max = word.length >= 8 ? 2 : 1;
  return tokens.some(
    (t) =>
      t[0] === word[0] &&
      t.length >= 4 &&
      (distance(word, t, max) <= max ||
        (t.length > word.length && distance(word, t.slice(0, word.length), max) <= max)),
  );
}

// Words that carry no task in a spoken request ("where can I get…").
const filler =
  /^(is|are|was|be|am|there|where|what|which|way|get|got|have|has|so|and|or|but|on|in|at|by|as|if|just|any|all|also|then|them|they|their|its|one|using|use|will|should|like|tool|app|something|someone|help|free|online|easy|quick|quickly)$/;
const root = (w) => w.replace(/^(.{3,}?)(ing|ed|es|s)$/, "$1");

// A request in a whole sentence rarely uses only words one tool knows. Suggest
// up to three tools that share its most telling words: a word few tools know
// counts for more, and a tool's own phrase ("background noise") for more again.
function suggest(indexed, q) {
  const words = [...new Set(q.split(" ").filter((w) => w.length > 1 && !stop.test(w) && !filler.test(w)).map(root))];
  const fields = indexed.map(({ title, tags, info }) =>
    [[title, 5], [tags, 3], [info, 1]].map(([text, weight]) => [new Set(text.split(" ").map(root)), weight]),
  );
  const scores = indexed.map(() => 0);
  for (const w of words) {
    const hits = fields.map((own) => Math.max(0, ...own.map(([set, weight]) => (set.has(w) ? weight : 0))));
    const n = hits.filter(Boolean).length;
    if (n) hits.forEach((h, i) => (scores[i] += h * Math.log(1 + indexed.length / n)));
  }
  const padded = ` ${q} `;
  indexed.forEach(({ phrases }, i) => {
    for (const p of phrases) if (p.includes(" ") && padded.includes(` ${p} `)) scores[i] += 3 * p.split(" ").length;
  });
  const top = Math.max(0, ...scores);
  if (top < 4) return [];
  return indexed
    .map(({ tool }, i) => ({ tool, score: scores[i] }))
    .filter((x) => x.score >= top / 2)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((x) => x.tool);
}

// With { suggest: true }, a query that no tool matches in full returns up to three
// loose matches instead of none, and the list carries suggested = true.
export function rank(tools, query, { suggest: loose = false } = {}) {
  const q = normalize(query.slice(0, 200))
    .replace(/ into /g, " to ")
    .replace(/^(turn|convert) /, "");
  if (!q) return tools.slice();
  const exact = tools.find(t => normalize(t.name) === q);
  if (exact) return [exact];
  // A job no tool can finish (PDF to Word) lists nothing. The list carries
  // boundary = { message, instead } so the page can say so and offer a related tool.
  const boundary = searchBoundary(query);
  if (boundary) {
    // Avoid promising a related tool outside this catalog.
    if (boundary.instead.length && !tools.some(t => boundary.instead.includes(t.id))) {
      boundary.message = boundary.message.split(". ")[0] + ".";
      boundary.instead = [];
    }
    return Object.assign([], { boundary });
  }
  const words = q.split(" ").filter((w) => !stop.test(w));
  const indexed = tools.map((tool) => {
    const phrases = [tool.id, ...(tool.tags ?? []), ...(aliases[tool.id] ?? [])].map(normalize);
    return {
      tool,
      title: normalize(tool.name),
      phrases,
      tags: phrases.join(" "),
      info: normalize([tool.tagline, tool.category].join(" ")),
    };
  });
  // Typos are only forgiven for words that no tool contains as typed.
  const fuzzy = new Set(
    words.filter((w) => !indexed.some((x) => x.title.includes(w) || x.tags.includes(w) || x.info.includes(w))),
  );
  const same = (w, t) => t === w || (fuzzy.has(w) && nearMiss(w, [t]));
  const ranked = indexed
    .map(({ tool, title, phrases, tags, info }) => {
      let score =
        title === q
          ? 100
          : title.startsWith(q)
            ? 90
            : title.includes(q)
              ? 80
              : phrases.includes(q)
                ? 75
                : tags.includes(q)
                  ? 70
                  : info.includes(q)
                    ? 60
                    : 0;
      if (!score && words.length) {
        const fields = [
          [title, 5],
          [tags, 3],
          [info, 1],
        ];
        const hits = words.map((w) => {
          for (const [text, weight] of fields) if (text.includes(w)) return weight;
          if (fuzzy.has(w)) for (const [text, weight] of fields) if (nearMiss(w, text.split(" "))) return weight / 2;
          return 0;
        });
        if (hits.every(Boolean)) {
          score = hits.reduce((a, b) => a + b) / words.length;
          // A misspelled whole phrase ("remove backgrund") still prefers its exact alias.
          const whole = [title, ...phrases].some((p) => {
            const t = p.split(" ").filter((w) => !stop.test(w));
            return t.length === words.length && t.every((x, i) => same(words[i], x));
          });
          if (whole) score += 1;
        }
      }
      return { tool, score };
    })
    .filter((x) => x.score)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.tool);
  if (ranked.length || !loose) return ranked;
  const suggested = suggest(indexed, q);
  if (suggested.length) suggested.suggested = true;
  return suggested;
}
