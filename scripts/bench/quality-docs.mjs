// Scores for the document, OCR and data tool metrics. Pure functions with no DOM, so the
// benchmark page and Node tests load the same file. Inputs are synthetic fixtures and tool
// outputs; only numbers leave these functions.

// Lowercase letters and digits only.
export const textKey = (text) => String(text ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");

// Intersection over union of two [x, y, w, h] boxes.
export function boxIoU([ax, ay, aw, ah], [bx, by, bw, bh]) {
  const w = Math.max(0, Math.min(ax + aw, bx + bw) - Math.max(ax, bx)), h = Math.max(0, Math.min(ay + ah, by + bh) - Math.max(ay, by));
  const inter = w * h, union = aw * ah + bw * bh - inter;
  return union > 0 ? inter / union : 0;
}

// The share of box a that boxes cover, by pixel count on an integer grid.
export function covered([x, y, w, h], boxes) {
  const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.ceil(x + w), y1 = Math.ceil(y + h);
  let hit = 0, all = 0;
  for (let j = y0; j < y1; j++)
    for (let i = x0; i < x1; i++) {
      all++;
      if (boxes.some(([bx, by, bw, bh]) => i + 0.5 >= bx && i + 0.5 < bx + bw && j + 0.5 >= by && j + 0.5 < by + bh)) hit++;
    }
  return all ? hit / all : 0;
}

// Greedy one-to-one matching of found boxes to reference boxes, best IoU first. A pair counts
// at IoU >= minIoU. Returns precision, recall, F1 and the mean IoU of the matched pairs.
export function boxMatch(reference, found, minIoU = 0.5) {
  const pairs = [];
  reference.forEach((r, i) => found.forEach((f, j) => {
    const iou = boxIoU(r, f);
    if (iou >= minIoU) pairs.push([iou, i, j]);
  }));
  pairs.sort((a, b) => b[0] - a[0]);
  const usedR = new Set(), usedF = new Set(), ious = [];
  for (const [iou, i, j] of pairs) {
    if (usedR.has(i) || usedF.has(j)) continue;
    usedR.add(i);
    usedF.add(j);
    ious.push(iou);
  }
  const matched = ious.length;
  const precision = found.length ? matched / found.length : 1, recall = reference.length ? matched / reference.length : 1;
  return { reference: reference.length, found: found.length, matched, precision, recall,
    f1: precision + recall ? (2 * precision * recall) / (precision + recall) : 0,
    meanIoU: matched ? ious.reduce((a, b) => a + b, 0) / matched : 0 };
}

// Precision, recall and F1 of a found set against an expected set (of keys).
export function setScores(expected, found) {
  const want = new Set(expected), got = new Set(found);
  const right = [...got].filter((k) => want.has(k)).length;
  const precision = got.size ? right / got.size : want.size ? 0 : 1, recall = want.size ? right / want.size : 1;
  return { expected: want.size, found: got.size, right, precision, recall,
    f1: precision + recall ? (2 * precision * recall) / (precision + recall) : 0 };
}

// Searchable PDF: each reference word [text, box] is hit when a text-layer word with the same
// letters and digits overlaps it at IoU >= 0.5. Words are matched one to one, in reading order.
export function wordBoxHits(reference, words) {
  const pool = new Map();
  for (const w of words) {
    const k = textKey(w.text);
    if (k) (pool.get(k) ?? pool.set(k, []).get(k)).push(w);
  }
  let hits = 0, iouSum = 0;
  for (const [text, box] of reference) {
    const list = pool.get(textKey(text)) ?? [];
    let best = -1, bestIoU = 0.5;
    list.forEach((w, i) => {
      const iou = boxIoU(box, w.box);
      if (iou >= bestIoU) { best = i; bestIoU = iou; }
    });
    if (best < 0) continue;
    list.splice(best, 1);
    hits++;
    iouSum += bestIoU;
  }
  return { words: reference.length, hits, hitRate: reference.length ? hits / reference.length : 1, meanIoU: hits ? iouSum / hits : 0 };
}

// Support Ticket: the panel's report split into numbered steps and the Observed lines.
export function ticketSections(report) {
  const [, body = "", observed = ""] = /^Steps to reproduce\n([\s\S]*?)\n\nObserved\n([\s\S]*?)\n\nExpected\n/.exec(report) ?? [];
  const steps = [];
  for (const part of body.split(/\n\n(?=\d+\. )/)) {
    const m = /^(\d+)\. ([\s\S]*)$/.exec(part);
    if (m) steps[Number(m[1]) - 1] = m[2];
  }
  return { steps, observed: observed ? observed.split("\n") : [] };
}

// Support Ticket fields: each screen's button label belongs in its own numbered step, each
// error banner in Observed, and no planted email or phone number may appear in the report. A
// planted item counts as masked only when it is absent and its screen's step holds one
// "[redacted]" for it: a misread that slips past the mask is absent too, but not masked.
export function ticketScores(screens, report) {
  const { steps, observed } = ticketSections(report);
  const inStep = screens.map((s, i) => textKey(steps[i] ?? "").includes(textKey(s.button)));
  const anywhere = screens.map((s) => steps.some((t) => textKey(t).includes(textKey(s.button))));
  const errors = screens.filter((s) => s.error).map((s) => s.error);
  // An Observed line is right when it holds a planted error's words; each error counts once.
  const claimed = new Set();
  let rightLines = 0;
  for (const line of observed) {
    const k = textKey(line), at = errors.findIndex((e, i) => !claimed.has(i) && k.includes(textKey(e)));
    if (at >= 0) { claimed.add(at); rightLines++; }
  }
  const privates = screens.flatMap((s) => s.private);
  const leaked = privates.filter((p) => textKey(report).includes(textKey(p))).length;
  const masked = screens.reduce((n, s, i) => {
    const absent = s.private.filter((p) => !textKey(report).includes(textKey(p))).length;
    return n + Math.min(absent, (steps[i] ?? "").split("[redacted]").length - 1);
  }, 0);
  const tp = inStep.filter(Boolean).length + rightLines, fp = observed.length - rightLines;
  const fn = screens.length - inStep.filter(Boolean).length + errors.length - rightLines;
  return {
    screens: screens.length, steps: steps.filter(Boolean).length,
    stepRecall: inStep.filter(Boolean).length / screens.length,
    orderAccuracy: anywhere.filter(Boolean).length ? inStep.filter(Boolean).length / anywhere.filter(Boolean).length : 0,
    errorPrecision: observed.length ? rightLines / observed.length : errors.length ? 0 : 1,
    errorRecall: errors.length ? rightLines / errors.length : 1,
    fieldF1: tp + fp + fn ? (2 * tp) / (2 * tp + fp + fn) : 1,
    privateItems: privates.length, leaked, masked, maskRecall: privates.length ? masked / privates.length : 1,
  };
}

// Compare Estimates: the status of each item per bid from the panel's comparison text. An item
// is left out of a bid unless at least one of its lines there is "Listed".
export function leftOutPairs(text, items, bids) {
  const out = new Set();
  const blocks = text.split("\n\n");
  items.forEach((item, i) => {
    const lines = (blocks[i] ?? "").split("\n").slice(1);
    for (let b = 0; b < bids; b++) {
      // Each bid's part starts with its name; a bid with several matching lines continues below.
      const start = lines.findIndex((l) => l.startsWith("bid-" + b + " — "));
      const own = [];
      for (let k = start; k >= 0 && k < lines.length && (k === start || !/^bid-\d+ — /.test(lines[k])); k++) own.push(lines[k]);
      if (!own.some((l) => /(?:^bid-\d+ — )?Listed · /.test(l))) out.add(item + "|" + b);
    }
  });
  return out;
}

// The bid item a suggested term names: its letters start one of the item's wordings in the bids,
// as "site clean" starts "Site clean-up". A term under three letters names nothing.
export function itemOf(term, wordings) {
  const k = textKey(term);
  if (k.length < 3) return null;
  for (const [item, keys] of wordings) if ([...keys].some((w) => w.startsWith(k))) return item;
  return null;
}
// Compare Estimates over the bids (references-docs.mjs estimateBids) and the panel output
// { items, names, text }; catalog is every item a bid may hold.
export function estimateScores(bids, out, catalog) {
  const present = catalog.filter((item) => bids.some((b) => b.lines.some((l) => l.item === item && l.status !== "absent")));
  const wordings = new Map(present.map((item) => [item, new Set([textKey(item), ...bids.flatMap((b) => b.lines
    .filter((l) => l.item === item && l.text).map((l) => textKey(l.text.replace(/ (?:included|not included|\$[\d,.]+)$/, ""))))])]));
  const named = out.items.map((t) => itemOf(t, wordings));
  const itemPrecision = named.length ? named.filter(Boolean).length / named.length : 0;
  const itemRecall = present.length ? present.filter((item) => named.includes(item)).length / present.length : 1;
  // A flag on a term that names a bid item claims that item is left out of that bid; a flag on a
  // term that names no item (a misread or a stray line) is a false flag.
  const truth = [], found = [...leftOutPairs(out.text, out.names, bids.length)].map((p) => {
    const at = p.lastIndexOf("|"), item = itemOf(p.slice(0, at), wordings);
    return (item ?? "?" + p.slice(0, at)) + p.slice(at);
  });
  bids.forEach((b, i) => b.lines.forEach((l) => {
    if (present.includes(l.item) && (l.status === "absent" || l.status === "excluded")) truth.push(l.item + "|" + i);
  }));
  const left = setScores(truth, found);
  return { suggestedItems: out.items, items: present.length, suggested: named.length, itemPrecision, itemRecall,
    itemF1: itemPrecision + itemRecall ? (2 * itemPrecision * itemRecall) / (itemPrecision + itemRecall) : 0,
    leftOut: left.expected, flagged: left.found, leftPrecision: left.precision, leftRecall: left.recall, leftF1: left.f1 };
}

// Fill Forms: score the saved forms against the answers. `forms` is the reference, one list of
// [key, name] per file; `cards` lists each card's [file, name] destinations; `typed` and `saved`
// are the answer typed for each field and the value read back from the saved file, by file and
// name; `locked` pairs each field that is not the person's to fill with its value before and after.
export function formScores({ answers, forms, cards, typed, saved, locked }) {
  let right = 0, targets = 0, exact = 0, filled = 0;
  forms.forEach((fields, f) => {
    for (const [key, name] of fields) {
      targets++;
      const value = saved[f]?.[name];
      if (value === (answers[key] ?? "")) right++;
      if (typed[f]?.[name] != null) { filled++; if (value === typed[f][name]) exact++; }
    }
  });
  // Pairs of fields in different files that need the same answer, and whether they share a card.
  const keyOf = new Map(forms.flatMap((fields, f) => fields.map(([key, name]) => [f + "|" + name, key])));
  const cardOf = new Map(cards.flatMap((dests, c) => dests.map(([f, name]) => [f + "|" + name, c])));
  let need = 0, shared = 0, merged = 0, mergedRight = 0;
  const all = [...keyOf.keys()];
  for (let i = 0; i < all.length; i++)
    for (let j = i + 1; j < all.length; j++) {
      const same = keyOf.get(all[i]) === keyOf.get(all[j]);
      const together = cardOf.has(all[i]) && cardOf.get(all[i]) === cardOf.get(all[j]);
      if (same) { need++; if (together) shared++; }
      if (together) { merged++; if (same) mergedRight++; }
    }
  const unchanged = locked.filter(([before, after]) => before === after).length;
  return {
    fields: targets, right, fieldMatch: targets ? right / targets : 1,
    exactRate: filled ? exact / filled : 0,
    reuseRecall: need ? shared / need : 1, mergePrecision: merged ? mergedRight / merged : 1,
    locked: locked.length, untouched: locked.length ? unchanged / locked.length : 1,
  };
}

// YouTube: align parsed cues to the reference by text and start, then time error of the matched
// cues. A cue with the right words counts only when it starts within CUE_START_MS of the
// reference (when both have a time), so a brief rolling-caption copy at the wrong time is not
// credited as the cue. textMatchRate keeps the words-only share for reading results.
export const CUE_START_MS = 500;
export function cueScores(reference, cues) {
  const want = reference.map((c) => textKey(c.text)), got = cues.map((c) => textKey(c.text));
  const used = new Set(), textUsed = new Set();
  want.forEach((k) => {
    const j = got.findIndex((g, n) => g === k && !textUsed.has(n));
    if (j >= 0) textUsed.add(j);
  });
  let exact = 0;
  const errors = [];
  let from = 0;
  want.forEach((k, i) => {
    for (let j = from; j < got.length; j++) {
      if (used.has(j) || got[j] !== k) continue;
      if (cues[j].ms != null && reference[i].ms != null && Math.abs(cues[j].ms - reference[i].ms) > CUE_START_MS) continue;
      used.add(j);
      from = j + 1;
      if (cues[j].text === reference[i].text) exact++;
      if (cues[j].ms != null) errors.push(Math.abs(cues[j].ms - reference[i].ms));
      return;
    }
  });
  errors.sort((a, b) => a - b);
  return {
    cues: reference.length, found: cues.length, matched: used.size, matchRate: used.size / reference.length,
    textMatchRate: textUsed.size / reference.length,
    exactRate: exact / reference.length, extra: cues.length - used.size,
    startMaeMs: errors.length ? errors.reduce((a, b) => a + b, 0) / errors.length : null,
    startMaxMs: errors.length ? errors.at(-1) : null,
  };
}

// Redact: each sensitive span is hidden when every word in it is at least 95% covered.
// Precision is the share of covered words (at least half covered) that are sensitive.
export function redactScores(words, boxes) {
  const spans = new Map();
  let coveredWords = 0, coveredSensitive = 0;
  for (const w of words) {
    const share = covered(w.box, boxes);
    if (w.span != null) {
      const s = spans.get(w.span) ?? spans.set(w.span, true).get(w.span);
      spans.set(w.span, s && share >= 0.95);
    }
    if (share >= 0.5) {
      coveredWords++;
      if (w.span != null) coveredSensitive++;
    }
  }
  const hidden = [...spans.values()].filter(Boolean).length;
  return { spans: spans.size, hidden, spanRecall: spans.size ? hidden / spans.size : 1, coveredWords,
    wordPrecision: coveredWords ? coveredSensitive / coveredWords : 1, masks: boxes.length };
}
