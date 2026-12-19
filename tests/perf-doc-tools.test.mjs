// Equivalence checks for the faster document helpers. Each "reference" below is
// the previous implementation, kept here so the new code is compared against it
// on edge cases and seeded random input. Timings are reported, never asserted.
import test from "node:test";
import assert from "node:assert/strict";
import { groupNotes } from "../src/tools/notes.js";
import { compareRows, passages, rankedLines } from "../src/tools/review.js";
import { documentTool } from "../src/tools/documents.js";
import { addressStart, mask, maskPattern, maskedLines } from "../src/tools/formats.js";

// Previous formats.js behavior: the patterns, with each address trimmed after a
// sentence break ("London. alex@") as the fast path does.
const refMask = (text) => text.replace(maskPattern(text), (m, at) => {
  const cut = addressStart(text, at, at + m.length) - at;
  return m.slice(0, cut) + "[redacted]";
});
function refMaskedLines(lines) {
  let text = "";
  const spans = lines.map((line) => {
    const start = text.length;
    text += line.text.trim();
    const end = text.length;
    text += "\n";
    return { start, end, line };
  });
  const found = new Set();
  let offset = 0;
  for (const match of text.matchAll(maskPattern(text))) {
    const start = addressStart(text, match.index, match.index + match[0].length);
    while (offset < spans.length && spans[offset].end <= start) offset++;
    for (let i = offset; i < spans.length && spans[i].start < match.index + match[0].length; i++)
      found.add(spans[i].line);
  }
  return [...found];
}

// Previous notes.js and review.js behavior, with the reduce-based dot product.
const refDot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
function refGroupNotes(vectors, target = 0) {
  const groups = vectors.map((_, i) => [i]);
  const scores = vectors.map((a) => vectors.map((b) => refDot(a, b)));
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
  return groups.map((group) => group.sort((a, b) => a - b));
}
function refRankedLines(rows, vectors, limit) {
  const rank = rows.map((row, i) => ({ i, score: refDot(vectors[0], vectors[i + 1]) }));
  const selected = new Set();
  let used = 0;
  for (const { i, score } of rank.sort((a, b) => b.score - a.score)) {
    if (selected.size >= 8 || (selected.size >= 2 && rank[0].score - score > 0.18)) break;
    const cost = rows[i].value.length + (selected.size ? 1 : 0);
    if (used + cost <= limit) {
      selected.add(i);
      used += cost;
    }
  }
  return selected;
}
function refCompareRows(old, next, vectors) {
  const free = new Set(next.keys()), pairs = new Map();
  const pair = (i, j) => { pairs.set(i, j); free.delete(j); };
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
        const score = refDot(vectors[i], vectors[old.length + j]);
        if (score >= 0.54) candidates.push({ score, i, j });
      }
  });
  for (const { i, j } of candidates.sort((a, b) => b.score - a.score))
    if (!pairs.has(i) && free.has(j)) pair(i, j);
  const fmt = (r) => "L" + r.n + " · " + (r.section && r.section !== r.value ? r.section + " › " : "") + r.value;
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

function random(seed) {
  return () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296);
}
function bench(t, name, fresh, previous, ms = 150) {
  const time = (f) => {
    f();
    let n = 0;
    const start = performance.now();
    while (performance.now() - start < ms) f(), n++;
    return ((performance.now() - start) / n).toFixed(3);
  };
  t.diagnostic(`${name}: previous ${time(previous)} ms, new ${time(fresh)} ms`);
}

const lineIndexes = (lines, picked) => picked.map((line) => lines.indexOf(line));
function sameMasks(text) {
  assert.equal(mask(text), refMask(text), JSON.stringify(text));
  const lines = text.split("\n").map((t) => ({ text: t }));
  assert.deepEqual(lineIndexes(lines, maskedLines(lines)), lineIndexes(lines, refMaskedLines(lines)), JSON.stringify(text));
}

test("masks match the previous patterns on edge cases", () => {
  for (const text of [
    "",
    "@",
    "@@",
    "a@b.co",
    "a@b.c",
    "a @b.co",
    "a  @b.co",
    "a@ b.co",
    "a\n@\nb.co",
    " @b.co",
    "a@b.co@c.org",
    "a@b.com1@c.org",
    "x.y+z-w_q@sub.example.CO.UK.",
    "123-456-7890@example.com",
    "Call 312-555-0144.ana@example.org",
    "312-555-0144x@example.org",
    "(312) 555-0144 ana@example.org",
    "Name: ana@example.org\nNext",
    "ACCOUNT # 4111 1111 1111 1111",
    "4111-1111-1111-1111 @ 10:00",
    "123-45-6789@x.io",
    "Ana @ example.org",
    "Ana @example.org",
    "é@example.org ſ@example.org K@example.org",
    "Patient: Bo Tester\r\nAddress: 1 Main St\r\nana@example.org\r\n",
    "Invoice 42 @ 10:00 / user@localhost",
    "OCR_7X.-".repeat(500) + "@\n" + "Call +1 312-555-0144",
  ])
    sameMasks(text);
});

test("masks match the previous patterns on seeded random text", () => {
  const rnd = random(20261214);
  const pieces = ["a", "Z", "0", "7", "@", " @ ", " ", "  ", "\n", "\r\n", "\t", ".", "-", "+", "_", "(", ")", ":", "#",
    "com", ".org", ".co.uk", "Name", "name:", "Address #", "patient", "CUSTOMER:", "account", "312-555-0144",
    "+1 (312) 555 0144", "4111 1111 1111 1111", "123-45-6789", "ana.lima", "ana@example.org", " ", "é"];
  const chars = ["a", "1", "@", " ", "\n", ".", "-", "+", "_", ":", "#", "c", "o", "m"];
  for (let n = 0; n < 6000; n++) {
    let text = "";
    if (n % 2) for (let i = rnd() * 30; i > 0; i--) text += pieces[Math.floor(rnd() * pieces.length)];
    else for (let i = rnd() * 24; i > 0; i--) text += chars[Math.floor(rnd() * chars.length)];
    sameMasks(text);
  }
});

test("a long OCR token next to an email is masked in linear time", (t) => {
  const page = "Item 7   Paper clips   $2.50\nContact ana@example.org\nCall 312-555-0144\n".repeat(40);
  sameMasks(page);
  const token = "OCR_7X.-".repeat(1024) + " ana@example.org\n" + page;
  sameMasks(token);
  bench(t, "mask, page with emails", () => mask(page), () => refMask(page));
  bench(t, "mask, 8 KB token and an email", () => mask(token), () => refMask(token));
  const lines = page.split("\n").map((text) => ({ text }));
  bench(t, "maskedLines, page with emails", () => maskedLines(lines), () => refMaskedLines(lines));
  // The previous pattern takes seconds here, so only the new path runs.
  const huge = "OCR_7X.-".repeat(65536) + " ana@example.org";
  const start = performance.now();
  // The token ends in a hyphen, so it joins the address as an OCR split would.
  assert.equal(mask(huge), "[redacted]");
  assert.equal(mask(huge.replace(" ana", "Q ana")), "OCR_7X.-".repeat(65536) + "Q [redacted]");
  t.diagnostic(`mask, 512 KB token and an email: new ${(performance.now() - start).toFixed(1)} ms`);
});

test("note groups and review rankings match the previous arithmetic", (t) => {
  const rnd = random(7);
  for (let n = 0; n < 400; n++) {
    const count = Math.floor(rnd() * 20), dim = 1 + Math.floor(rnd() * 5), coarse = rnd() < 0.5;
    const vectors = Array.from({ length: count }, () => {
      const v = Array.from({ length: dim }, () => (coarse ? Math.floor(rnd() * 3) / 2 : rnd() * 2 - 1));
      return rnd() < 0.5 ? Float32Array.from(v) : v;
    });
    for (const target of [0, 1, 2, 5, 30]) assert.deepEqual(groupNotes(vectors, target), refGroupNotes(vectors, target));
    const values = ["Included:", "Excluded:", "Item A", "Item B", "# Notes", "Price $900"];
    const doc = () => Array.from({ length: 1 + Math.floor(rnd() * 8) }, () => values[Math.floor(rnd() * values.length)]).join("\n");
    const a = passages(doc()), b = passages(doc());
    const rowVectors = Array.from({ length: a.length + b.length + 1 }, () =>
      Array.from({ length: dim }, () => (coarse ? Math.floor(rnd() * 3) / 2 : rnd())));
    assert.deepEqual(compareRows(a, b, rowVectors), refCompareRows(a, b, rowVectors));
    const limit = Math.floor(rnd() * 60);
    assert.deepEqual([...rankedLines(a, rowVectors, limit)], [...refRankedLines(a, rowVectors, limit)]);
  }
  const embed = (k) => {
    const v = Array.from({ length: 384 }, (_, i) => Math.sin(k * 13.1 + i * ((k % 7) + 1)));
    const norm = Math.hypot(...v);
    return Float32Array.from(v, (x) => x / norm);
  };
  const vectors = Array.from({ length: 120 }, (_, i) => embed(i % 15));
  assert.deepEqual(groupNotes(vectors), refGroupNotes(vectors));
  bench(t, "groupNotes, 120 notes x 384 dims", () => groupNotes(vectors), () => refGroupNotes(vectors));
  const rows = passages(Array.from({ length: 300 }, (_, i) => "Line item " + i).join("\n"));
  const query = Array.from({ length: 301 }, (_, i) => embed(i % 30));
  bench(t, "rankedLines, 300 rows", () => rankedLines(rows, query, 2000), () => refRankedLines(rows, query, 2000));
  const edited = passages(Array.from({ length: 300 }, (_, i) => "Line item " + (i % 7 ? i : i + 1000)).join("\n"));
  const pairs = Array.from({ length: 600 }, (_, i) => embed(i % 40));
  assert.deepEqual(compareRows(rows, edited, pairs), refCompareRows(rows, edited, pairs));
  bench(t, "compareRows, 300 x 300 rows", () => compareRows(rows, edited, pairs), () => refCompareRows(rows, edited, pairs));
});

// A small DOM, enough for the spreadsheet view.
class Node {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.attributes = {};
    this.style = {};
    this.dataset = {};
    this.textContent = "";
  }
  get lastChild() { return this.children.at(-1) ?? null; }
  get rows() { return this.children.flatMap((c) => (c.tagName === "TBODY" ? c.children : [])); }
  get cells() { return this.children; }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  removeAttribute(k) { delete this.attributes[k]; }
  getAttribute(k) { return this.attributes[k]; }
  addEventListener() {}
  focus() { globalThis.document.activeElement = this; }
  append(...nodes) { for (const n of nodes) this.children.push(typeof n === "string" ? Object.assign(new Node("#text"), { textContent: n }) : n); }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  insertRow() {
    if (!this.children.length) this.append(new Node("tbody"));
    const tr = new Node("tr");
    this.children.at(-1).append(tr);
    return tr;
  }
  insertCell() { const td = new Node("td"); this.append(td); return td; }
}
const tree = (n) => [n.tagName, n.className, n.textContent, n.value, n.title, n.hidden, n.disabled, n.style.cssText,
  JSON.stringify(n.attributes), n.children.map(tree)];
function setDocument(t) {
  const previous = globalThis.document;
  globalThis.document = { activeElement: null, createElement: (tag) => new Node(tag) };
  t.after(() => { globalThis.document = previous; });
}
async function sheet(text) {
  const shown = [];
  await documentTool({
    tool: { id: "spreadsheet" }, mode: "table", signal: new AbortController().signal, status() {},
    isStandalone: () => true, show: (...nodes) => shown.push(...nodes),
  }, [new File([text], "table.txt", { type: "text/plain" })]);
  const at = shown.findIndex(node => node.className === "gridwrap");
  const table = shown[at].children[0], bar = shown[at + 1];
  const click = (label) => bar.children.find((b) => b.textContent === label).onclick();
  return { table, click, focused: () => globalThis.document.activeElement };
}

test("adding spreadsheet rows and columns matches a full rebuild", async (t) => {
  setDocument(t);
  for (const text of ["Ana", "Ana, 1\nBo, 2", "a, b, c\nd, e, f\ng, h, i"]) {
    const { table, click, focused } = await sheet(text);
    click("+ Row");
    assert.equal(focused(), table.rows.at(-1).cells[1].lastChild);
    click("+ Column");
    click("+ Column");
    assert.equal(focused(), table.rows[0].cells.at(-1).lastChild);
    const field = table.rows.at(-1).cells[2].lastChild;
    field.value = "edited";
    field.oninput();
    click("+ Row");
    const incremental = tree(table);
    // Deleting the last row and undoing it rebuilds every row from scratch.
    table.rows.at(-1).cells[0].children[0].onclick();
    click("Undo delete");
    assert.deepEqual(tree(table), incremental);
    // Remove buttons on an appended column and row still act on their own cells.
    table.rows[0].cells.at(-1).children[0].onclick();
    click("Undo delete");
    assert.deepEqual(tree(table), incremental);
    const rows = table.rows.length;
    table.rows.at(-2).cells[0].children[0].onclick();
    assert.equal(table.rows.length, rows - 1);
    assert.ok(table.rows.every((tr) => tr.cells.every((td) => td.lastChild?.value !== "edited")));
    click("Undo delete");
    assert.deepEqual(tree(table), incremental);
  }
});
