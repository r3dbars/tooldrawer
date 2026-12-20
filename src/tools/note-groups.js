// Note grouping behind Note Sorter and Feedback Themes, shared with the quality benchmark
// (scripts/bench) so it scores the panels' own groups and report. Pure, no imports.

// The message stays the person's guidance. err.code is a fixed reason for diagnostics.
export const coded = (message, code) => Object.assign(Error(message), { code });

export function noteLines(text) {
  if (text.length > 30000) throw coded("Use up to 30,000 characters per list.", "too_large");
  const notes = text.split(/\r\n?|\n/).map(s => s.trim()).filter(Boolean);
  if (notes.length < 2 || notes.length > 120)
    throw coded("Use 2 to 120 notes, one per line.", notes.length < 2 ? "empty_input" : "too_large");
  if (notes.some(note => note.length > 1000)) throw coded("Split notes longer than 1,000 characters across lines.", "too_large");
  return notes;
}

// Average-link clustering on normalized sentence embeddings. Keep source indices
// so identical lines remain distinct and each group reads in its original order.
export function groupNotes(vectors, target = 0) {
  const groups = vectors.map((_, i) => [i]);
  // A plain loop sums in the same order as reduce, without a callback per element.
  const scores = vectors.map(a => vectors.map(b => {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i] * b[i];
    return s;
  }));
  while (groups.length > Math.max(1, target)) {
    let best = -Infinity, left, right;
    for (const [i, a] of groups.entries()) {
      for (let j = i + 1; j < groups.length; j++) {
        const score = scores[a[0]][groups[j][0]];
        if (score > best) { best = score; left = i; right = j; }
      }
    }
    if (!target && best < 0.58) break;
    const a = groups[left], b = groups[right];
    for (const [k] of groups) {
      const mean = (scores[a[0]][k] * a.length + scores[b[0]][k] * b.length) / (a.length + b.length);
      scores[k][a[0]] = scores[a[0]][k] = mean;
    }
    a.push(...b);
    groups.splice(right, 1);
  }
  return groups.map(group => group.sort((a, b) => a - b));
}

// Labels are hints taken from the notes themselves. Prefer terms that recur
// within a group and are uncommon elsewhere in the list.
export function groupedText(notes, groups) {
  const skip = new Set("and are but can could for from have how into need our should that the their this was with would you your".split(" "));
  const terms = notes.map(note => new Set((note.toLowerCase().match(/[a-z]{3,}/g) || []).filter(w => !skip.has(w))));
  const counts = new Map();
  for (const words of terms) for (const w of words) counts.set(w, (counts.get(w) || 0) + 1);
  return groups.map((group, i) => {
    const scores = new Map();
    for (const index of group) for (const w of terms[index]) {
      scores.set(w, (scores.get(w) || 0) + 1 / Math.sqrt(counts.get(w)));
    }
    const words = [...scores.keys()].sort((a, b) => scores.get(b) - scores.get(a) || b.length - a.length);
    const heading = words.slice(0, 2).map(w => w[0].toUpperCase() + w.slice(1)).join(" · ");
    return ["# " + (heading || "Group " + (i + 1)), ...group.map(index => notes[index])].join("\n");
  }).join("\n\n");
}

// Feedback Themes: the column suggested for replies, by its heading, or -1.
export const replyColumn = (fields) => fields.findIndex((name) => /comment|feedback|response|reply|answer|review/i.test(name));

// Feedback Themes: the replies in one CSV column, each on one line, with its spreadsheet row.
// rows holds the row number of the heading and of each record, as parseCSV reports them.
export function surveyReplies(records, rows, column) {
  const replies = [], positions = [];
  records.forEach((record, i) => {
    const reply = record[column].replace(/[\r\n]+/g, " ").trim();
    if (!reply) return;
    replies.push(reply);
    positions.push(rows[i + 1]);
  });
  return { replies, positions };
}

// Each theme's suggested title: the heading groupedText gives it.
export const themeTitles = (notes, groups) => groups.map((g) => groupedText(notes, [g]).split("\n")[0].slice(2));

// The Feedback Themes report: themes with the same title combine, each with its response count
// and the quotes still enabled, word for word with their row.
export function themeReport(notes, positions, groups, titles, enabled) {
  const merged = new Map();
  groups.forEach((group, i) => {
    const name = titles[i].trim() || "Theme " + (i + 1);
    merged.set(name, [...(merged.get(name) || []), ...group]);
  });
  return [...merged]
    .map(([title, rows]) => {
      const quotes = rows.filter((j) => enabled[j]);
      return quotes.length
        ? [
            title + " · " + rows.length + (rows.length === 1 ? " response" : " responses"),
            ...quotes.map((j) => "Row " + positions[j] + " · " + notes[j]),
          ].join("\n")
        : "";
    })
    .filter(Boolean)
    .join("\n\n");
}
