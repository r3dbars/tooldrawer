function normalize(text) {
  return text.replace(/\s+/g, " ").replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
}

// Return UTF-16 offsets suitable for source.slice(start, end).
export function checkQuote(source, quote) {
  if (typeof source !== "string" || typeof quote !== "string" || !quote.trim()) return null;

  const exact = source.indexOf(quote);
  if (exact !== -1) return { start: exact, end: exact + quote.length, exact: true };

  const needle = normalize(quote);
  let start = normalize(source).indexOf(needle);
  if (start === -1) return null;

  // Only collapsed whitespace changes offsets. Restore skipped units as we
  // cross each run, keeping both boundaries in the same coordinates.
  let end = start + needle.length;
  for (const run of source.matchAll(/\s{2,}/g)) {
    if (run.index >= end) break;
    const skipped = run[0].length - 1;
    if (run.index < start) start += skipped;
    end += skipped;
  }
  return { start, end, exact: false };
}
