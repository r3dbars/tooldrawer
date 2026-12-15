// Shared tool search. Plain module with no imports so it can be inlined into
// any page bundle. Aliases are phrases: an exact phrase hit beats a phrase that
// only contains the query, so "remove background" prefers Cutout over
// "remove background noise".
const aliases = {
  youtube: ["transcribe", "youtube link", "link", "url", "subtitles", "captions", "transcript", "video"],
  voice: [
    "tts", "text to speech", "text to audio", "read it aloud", "read aloud", "read out loud", "speak",
    "narration", "narrate", "voiceover", "voice over", "generate voice", "read directions", "half speed",
  ],
  transcribe: [
    "stt", "speech to text", "audio to text", "video to text", "recording to text", "voice to text",
    "transcript", "transcription", "captions", "subtitles", "meeting recording", "notes",
    "extract spoken words", "mp4",
  ],
  cutout: [
    "remove background", "remove bg", "erase background", "background remover", "transparent png",
    "transparent background", "cut out", "isolate subject", "photo", "image", "picture",
  ],
  "clean-audio": [
    "remove background noise", "background noise", "remove noise", "reduce noise", "noise reduction",
    "denoise", "hiss", "hum", "echo", "clean up audio", "enhance voice", "recording", "sound",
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

export function rank(tools, query) {
  const q = normalize(query.slice(0, 200))
    .replace(/ into /g, " to ")
    .replace(/^(turn|convert) /, "");
  if (!q) return tools.slice();
  const exact = tools.find(t => normalize(t.name) === q);
  if (exact) return [exact];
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
  return indexed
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
}
