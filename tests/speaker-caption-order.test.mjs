import test from "node:test";
import assert from "node:assert/strict";
import { formatSpeakersSrt, formatSpeakersVtt } from "../src/tools/identify-speakers/export.js";

test("overlapping speakers keep split captions in chronological order", () => {
  const turns = [
    { speaker: "Lyra", cues: [
      { start: 1, end: 4, text: "Cobalt lanterns" },
      { start: 4, end: 6, text: "along the path" },
    ] },
    { speaker: "Vega", start: 2, end: 3, text: "Amber birds" },
  ];
  for (const format of [formatSpeakersSrt, formatSpeakersVtt]) {
    const text = format({ turns });
    assert.deepEqual([...text.matchAll(/^(\d\d:\d\d:\d\d)[.,]\d{3} -->/gm)].map(m => m[1]),
      ["00:00:01", "00:00:02", "00:00:04"]);
    assert.match(text, /Lyra.*Cobalt/);
    assert.match(text, /Vega.*Amber/);
  }
});
