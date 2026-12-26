// Frozen, data-only scorers. A trial selects a name, never code or thresholds.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export const isTextScorer = mode => mode === "punctuation" || mode === "row-labels";
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

const normalizeLines = text => text.replace(/\r\n?/g, "\n");

function read(file, mode) {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(file.path));
  assert(text.trim() && !/[\p{Cf}\p{Cc}]/u.test(text.replace(/[\r\n\t]/g, "")), "Empty or unsafe text");
  return mode === "row-labels" ? text : normalizeLines(text);
}

// Score the precise mark at each word boundary. Proper names in the independent
// reference can be capitalized even when the original transcript was lowercase.
function punctuation(source, reference) {
  const parts = text => text.trim().split(/(\s+)/);
  const input = parts(source);
  const words = input.filter((_, i) => i % 2 === 0);
  assert(words.every(word => /^[\p{L}\p{N}][\p{L}\p{M}\p{N}'’-]*$/u.test(word)), "Expected unpunctuated words");
  function marks(text, truth = false) {
    const tokens = parts(text.replace(/ -(?=\s|$)/g, "-"));
    assert(tokens.length === input.length, "Word count changed");
    const result = [];
    for (const [i, token] of tokens.entries()) {
      if (i % 2) {
        assert(token === input[i], "Spacing changed");
        continue;
      }
      const word = input[i];
      const mark = token.slice(word.length);
      const capital = word[0].toUpperCase() + word.slice(1);
      const mayCapitalize = truth || !i || input[i - 1].includes("\n\n") || /[.?!]/.test(result.at(-1)) || /^i(?:['’]|$)/.test(word);
      assert(token === word + mark || (mayCapitalize && token === capital + mark), "Word or case changed");
      assert(/^[.,?!:;-]?$/.test(mark), "Invalid punctuation");
      result.push(mark);
    }
    return result;
  }
  const wanted = marks(reference, true);
  assert(wanted.some(Boolean), "Missing reference marks");
  function score(text) {
    const got = marks(text);
    let right = 0, extra = 0, missed = 0, sentenceEnds = 0, endsRight = 0;
    for (const [i, mark] of wanted.entries()) {
      if (mark && mark === got[i]) right++;
      else {
        if (got[i]) extra++;
        if (mark) missed++;
      }
      if (/[.?!]/.test(mark)) {
        sentenceEnds++;
        if (mark === got[i]) endsRight++;
      }
    }
    const f1 = 2 * right / (2 * right + extra + missed);
    return { right, extra, missed, sentenceEnds, endsRight, f1, pass: f1 >= 0.75 };
  }
  const inputKey = words.map(w => w.toLowerCase());
  return { input: digest(inputKey), truth: digest([inputKey, wanted]), score, metric: "f1" };
}

// Strict CSV, including escaped quotes, quoted commas and embedded newlines.
// Empty cells and blank records matter because the reference uses row indices.
function csv(text) {
  const rows = [];
  let row = [], cell = "", quoted = false, closed = false;
  if (!/[\r\n]$/.test(text)) text += "\n";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (c === "," || c === "\n" || c === "\r") {
      row.push(cell);
      cell = "";
      closed = false;
      if (c !== ",") {
        if (c === "\r" && text[i + 1] === "\n") i++;
        rows.push(row);
        row = [];
      }
    } else {
      assert(!closed && (c !== '"' || !cell), "Malformed CSV quote");
      if (c === '"') quoted = true;
      else cell += c;
    }
  }
  assert(!quoted && rows.every(r => r.length === rows[0].length), "Malformed CSV");
  return rows;
}

// Truth is a JSON array of [zero-based data row, label] pairs. Infer the
// target from the frozen input and truth, never from the candidate's header.
function rowLabels(source, reference) {
  const [header, ...rows] = csv(source);
  assert(header.length >= 2 && header.every(name => name.trim()) && new Set(header).size === header.length, "Invalid CSV header");
  const truth = JSON.parse(reference);
  assert(Array.isArray(truth) && truth.length, "Missing label reference");
  const wanted = new Map();
  for (const pair of truth) {
    assert(Array.isArray(pair) && pair.length === 2, "Invalid label reference");
    const [i, label] = pair;
    assert(Number.isSafeInteger(i) && i >= 0 && i < rows.length && !wanted.has(i), "Invalid reference row");
    assert(typeof label === "string" && label.trim() && !/^\s*[=+@-]/.test(label), "Invalid reference label");
    wanted.set(i, label);
  }
  const targets = header.map((_, col) => col).filter(col =>
    rows.every((row, i) => (row[col].trim() === "") === wanted.has(i)));
  assert(targets.length === 1, "Reference must cover every blank of one column");
  const [col] = targets;
  const classes = new Set(rows.filter((_, i) => !wanted.has(i)).map(row => row[col]));
  assert(classes.size >= 2 && [...wanted.values()].every(label => classes.has(label)), "Unknown reference class");
  const columns = [...header, "Suggested " + header[col], "Confidence"];
  assert(new Set(columns).size === columns.length, "Ambiguous CSV header");
  function score(text) {
    const [names, ...output] = csv(text);
    assert(names.length === columns.length && names.every((name, i) => name === columns[i]), "Wrong CSV columns");
    assert(output.length === rows.length, "Row count changed");
    let right = 0, sure = 0, sureRight = 0;
    for (const [i, row] of output.entries()) {
      assert(rows[i].every((cell, j) => cell === row[j]), "Source row changed");
      const label = row.at(-2), confidence = row.at(-1);
      if (!wanted.has(i)) {
        assert(!label && !confidence, "Suggestion on an already labelled row");
        continue;
      }
      assert(classes.has(label) && !/^\s*[=+@-]/.test(label), "Invalid suggested label");
      assert(/^(?:100|[1-9]?\d)%$/.test(confidence), "Invalid confidence percentage");
      const hit = label === wanted.get(i);
      if (hit) right++;
      if (Number(confidence.slice(0, -1)) >= 80) {
        sure++;
        if (hit) sureRight++;
      }
    }
    const accuracy = right / wanted.size;
    return { blanks: wanted.size, right, accuracy, sure, sureRight, pass: accuracy >= 0.8 && (!sure || sureRight / sure >= 0.9) };
  }
  // Keep historical fixture keys stable without normalizing cells used for scoring.
  const input = digest([header.map(normalizeLines), rows.map(row => row.map(normalizeLines))]);
  return { input, truth: digest([...wanted].sort(([a], [b]) => a - b)), score, metric: "accuracy" };
}

export function textScore(mode, [expected, source, off, ...outputs]) {
  assert(isTextScorer(mode) && outputs.length, "Unknown text scorer or missing output");
  const adapter = mode === "punctuation" ? punctuation : rowLabels;
  const { input, truth, score, metric } = adapter(read(source, mode), read(expected));
  const control = score(read(off, mode));
  assert(!control.pass, "Model-off result also passes");
  const scores = outputs.map(file => {
    const result = score(read(file, mode));
    assert(result.pass && result[metric] > control[metric], "Missed independent reference or baseline " + JSON.stringify(result));
    assert.equal(file.sha256, outputs[0].sha256, "Cross-surface export mismatch");
    return { ...result, digest: file.sha256 };
  });
  return { mode, input, truth, controls: [control], scores };
}
