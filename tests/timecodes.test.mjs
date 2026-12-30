import test from "node:test";
import assert from "node:assert/strict";
import { subtitles, timestamp } from "../src/tools/formats.js";
import { formatSpeakersSrt, formatSpeakersVtt, formatSrtTime, formatVttTime } from "../src/tools/identify-speakers/export.js";
import { parseTranscript } from "../src/tools/identify-speakers/format.js";

test("timestamps round half milliseconds up without promoting the preceding number", () => {
  assert.equal(timestamp(0.5004999999999998), "00:00:00.500");
  assert.equal(timestamp(0.5005), "00:00:00.501");
  assert.equal(timestamp(0.058499999999999996), "00:00:00.058");
  assert.equal(timestamp(0.0585), "00:00:00.059");
});

test("timestamps roll over at the half-millisecond rounding threshold", () => {
  assert.equal(timestamp(59.9994), "00:00:59.999");
  assert.equal(timestamp(59.9995), "00:01:00.000");
  assert.equal(timestamp(3599.9994999999994), "00:59:59.999");
  assert.equal(timestamp(3599.9995), "01:00:00.000");
  assert.equal(timestamp(7199.9994, ","), "01:59:59,999");
  assert.equal(timestamp(7199.9995, ","), "02:00:00,000");
});

test("SRT and WebVTT round trips preserve rounded times and zero-duration cues", () => {
  const rows = [
    { start: 0, end: 0, text: "Opening" },
    { start: 0.5005, end: 1.0005, text: "First stop" },
    { start: 3599.9995, end: 3601, text: "Last stop" },
  ];
  for (const vtt of [false, true]) {
    const file = subtitles(rows, vtt);
    const parsed = parseTranscript(file);
    assert.deepEqual(parsed, [
      { start: 0, end: 0, text: "Opening" },
      { start: 0.501, end: 1.001, text: "First stop" },
      { start: 3600, end: 3601, text: "Last stop" },
    ]);
    assert.equal(subtitles(parsed, vtt), file);
  }
});

test("speaker transcripts keep valid cues when another clock overflows milliseconds", () => {
  const next = { start: 3600000, end: 3600001, text: "Next." };
  for (const vtt of [false, true]) {
    const first = { start: 0, end: 1, text: "First." };
    for (const digits of [302, 306, 310]) {
      const oversized = rows => subtitles(rows, vtt).replace("00:00:01", "9".repeat(digits) + ":00:01");
      assert.throws(() => parseTranscript(oversized([first])), /Could not read timed cues/);
      assert.deepEqual(parseTranscript(oversized([first, next])), [next]);
    }
  }
  for (const cue of [{ ...next, end: 1e308 }, { ...next, start: 1e308, end: 1e308 }]) {
    assert.throws(() => parseTranscript([cue]), RangeError);
    assert.throws(() => parseTranscript(JSON.stringify({ segments: [cue] })), RangeError);
  }
});

test("SRT and WebVTT skip blank cues and number the remaining cues consecutively", () => {
  const rows = [
    { start: 59.75, end: 60.005, text: " Minute " },
    { start: 61, end: 62, text: " \t " },
    { start: 3599.875, end: 3600.01, text: "Hour" },
  ];
  assert.equal(
    subtitles(rows),
    "1\n00:00:59,750 --> 00:01:00,005\nMinute\n\n2\n00:59:59,875 --> 01:00:00,010\nHour\n",
  );
  assert.equal(
    subtitles(rows, true),
    "WEBVTT\n\n1\n00:00:59.750 --> 00:01:00.005\nMinute\n\n2\n00:59:59.875 --> 01:00:00.010\nHour\n",
  );
});

test("speaker subtitles round raw turns and prepared cues at the same half millisecond", () => {
  assert.equal(formatSrtTime(4096.0025), "01:08:16,003");
  assert.equal(formatVttTime(0.058499999999999996), "00:00:00.058");
  for (const [start, end, range] of [
    [0.058499999999999996, 0.5005, "00:00:00.058 --> 00:00:00.501"],
    [4096.0025, 4097, "01:08:16.003 --> 01:08:17.000"],
  ]) {
    const cue = { start, end, text: "海" };
    for (const turn of [cue, { cues: [cue] }]) {
      const result = { turns: [{ speaker: "Host", ...turn }] };
      assert.equal(formatSpeakersSrt(result), `1\n${range.replaceAll(".", ",")}\nHost: 海\n`);
      assert.equal(formatSpeakersVtt(result), `WEBVTT\n\n1\n${range}\n<v Host>海\n`);
    }
  }
});
