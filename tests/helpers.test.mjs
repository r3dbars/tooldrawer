import test from "node:test";
import assert from "node:assert/strict";
import { formatDump, lineDiff, parseDump, read, readJson } from "./helpers.mjs";

test("read and readJson resolve paths from the repository root", () => {
  assert.equal(readJson("package.json").name, "tooldrawer");
  assert.match(read("AGENTS.md"), /^# ToolDrawer/);
});

test("lineDiff marks kept, removed and added lines", () => {
  assert.equal(lineDiff("200 5\nsame\nold\ntail", "200 6\nsame\nnew\nextra\ntail"),
    ["- 200 5", "+ 200 6", "  same", "- old", "+ new", "+ extra", "  tail"].join("\n"));
  assert.equal(lineDiff("a\nb", "a\nb"), "  a\n  b");
  assert.equal(lineDiff("", "x"), "- \n+ x");
});

test("lineDiff cuts long changed lines to a window around the first difference", () => {
  const before = '{"text":"' + "a".repeat(500) + "b" + "c".repeat(500) + '"}';
  const after = before.replace("b", "B");
  const [minus, plus] = lineDiff(before, after).split("\n");
  assert.ok(minus.length < 200 && plus.length < 200);
  assert.match(minus, /^- …a+bc+…$/);
  assert.match(plus, /^\+ …a+Bc+…$/);
});

test("parseDump reads back what formatDump writes, including multi-line records", () => {
  const entries = { "off /mcp ping": "200 36\ncontent-type: application/json\n{}", "id \"\"": "", "batch": "a\n\nb" };
  assert.deepEqual(parseDump(formatDump(entries)), entries);
});
