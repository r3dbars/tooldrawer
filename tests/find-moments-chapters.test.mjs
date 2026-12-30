import assert from "node:assert/strict";
import test from "node:test";
import * as website from "../src/tools/find-moments/core.js";
import * as cli from "../packages/tooldrawer/src/shared/find-moments/core.js";

for (const [surface, { formatChapters, publicMoment, rankHighlightMoments, rankQueryMoments }] of Object.entries({ website, cli })) {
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
    assert.equal(formatChapters(moments), "59:59 Moment 2\n1:00:00 New scene / Moment 1\n1:00:01 Wide shot");
  });

  test(`${surface} chapters collapse identical hits only within the same second`, () => {
    const hit = { start: 47.25, query: "the reveal" };
    assert.equal(formatChapters([hit, hit, { ...hit, start: 48 }]), "0:47 the reveal\n0:48 the reveal");
    assert.equal(formatChapters([]), "");
  });

  test(`${surface} chapters give the time the thing appears, whatever the clip length`, () => {
    // A piano from 10 to 15 seconds in a 30 second video, one picture a second.
    const frames = Array.from({ length: 30 }, (_, i) => ({ t: i + 0.5, embedding: Float32Array.from(i >= 10 && i < 15 ? [1, 0] : [0, 1]) }));
    for (const padSec of [2, 5, 10]) {
      const options = { padSec, durationSec: 30, fps: 1 };
      const found = rankQueryMoments(frames, Float32Array.from([1, 0]), { ...options, query: "piano" });
      assert.equal(formatChapters(found), "0:10 piano");
      assert.equal(found[0].start, Math.max(0, 10.5 - padSec), "the clip keeps its extra seconds");
      const best = rankHighlightMoments(frames, options);
      const lines = formatChapters(best).split("\n");
      for (const m of best) assert.ok(lines.some(line => line.endsWith(` Moment ${m.rank}`)), lines.join(" | "));
      assert.deepEqual(Object.keys(publicMoment(found[0])), ["rank", "start", "end", "peakSec", "score", "confidence", "reason", "query"]);
    }
  });
}
