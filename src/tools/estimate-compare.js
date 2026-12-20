// Compare Estimates' item list and matching, shared by the panel and the benchmark. Each page
// is { name, text } read from one estimate.

// The items the panel suggests first: the start of each line with a price, digit, "included"
// or "excluded", lowercased, without repeats, up to 24.
export function estimateItems(pages) {
  const items = pages
    .flatMap((p) => p.text.split("\n"))
    .filter((l) => /[$€£\d]|includ|exclud/i.test(l))
    .map((l) =>
      l
        .split(/[-:$€£\d]| (?:not |exclud|includ|extra)/i)[0]
        .trim()
        .toLowerCase(),
    )
    .filter(Boolean);
  return [...new Set(items)].slice(0, 24);
}

// The items to compare from the editor's text: one per line, trimmed, blank lines skipped.
export const itemList = (text) =>
  text
    .split("\n")
    .map((t) => t.trim())
    .filter(Boolean);

export function compareLines(pages, items, suggestions) {
  // Split and lowercase each page once rather than once per item.
  const split = pages.map((p) => p.text.split(/\n/).map((l) => [l, l.toLowerCase()]));
  return items
    .map((term) => {
      const tokens = term.toLowerCase().split(/\s+/);
      return [
        term,
        ...pages.map((p, k) => {
          const lines = split[k]
            .filter(([, l]) => tokens.every((t) => l.includes(t)))
            .map(([l]) => l);
          const suggested = suggestions?.get(term)?.get(p);
          if (!lines.length && suggested) return p.name + " — Possible match · " + suggested;
          return (
            p.name +
            " — " +
            (lines.length
              ? lines
                  .map((l) => {
                    const status = /\b(exclud\w*|not included|not covered|by owner|omit\w*|extra)\b/i.test(l)
                      ? "Excluded or extra"
                      : /(?:\d|included|covered)/i.test(l)
                        ? "Listed"
                        : "Unclear";
                    return status + " · " + l.trim();
                  })
                  .join("\n")
              : "Unclear")
          );
        }),
      ].join("\n");
    })
    .join("\n\n");
}
