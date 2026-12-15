// Equivalence checks for the faster document tools. Each "reference" below is
// the previous implementation, kept here so the new code is compared against it
// on seeded random input. Timings are reported, never asserted.
import test from "node:test";
import assert from "node:assert/strict";
import { groupNotes } from "../src/tools/notes.js";
import { compareRows, passages, rankedLines } from "../src/tools/review.js";
import { documentTool } from "../src/tools/documents.js";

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
  const table = shown[2].children[0], bar = shown[3];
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
