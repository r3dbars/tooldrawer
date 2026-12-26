import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { extract } from "./extract.mjs";

const word = (text, x0, y0, width = 12) => ({ text, bbox: { x0, y0, x1: x0 + width, y1: y0 + 8 } });
const invoice = {
  page: 2, x: [0, 120, 160, 240], y: [0, 20, 40, 60],
  words: [
    word("clips", 50, 23), word("001", 120, 21), word("Item", 0, 4),
    word("Net", 165, 2), word("Qty", 126, 3), word("Paper", 5, 22),
    word("-12.50", 175, 22), word('Tabs, "A"', 5, 43), word("0", 228, 43),
  ],
};
const boxed = data => extract(JSON.stringify(data), "json");

test("a shuffled page crop reconstructs cells, retains empty positions and points back to every word", () => {
  const { csv, review, counts } = boxed(invoice);
  assert.equal(csv, '\uFEFF"Item","Qty","Net"\r\n"Paper clips","001","-12.50"\r\n"Tabs, ""A""","","0"');
  assert.deepEqual(counts, { rows: 3, columns: 3, blanks: 1, protectedCells: 0 });
  assert.deepEqual(review.rows[1][0].words, [5, 0]);
  assert.deepEqual(review.rows[2][1].words, []);
  assert.deepEqual(review.rows.flatMap(row => row.flatMap(cell => cell.words)).sort(), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(review.page, 2);
  assert.deepEqual(review.x, invoice.x);
  assert.deepEqual(review.y, invoice.y);
});

test("reject ambiguous geometry, empty rows, missing boxes and invalid text", () => {
  for (const bad of [
    word("straddles", 115, 41), word("outside", 250, 41), word("line", 40, 52),
    word("duplicate", 5, 43), word("zero", 130, 42, 0), word("bad", 122, 38),
    word(" ", 124, 44), word("\ud800", 124, 44), { text: "missing" }, null,
  ]) assert.throws(() => boxed({ ...invoice, words: [...invoice.words, bad] }));
  for (const change of [{ x: [0, 2, 2] }, { page: 0 }, { y: [...invoice.y, 80] }, { words: [] }]) {
    assert.throws(() => boxed({ ...invoice, ...change }));
  }
});

test("guard formula prefixes in headings and values, preserving the exact review text", () => {
  for (const raw of ["=1+1", "+2", "-1+1", "@A", "  =1", "\u200b\u00a0+1", "\uFEFF-3", "\tvalue",
    "\ncell", "\rline", "\ufe0f=1", "＠x", "＝1", "＋1", "－1", "−1", "-12,00", "-3.00e1"]) {
    const data = structuredClone(invoice);
    data.words[2].text = data.words[6].text = raw;
    const { csv, review, counts } = boxed(data);
    assert.equal(counts.protectedCells, 2);
    assert.equal(review.rows[0][0].text, raw);
    assert.equal(review.rows[1][2].protected, true);
    assert.equal(csv.split('"[text] ' + raw + '"').length, 3);
  }
});

test("keep separators, quotes, international text, numeric signs and line endings inside quoted fields", () => {
  const data = structuredClone(invoice);
  data.words[7].text = '東京",=1;\r\nnotes';
  assert.ok(boxed(data).csv.endsWith('"東京"",=1;\r\nnotes","","0"'));
  const { csv, review } = extract('\ufeffSKU\tPrice\tNote\r\n01\t-2\t Café, "North" \r\n02\t0\t\r\n', "tsv");
  assert.equal(csv, '\ufeff"SKU","Price","Note"\r\n"01","-2"," Café, ""North"" "\r\n"02","0",""');
  assert.deepEqual(review.rows[2][2], { line: 3, field: 3, text: "", protected: false });
});

test("refuse unsupported, ragged, non-table, malformed or over-limit input", () => {
  for (const bad of ["", "a\tb", "a\nb", "a\tb\n1", "a\tb\n\t", "a\tb\nc\t\0", "a\tb\n".repeat(1001),
    "a\t".repeat(64) + "\n" + "b\t".repeat(64), "a".repeat(4194305)]) {
    assert.throws(() => extract(bad, "tsv"));
  }
  assert.throws(() => extract("bad", "json"), /Invalid table/);
  assert.throws(() => extract("a,b\n1,2", "csv"), /JSON or TSV/);
});

test("headless save, reopen and reverify reject changes to source, CSV or review and refuse overwrite", t => {
  const root = mkdtempSync(join(tmpdir(), "table-csv-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const input = join(root, "input.json"), out = join(root, "out");
  const run = mode => spawnSync(process.execPath, [fileURLToPath(new URL("./run.mjs", import.meta.url)), mode, input, out],
    { encoding: "utf8" });
  writeFileSync(input, JSON.stringify(invoice));
  const result = run("extract");
  assert.equal(result.status, 0, result.stderr);
  const receipt = JSON.parse(result.stdout);
  assert.equal(receipt.status, "verified");
  assert.doesNotMatch(result.stdout, /Paper|clips/);
  assert.equal(run("extract").status, 1);
  assert.equal(run("verify").status, 0);
  for (const file of [receipt.csv, receipt.review, input]) {
    const original = readFileSync(file, "utf8");
    writeFileSync(file, original.replace("Paper", "Other"));
    assert.equal(run("verify").status, 1);
    writeFileSync(file, original);
  }
  writeFileSync(input, JSON.stringify(invoice) + " ");
  assert.equal(run("verify").status, 1);
  for (const invalid of ["{private-fixture", Buffer.of(0xff)]) {
    writeFileSync(input, invalid);
    const error = run("extract");
    assert.equal(error.status, 1);
    assert.doesNotMatch(error.stderr, /private-fixture|input.json/);
  }
});
