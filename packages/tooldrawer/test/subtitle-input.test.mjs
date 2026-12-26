import assert from "node:assert/strict";
import test from "node:test";
import { subtitleWords } from "../src/core/subtitle-input.mjs";
import { parseTranscript } from "../src/shared/identify-speakers/format.js";

test("subtitle readers distinguish named cues from WebVTT metadata and comments", () => {
  const source = [
    "WEBVTT Example",
    "STYLE\n::cue { color: lime; }",
    "REGION\nid:example",
    "NOTE\nIgnore this line.",
    "NOTE\tcomment\nAnd this one.",
    "NOTE-1\n00:01.000 --> 00:02.000 align:start\n<v Speaker 1><c.green>Ready?</c></v>",
    "STYLE.2\n00:02.000 --> 00:03.000\n<00:02.100><i>Set.</i>",
    "REGION-3\n00:03.000 --> 00:04.000\n<lang fr>Allez！</lang>",
  ].join("\n\n");
  const expected = [
    { start: 1, end: 2, text: "Ready?" },
    { start: 2, end: 3, text: "Set." },
    { start: 3, end: 4, text: "Allez！" },
  ];
  assert.deepEqual(subtitleWords(source), expected);
  assert.deepEqual(parseTranscript(source), expected);
});

test("subtitle readers keep literal comparisons alongside formatting and line breaks", () => {
  const source = "1\n00:00:00,000 --> 00:00:03,000\n<b>Keep</b> x < 5 and\ny > <font color='red'>2.</font>";
  const text = "Keep x < 5 and y > 2.";
  assert.equal(subtitleWords(source).map(word => word.text).join(" "), text);
  assert.deepEqual(parseTranscript(source), [{ start: 0, end: 3, text }]);
});

test("whitespace-only lines separate cues without changing either reader's overlap policy", () => {
  const source = "1\r\n00:00:00,000 --> 00:00:01,000\r\nOne.\r\n \t\r\n2\r\n00:00:01,000 --> 00:00:02,000\r\nTwo.";
  const expected = [{ start: 0, end: 1, text: "One." }, { start: 1, end: 2, text: "Two." }];
  assert.deepEqual(subtitleWords(source), expected);
  assert.deepEqual(parseTranscript(source), expected);
  const overlap = source.replace("00:00:01,000 -->", "00:00:00,750 -->");
  assert.throws(() => subtitleWords(overlap), /non-overlapping/);
  assert.deepEqual(parseTranscript(overlap), [expected[0], { ...expected[1], start: 0.75 }]);
});
