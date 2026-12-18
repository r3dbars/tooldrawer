import test from "node:test";
import assert from "node:assert/strict";
import { subtitles, timestamp } from "../src/tools/formats.js";

test("timestamps roll over at the half-millisecond rounding threshold", () => {
  assert.equal(timestamp(59.9994), "00:00:59.999");
  assert.equal(timestamp(59.9995), "00:01:00.000");
  assert.equal(timestamp(7199.9994, ","), "01:59:59,999");
  assert.equal(timestamp(7199.9995, ","), "02:00:00,000");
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
