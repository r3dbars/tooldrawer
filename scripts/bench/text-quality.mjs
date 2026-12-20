// Quality metrics for the text tools. Pure functions with no imports but the shared rank scores,
// so the benchmark page and Node tests load the same file. They score what the panel shows against the planted truth in
// text-references.mjs and return numbers only.

import { rankScores } from "./quality.mjs";

const ratio = (a, b, empty = 1) => (b ? a / b : empty);
const f1 = (p, r) => (p + r ? (2 * p * r) / (p + r) : 0);
const squash = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

// Compare: a change card's line, "L12 · Section › text" or "L12 · text", back to its text.
export function cardText(line) {
  const rest = String(line ?? "").replace(/^L\d+ · /, "");
  const at = rest.lastIndexOf(" › ");
  return at < 0 ? rest : rest.slice(at + 3);
}
const KIND = { reword: "Review pair", move: "Moved", add: "Added", delete: "Removed" };
// Change cards ([kind, before, after], as compareRows returns them) against the planted edits.
// A card is right when its kind and line text match one planted edit; every other card is a
// false change, such as an untouched line reported because a line above it moved.
export function changeScores(edits, cards) {
  const open = new Set(edits.keys());
  let right = 0, shifted = 0;
  for (const [kind, before, after] of cards) {
    const b = cardText(before), a = cardText(after);
    // An untouched line whose number changed because lines above it were added or removed.
    if (kind === "Moved" && before.replace(/^L\d+/, "") === after.replace(/^L\d+/, "") && !edits.some((e) => e.kind === "move" && e.before === b)) shifted++;
    const hit = [...open].find((i) => {
      const e = edits[i];
      return KIND[e.kind] === kind && (e.before ?? "") === (before ? b : "") && (e.after ?? "") === (after ? a : "");
    });
    if (hit === undefined) continue;
    open.delete(hit);
    right++;
  }
  const precision = ratio(right, cards.length), recall = ratio(right, edits.length);
  return { edits: edits.length, cards: cards.length, right, falseChanges: cards.length - right, shifted, precision, recall, f1: f1(precision, recall) };
}

// Client Check: flags ([label, line, names], as reviewNames returns them) against the planted
// names of other clients. A name is caught when any line it is on is flagged, since the person
// then reads that line. A flag is right when its line holds a planted name; a recipient line,
// flagged by design, counts only when it holds one.
export function flagScores(proposals, flagsPer) {
  let names = 0, caught = 0, listed = 0, flags = 0, right = 0;
  proposals.forEach(({ planted, recipients }, k) => {
    const flagged = new Map(flagsPer[k].map(([label, , found]) => [Number(/^L(\d+)/.exec(label)?.[1]), found]));
    const plantedLines = new Set(planted.flatMap((p) => p.lines));
    for (const p of planted) {
      names++;
      if (p.lines.some((n) => flagged.has(n))) caught++;
      const words = p.name.toLowerCase().split(" ");
      if (p.lines.some((n) => words.some((w) => String(flagged.get(n) ?? "").toLowerCase().includes(w)))) listed++;
    }
    for (const [n] of flagged) {
      if (recipients.includes(n) && !plantedLines.has(n)) continue;
      flags++;
      if (plantedLines.has(n)) right++;
    }
  });
  const recall = ratio(caught, names), precision = ratio(right, flags);
  return { names, caught, listed, flags, falseFlags: flags - right, recall, nameRecall: ratio(listed, names), precision, f1: f1(precision, recall) };
}

// Private Copy. Word tokens and an alias such as "[Private 3]" as one token.
const TOKEN = /\[Private \d+\]|[\p{L}\p{N}]+|[^\s\p{L}\p{N}]/gu;
const tokens = (text) => [...text.matchAll(TOKEN)].map((m) => ({ text: m[0], start: m.index, end: m.index + m[0].length }));
const isWord = (t) => /[\p{L}\p{N}]/u.test(t);
// Pairs [i, j] of equal tokens on a longest common subsequence of a and b.
function commonTokens(a, b) {
  const n = a.length, m = b.length, w = m + 1, dp = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i * w + j] = a[i] === b[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
  const pairs = [];
  for (let i = 0, j = 0; i < n && j < m;) {
    if (a[i] === b[j]) { pairs.push([i, j]); i++; j++; } else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) i++; else j++;
  }
  return pairs;
}
// The original text and its planted mentions against the copy the panel made. The copy is
// aligned to the original word by word: a mention is replaced when none of its words survive,
// and its replacement is the aliases that stand in the gap it left.
//   recall       mentions fully replaced
//   leaked       distinct private strings (names, nicknames, emails, phone line numbers,
//                street names) still in the copy, in any case
//   consistency  people, emails, phones and addresses whose every mention got the same aliases
//   precision    replaced words that were private, so ordinary words are left alone
export function privateScores({ text, mentions, secrets }, copy) {
  if (typeof copy !== "string") throw Error("Expected the copy text");
  const a = tokens(text), b = tokens(copy);
  const pairs = commonTokens(a.map((t) => t.text), b.map((t) => t.text));
  const keptA = new Int32Array(a.length).fill(-1);
  for (const [i, j] of pairs) keptA[i] = j;
  // For each original token, the copy tokens in the gap around it (between kept neighbours).
  const gapOf = (i) => {
    let lo = i, hi = i;
    while (lo >= 0 && keptA[lo] < 0) lo--;
    while (hi < a.length && keptA[hi] < 0) hi++;
    const from = lo < 0 ? 0 : keptA[lo] + 1, to = hi >= a.length ? b.length : keptA[hi];
    return b.slice(from, to).filter((t) => t.text.startsWith("[Private")).map((t) => t.text);
  };
  const privateWord = new Uint8Array(a.length);
  const byEntity = new Map();
  let replaced = 0;
  for (const m of mentions) {
    const own = a.flatMap((t, i) => (t.start >= m.start && t.end <= m.end && isWord(t.text) ? [i] : []));
    own.forEach((i) => (privateWord[i] = 1));
    const gone = own.length > 0 && own.every((i) => keptA[i] < 0);
    if (gone) replaced++;
    const aliases = gone ? [...new Set(own.flatMap(gapOf))].sort().join(" ") : null;
    byEntity.set(m.entity, [...(byEntity.get(m.entity) || []), aliases]);
  }
  const consistent = [...byEntity.values()].filter((list) => list.every((x) => x && x === list[0])).length;
  const lowerCopy = copy.toLowerCase(), copyWords = new Set(b.map((t) => t.text.toLowerCase()));
  const leaked = secrets.filter((s) => (s.text ? lowerCopy.includes(s.text.toLowerCase()) : copyWords.has(s.word.toLowerCase()))).length;
  let removedWords = 0, removedPrivate = 0;
  a.forEach((t, i) => {
    if (!isWord(t.text) || keptA[i] >= 0) return;
    removedWords++;
    removedPrivate += privateWord[i];
  });
  return {
    mentions: mentions.length, replaced, recall: ratio(replaced, mentions.length), secrets: secrets.length, leaked,
    entities: byEntity.size, consistent, consistency: ratio(consistent, byEntity.size),
    removedWords, precision: ratio(removedPrivate, removedWords),
  };
}

// Fit Thread: the lines each question's selection kept against the planted ones.
//   recall      planted lines kept      precision   kept lines that were planted
//   keptRatio   characters kept over the thread's characters
//   reversals   late corrections kept, where the thread has them
export function excerptScores({ lines, planted, reversals }, selections) {
  let want = 0, got = 0, kept = 0, keptChars = 0, rev = 0, revs = 0;
  const total = lines.reduce((t, l) => t + l.length, 0);
  planted.forEach((need, q) => {
    const sel = new Set(selections[q]);
    want += need.length;
    got += need.filter((i) => sel.has(i)).length;
    kept += sel.size;
    for (const i of sel) keptChars += lines[i].length;
    if (reversals?.[q] >= 0) { revs++; if (sel.has(reversals[q])) rev++; }
  });
  const recall = ratio(got, want), precision = ratio(got, kept);
  return { questions: planted.length, planted: want, found: got, kept, recall, precision, f1: f1(precision, recall),
    keptRatio: ratio(keptChars, total * planted.length, 0), ...(revs && { reversals: revs, reversalRecall: rev / revs }) };
}

// Clustering agreement between true topics and the groups shown, each group a list of indices.
//   ari       adjusted Rand index (1 is the same partition, about 0 is chance)
//   vMeasure  harmonic mean of homogeneity and completeness
//   countError  groups shown minus true topics
export function clusterScores(topics, groups) {
  const n = topics.length, label = new Array(n).fill(-1);
  groups.forEach((g, k) => g.forEach((i) => (label[i] = k)));
  if (label.some((l) => l < 0) || groups.flat().length !== n) throw Error("Groups must cover every item once");
  const keys = [...new Set(topics)], cell = new Map(), rows = new Map(), cols = new Map();
  topics.forEach((t, i) => {
    const key = t + "\u0000" + label[i];
    cell.set(key, (cell.get(key) || 0) + 1);
    rows.set(t, (rows.get(t) || 0) + 1);
    cols.set(label[i], (cols.get(label[i]) || 0) + 1);
  });
  const c2 = (x) => (x * (x - 1)) / 2, sum = (m) => [...m.values()].reduce((t, x) => t + c2(x), 0);
  const index = sum(cell), a = sum(rows), b = sum(cols), expected = (a * b) / c2(n), max = (a + b) / 2;
  const ari = max === expected ? 1 : (index - expected) / (max - expected);
  const H = (m) => -[...m.values()].reduce((t, x) => t + (x / n) * Math.log(x / n), 0);
  const hc = H(rows), hk = H(cols);
  let hck = 0, hkc = 0;
  for (const [key, x] of cell) {
    const [t, k] = key.split("\u0000");
    hck -= (x / n) * Math.log(x / cols.get(Number(k)));
    hkc -= (x / n) * Math.log(x / rows.get(t));
  }
  const homogeneity = hc ? 1 - hck / hc : 1, completeness = hk ? 1 - hkc / hk : 1;
  return { items: n, topics: keys.length, groups: groups.length, countError: groups.length - keys.length,
    singletons: groups.filter((g) => g.length === 1).length, ari, homogeneity, completeness,
    vMeasure: f1(homogeneity, completeness) };
}

// Feedback Themes: the report text the person copies, against the replies in the export.
// Each theme is a block: a heading, then "Row N · quote" lines.
//   verbatim   replies quoted exactly once, word for word, with their spreadsheet row
//   invented   quote lines that match no reply and row
//   plus clusterScores of the themes the quotes landed in
export function themeScores(replies, report) {
  const blocks = String(report).split("\n\n").filter(Boolean).map((block) => block.split("\n").slice(1).map((line) => {
    const m = /^Row (\d+) · (.*)$/.exec(line);
    return m ? { row: Number(m[1]), text: m[2] } : { row: null, text: line };
  }));
  const seen = new Map(), groups = [];
  let invented = 0, headingCounts = 0;
  for (const quotes of blocks) {
    const group = [];
    for (const q of quotes) {
      const i = replies.findIndex((r) => r.row === q.row && squash(r.text) === squash(q.text));
      if (i < 0) { invented++; continue; }
      seen.set(i, (seen.get(i) || 0) + 1);
      group.push(i);
    }
    if (group.length) groups.push(group);
  }
  for (const block of String(report).split("\n\n").filter(Boolean)) {
    const [heading, ...quotes] = block.split("\n");
    if (new RegExp(" · " + quotes.length + " responses?$").test(heading)) headingCounts++;
  }
  const verbatim = replies.filter((_, i) => seen.get(i) === 1).length;
  // For the agreement score a reply quoted twice counts in its first theme, and a dropped reply
  // forms a group of its own.
  const placed = new Set(), all = [];
  for (const g of groups) {
    const own = g.filter((i) => !placed.has(i) && placed.add(i));
    if (own.length) all.push(own);
  }
  for (const i of replies.keys()) if (!placed.has(i)) all.push([i]);
  return { replies: replies.length, quoted: verbatim, verbatim: ratio(verbatim, replies.length), invented,
    themes: blocks.length, headingCounts: ratio(headingCounts, blocks.length),
    ...clusterScores(replies.map((r) => r.theme), all) };
}

// Each text task's scores from what the panel showed for every case in a tier.
const sum = (list, key) => list.reduce((t, x) => t + (x[key] ?? 0), 0);
const div = (a, b, empty = 1) => (b ? a / b : empty);

export function textScore(task, reference, out) {
  if (task === "compare") {
    const each = reference.map((edits, k) => changeScores(edits, out[k]));
    const precision = div(sum(each, "right"), sum(each, "cards")), recall = div(sum(each, "right"), sum(each, "edits"));
    return { pairs: each.length, edits: sum(each, "edits"), cards: sum(each, "cards"), right: sum(each, "right"),
      falseChanges: sum(each, "falseChanges"), shifted: sum(each, "shifted"), precision, recall, f1: f1(precision, recall) };
  }
  if (task === "client-check") {
    // For reading a result by eye in results.json: the synthetic names missed and lines flagged wrongly.
    const missed = reference.flatMap((p, k) => p.planted.filter((x) => !x.lines.some((n) => out[k].some(([label]) => label.startsWith("L" + n + " ")))).map((x) => x.kind + ": " + x.name));
    const falseLines = reference.flatMap((p, k) => out[k].filter(([label]) => {
      const n = Number(/^L(\d+)/.exec(label)[1]);
      return !p.planted.some((x) => x.lines.includes(n)) && !p.recipients.includes(n);
    }).map(([, line, names]) => line + " => " + names));
    return { proposals: reference.length, ...flagScores(reference, out), missed, falseLines };
  }
  if (task === "private-copy") {
    const each = reference.map((ref, k) => privateScores(ref, out[k]));
    return { batches: each.length, mentions: sum(each, "mentions"), replaced: sum(each, "replaced"),
      recall: div(sum(each, "replaced"), sum(each, "mentions")), secrets: sum(each, "secrets"), leaked: sum(each, "leaked"),
      entities: sum(each, "entities"), consistent: sum(each, "consistent"), consistency: div(sum(each, "consistent"), sum(each, "entities")),
      removedWords: sum(each, "removedWords"), copies: out,
      precision: div(each.reduce((t, x) => t + x.precision * x.removedWords, 0), sum(each, "removedWords")) };
  }
  if (task === "fit-thread") return excerptScores(reference, out);
  if (task === "cluster") return clusterScores(reference, out);
  if (task === "feedback") return themeScores(reference, out);
  if (task === "find-source") {
    const { words, related } = rankScores(out.map((h) => ({ mode: h.mode, rank: h.pages.indexOf(reference[h.query]) + 1 })));
    return { queries: words.queries, wordsTop1: words.top1, wordsMrr: words.mrr, relatedTop1: related.top1, relatedMrr: related.mrr };
  }
  return null;
}
