import assert from "node:assert/strict";
import test from "node:test";
import { attachTranscript, parseTranscript } from "../src/tools/identify-speakers/format.js";
import { formatSpeakersSrt, formatSpeakersVtt, wrapSubtitleLines } from "../src/tools/identify-speakers/export.js";

test("alignment and transcript import agree at half milliseconds", () => {
  const turn = { speakerId: "a", speaker: "星", start: 0, end: 6 };
  const segments = [{ start: 1.0004999999999997, end: 4.0005, text: "東京 & café" }];
  for (const input of [segments, parseTranscript({ segments })]) {
    const result = attachTranscript({ turns: [turn] }, input);
    assert.match(formatSpeakersSrt(result), /00:00:01,000 --> 00:00:04,001/);
    assert.match(formatSpeakersVtt(result), /00:00:01\.000 --> 00:00:04\.001/);
  }
});

test("long subtitle words wrap between graphemes", () => {
  const prefix = "界".repeat(41);
  for (const cluster of ["e\u0301", "👩‍💻", "कि"]) {
    assert.equal(wrapSubtitleLines(prefix + cluster), prefix + "\n" + cluster);
    assert.equal(wrapSubtitleLines(cluster, 1), cluster);
  }
});
