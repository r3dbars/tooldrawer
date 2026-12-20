// The rules behind Compare, Client Check and Fit Thread, shared with the quality benchmark
// (scripts/bench) so it scores the panel's own output. Pure, no imports.

// A fixed reason the collector can group by. The message stays the person's guidance.
const failure = (message, code) => Object.assign(new Error(message), { code });

// A plain loop sums in the same order as reduce, without a callback per element.
const dot = (a, b) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};
export function passages(text) {
  if (text.length > 60000) throw failure("Choose an excerpt under 60,000 characters.", "too_large");
  const rows = [];
  let section = "";
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const value = line.trim();
    if (!value) continue;
    if (
      /^(?:#{1,6} |(?:included|excluded|not included|inclusions|exclusions|optional|included items|excluded items)\b)|^.{1,60}:$/i.test(
        value,
      )
    )
      section = value;
    rows.push({ n: index + 1, value, section });
  }
  if (!rows.length || rows.length > 300)
    throw failure("Use 1 to 300 nonempty lines at a time.", rows.length ? "too_large" : "empty_input");
  return rows;
}

// Match exact rows first. Similarity can suggest pairs but cannot suppress a change.
export function compareRows(old, next, vectors) {
  const free = new Set(next.keys()),
    pairs = new Map();
  const pair = (i, j) => {
    pairs.set(i, j);
    free.delete(j);
  };
  for (const sameSection of [true, false]) {
    old.forEach((row, i) => {
      if (pairs.has(i)) return;
      for (const j of free)
        if (row.value === next[j].value && (!sameSection || row.section === next[j].section)) {
          pair(i, j);
          break;
        }
    });
  }
  const candidates = [];
  old.forEach((_, i) => {
    if (!pairs.has(i))
      for (const j of free) {
        const score = dot(vectors[i], vectors[old.length + j]);
        if (score >= 0.54) candidates.push({ score, i, j });
      }
  });
  for (const { i, j } of candidates.sort((a, b) => b.score - a.score))
    if (!pairs.has(i) && free.has(j)) pair(i, j);
  const fmt = (r) =>
    "L" + r.n + " · " + (r.section && r.section !== r.value ? r.section + " › " : "") + r.value;
  const changes = [];
  old.forEach((row, i) => {
    const to = next[pairs.get(i)];
    if (!to) changes.push(["Removed", fmt(row), ""]);
    else if (row.value !== to.value || row.section !== to.section || row.n !== to.n)
      changes.push([row.value === to.value ? "Moved" : "Review pair", fmt(row), fmt(to)]);
  });
  for (const j of free) changes.push(["Added", "", fmt(next[j])]);
  return changes;
}

export function reviewNames(rows, names, client) {
  const normalize = (s) => s.trim().toLowerCase();
  return rows.flatMap(({ value, n }, i) => {
    const field = /^(?:prepared for|bill(?:ed)? to|invoice to|client|recipient|to|customer|dear)\b/i.test(
      value,
    );
    const other = names[i].filter((s) => normalize(s) !== normalize(client));
    if (!field && !other.length) return [];
    return [["L" + n + " · " + (field ? "Recipient" : "Check company"), value, other.join(" · ")]];
  });
}

// Fit Thread's character budgets, as the panel offers them; the first is its default.
export const THREAD_BUDGETS = { 500: "500 characters", 1500: "1,500 characters", 4000: "4,000 characters" };
export const THREAD_BUDGET = Number(Object.keys(THREAD_BUDGETS)[0]);

export function rankedLines(rows, vectors, limit) {
  const rank = rows.map((row, i) => ({ i, score: dot(vectors[0], vectors[i + 1]) }));
  const selected = new Set();
  let used = 0;
  for (const { i, score } of rank.sort((a, b) => b.score - a.score)) {
    // Offer a short selection even when the entire thread fits the export budget.
    if (selected.size >= 8 || (selected.size >= 2 && rank[0].score - score > 0.18)) break;
    const cost = rows[i].value.length + (selected.size ? 1 : 0);
    if (used + cost <= limit) {
      selected.add(i);
      used += cost;
    }
  }
  return selected;
}
