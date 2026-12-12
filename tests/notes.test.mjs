import test from "node:test";
import assert from "node:assert/strict";
import { groupNotes, groupedText, noteLines } from "../src/tools/notes.js";

test("one note per nonempty line, including repeats and markup", () => {
  assert.deepEqual(noteLines("  One \r\n\nOne\r# Three\n"), ["One", "One", "# Three"]);
  for (const s of ["One", "\n", "one\n".repeat(121), "a".repeat(1001) + "\nb", "x\n".repeat(16000)])
    assert.throws(() => noteLines(s));
});

test("semantic groups preserve source order, duplicates and singletons", () => {
  const vectors = [[1,0,0], [0,1,0], [0.99,0.1,0], [0,0,1], [0,1,0]];
  const groups = groupNotes(vectors);
  assert.deepEqual(groups, [[0,2], [1,4], [3]]);
  assert.deepEqual(groupNotes(vectors, 1), [[0,1,2,3,4]]);
  assert.deepEqual(groupNotes(vectors, 5), [[0],[1],[2],[3],[4]]);
  const notes = ["The flight", "Pay bill", "Buy tickets", "🐝", "Pay bill"];
  const output = groupedText(notes, groups);
  assert.deepEqual(output.split("\n").filter(s => s && !s.startsWith("# ")),
    ["The flight", "Buy tickets", "Pay bill", "Pay bill", "🐝"]);
  assert.match(output, /# Group 3\n🐝/);
});

test("weak similarities do not chain two topics through one ambiguous note", () => {
  assert.deepEqual(groupNotes([[1,0], [.8,.6], [0,1]]), [[0,1], [2]]);
});
