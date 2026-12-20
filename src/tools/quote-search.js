// How Clip, Prove a Quote and Find a Sound find a passage and the span they save, shared with
// the quality benchmark (scripts/bench) so it scores the clip the panel would save. Pure, no imports.

// Clip: lowercase letters, digits, apostrophes and spaces.
export const quoteKey = (text) => text.toLowerCase().replace(/[^a-z0-9' ]/g, "");

// Clip: a search over the transcript. Each hit is the matched words' span and nearby text.
// Match whole words, so "the" does not find "other". The last query word may
// be a prefix of a transcript word, so results stay visible while typing.
// Words that normalize to nothing, such as a lone dash, are skipped.
export function indexTranscript(words) {
  const tokens = [];
  words.forEach((word, index) => {
    for (const text of quoteKey(word.text).split(" ")) if (text) tokens.push({ text, index });
  });

  return (query) => {
    const parts = quoteKey(query).split(" ").filter(Boolean);
    const hits = [];
    if (!parts.length) return hits;
    const last = parts.length - 1;
    let previous = -1;
    for (let i = 0; i + last < tokens.length; i++) {
      if (tokens[i].index === previous) continue;
      let k = 0;
      while (k < last && tokens[i + k].text === parts[k]) k++;
      if (k < last || !tokens[i + last].text.startsWith(parts[last])) continue;
      const first = tokens[i].index, end = tokens[i + last].index + 1;
      previous = first;
      hits.push({
        start: words[first].start,
        end: words[end - 1].end,
        text: words
          .slice(Math.max(0, first - 3), end + 3)
          .map((word) => word.text)
          .join(" "),
      });
    }
    return hits;
  };
}

// Clip: the start and end fields for a chosen hit, a little before and after its words.
export function clipBounds(start, end, duration) {
  return {
    start: Math.max(0, start - 0.12).toFixed(2),
    end: (Math.floor(Math.min(end + 0.16, duration) * 100) / 100).toFixed(2),
  };
}

// Prove a Quote and Find a Sound: passages or sound labels holding the search text. Prove a Quote
// falls back to consecutive transcript words when no passage holds it.
export function findPassages(events, words, query, sound) {
  const target = query.toLowerCase().trim();
  const matches = events.filter((e) => e.text.toLowerCase().includes(target));
  if (!sound && !matches.length && target) {
    const clean = (s) => s.toLowerCase().replace(/[^\p{L}\d]/gu, "");
    const terms = target.split(/\s+/).map(clean);
    for (let i = 0; i <= words.length - terms.length; i++) {
      if (!terms.every((t, j) => clean(words[i + j].text) === t)) continue;
      const excerpt = words.slice(i, i + terms.length);
      matches.push({
        start: excerpt[0].start,
        end: excerpt.at(-1).end,
        text: excerpt.map((w) => w.text).join(" "),
      });
    }
  }
  return matches;
}

// Prove a Quote: two seconds of context on each side. Find a Sound: the labelled second itself.
export function passageBounds(match, duration, sound) {
  return {
    start: Math.max(0, match.start - (sound ? 0 : 2)).toFixed(3),
    end: Math.min(duration, match.end + (sound ? 0 : 2)).toFixed(3),
  };
}
