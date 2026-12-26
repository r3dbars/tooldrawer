import assert from "node:assert/strict";
import test from "node:test";
import { formatChapters as website } from "../src/tools/find-moments/core.js";
import { formatChapters as cli } from "../packages/tooldrawer/src/shared/find-moments/core.js";

for (const [surface, formatChapters] of Object.entries({ website, cli })) {
  test(`${surface} chapters combine padded starts without changing ranked hits`, () => {
    const moments = [
      { rank: 1, start: 12.5, end: 16.5, peakSec: 14.5, query: "red shoes" },
      { rank: 2, start: 0, end: 3.5, peakSec: 1.5, query: "red shoes" },
      { rank: 3, start: 0, end: 2.5, peakSec: 0.5, query: "blue coat" },
      { rank: 4, start: 0, end: 3.5, peakSec: 1.5, query: "red shoes" },
    ];
    const original = structuredClone(moments);
    assert.equal(formatChapters(moments), "0:00 red shoes / blue coat\n0:12 red shoes");
    assert.deepEqual(moments, original);
  });

  test(`${surface} chapters use displayed seconds across the hour boundary`, () => {
    const moments = [
      { start: 3600.9, reason: "Scene shift" },
      { start: 3599.99, reason: "High energy" },
      { start: 3600.1, label: " New\r\n  scene ", query: "ignored" },
      { start: 3600.4, query: "New scene" },
      { start: 3601, label: " \n ", query: "Wide\nshot", reason: "Strong match" },
    ];
    assert.equal(formatChapters(moments), "59:59 High energy\n1:00:00 New scene / Scene shift\n1:00:01 Wide shot");
  });

  test(`${surface} chapters collapse identical hits only within the same second`, () => {
    const hit = { start: 47.25, reason: "Visual reveal" };
    assert.equal(formatChapters([hit, hit, { ...hit, start: 48 }]), "0:47 Visual reveal\n0:48 Visual reveal");
    assert.equal(formatChapters([]), "");
  });
}
