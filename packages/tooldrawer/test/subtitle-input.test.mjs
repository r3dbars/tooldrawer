import assert from "node:assert/strict";
import test from "node:test";
import { subtitleWords } from "../src/core/subtitle-input.mjs";
import { readWordTimes } from "../src/shared/caption-paint.js";
import { phrases, subtitles } from "../src/shared/formats.js";
import { timedSubtitleCues } from "../src/shared/subtitle-cues.js";
import { parseTranscript } from "../src/shared/identify-speakers/format.js";
import { formatSpeakersVtt, formatSpeakersSrt } from "../src/shared/identify-speakers/export.js";

test("overlapping speech words round trip at the next cue's start without filling pauses", () => {
  const words = readWordTimes([
    { text: "Ready?", start: 0.25, end: 1.04 },
    { text: "Set.", start: 1, end: 1.52 },
    { text: "Go!", start: 1.5, end: 2 },
    { text: "Again?", start: 3, end: 3.5 },
  ], 4).map(Object.freeze);
  const expected = [{ ...words[0], end: 1 }, { ...words[1], end: 1.5 }, words[2], words[3]];
  for (const group of [phrases, timedSubtitleCues]) {
    for (const vtt of [false, true]) {
      const file = subtitles(group(words), vtt);
      assert.deepEqual(subtitleWords(file), expected);
      assert.deepEqual(parseTranscript(file), expected);
    }
  }
});

test("overlapping words share a cue if either side would round to zero duration", () => {
  for (const [text, firstEnd, start, end, expectedEnd] of [
    ["Wait.", 1.5, 0.5004, 1.25, 1.5],
    ["Wait.", 1.5, 1.4998, 1.4999, 1.5],
    ["Wait.", 0.5003, 0.5002, 0.5004, 0.501],
    ["Wait", 0.5003, 0.5002, 0.5004, 0.501],
  ]) {
    const words = readWordTimes([{ text, start: 0.5, end: firstEnd }, { text: "Now!", start, end }], 2);
    for (const group of [phrases, timedSubtitleCues]) {
      for (const vtt of [false, true]) {
        const file = subtitles(group(words), vtt);
        assert.deepEqual(subtitleWords(file).map(w => w.text), [text, "Now!"]);
        assert.deepEqual(parseTranscript(file), [{ text: text + " Now!", start: 0.5, end: expectedEnd }]);
      }
    }
  }
});

test("an earlier word ending late cannot hide the pause after the last word of a phrase", () => {
  const words = readWordTimes([
    { text: "Take", start: 0.1, end: 0.8 },
    { text: "a", start: 0.68, end: 0.78 },
    { text: "breath.", start: 1.44, end: 1.9 },
  ], 2);
  for (const group of [phrases, timedSubtitleCues]) {
    assert.deepEqual(group(words), [{ text: "Take a", start: 0.1, end: 0.78 }, words[2]]);
  }
});

test("caption and speaker readers preserve Unicode and decode WebVTT escapes once, after tags", () => {
  const text = "Café & tea < 5 > 1. <i> &lt; 海";
  const cue = { text, start: 0.5, end: 1.75 };
  const spoken = formatSpeakersVtt({ turns: [{ ...cue, speaker: "Host" }] });
  for (const source of [spoken, subtitles([cue], true)]) {
    assert.match(source, /Café &amp; tea &lt; 5 &gt; 1\. &lt;i&gt; &amp;lt; 海/);
    assert.equal(subtitleWords(source).map(w => w.text).join(" "), text);
    assert.deepEqual(parseTranscript(source), [cue]);
  }
  const srt = "1\n00:00:00,500 --> 00:00:01,750\nA &amp; B";
  for (const source of [srt, srt.replace(/^1/, "WEBVTT")]) {
    assert.equal(subtitleWords(source)[1].text, "&amp;");
    assert.equal(parseTranscript(source)[0].text, "A &amp; B");
  }
});

test("wrapping speaker subtitles never cuts an emoji into replacement characters", () => {
  const text = "a".repeat(41) + "🟢x";
  for (const write of [formatSpeakersSrt, formatSpeakersVtt]) {
    const bytes = Buffer.from(write({ turns: [{ text, start: 1, end: 2, speaker: "Host" }] }));
    assert.ok(bytes.toString().replaceAll("\n", "").includes(text));
  }
});

test("transcript bytes need clean UTF-8 or marked UTF-16, with either byte order", () => {
  const srt = "1\r\n00:00:01,000 --> 00:00:02,000\r\nCafé 🟢";
  const le = Buffer.from("\uFEFF" + srt, "utf16le");
  for (const bytes of [Buffer.from(srt), Buffer.from("\uFEFF" + srt), le, Buffer.from(le).swap16()]) {
    assert.deepEqual(parseTranscript(bytes, "line.srt"), [{ start: 1, end: 2, text: "Café 🟢" }]);
  }
  for (const bytes of [le.subarray(0, -1), le.subarray(2), Buffer.from(srt, "latin1"), Buffer.from(srt + "\0")]) {
    assert.throws(() => parseTranscript(bytes, "line.srt"), /UTF-8/);
  }
});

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

test("a WebVTT keyword can name a timed SRT cue without exposing WebVTT comments", () => {
  const first = "1\n00:00:00,000 --> 00:00:01,000\nOne.";
  const second = "00:00:01,000 --> 00:00:02,000\nTwo.";
  const expected = [{ start: 0, end: 1, text: "One." }, { start: 1, end: 2, text: "Two." }];
  for (const id of ["NOTE", "NOTE text", "STYLE", "REGION", "WEBVTT"]) {
    const srt = [first, id + "\n" + second].join("\n\n");
    assert.deepEqual(subtitleWords(srt), expected, id);
    assert.deepEqual(parseTranscript(srt), expected, id);
  }
  const vtt = "WEBVTT\n\n00:00.000 --> 00:01.000\nOne.\n\nNOTE example\n" + second;
  assert.deepEqual(subtitleWords(vtt), expected.slice(0, 1));
  assert.deepEqual(parseTranscript(vtt), expected.slice(0, 1));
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

test("BOM, CRLF, missing trailing newline, and comma or dot milliseconds still parse", () => {
  const expected = [{ text: "Hello", start: 1, end: 1.5 }, { text: "there.", start: 1.5, end: 2 }];
  const bom = "\uFEFF1\r\n00:00:01,000 --> 00:00:02,000\r\nHello there.";
  assert.deepEqual(subtitleWords(bom), expected);
  assert.deepEqual(subtitleWords("WEBVTT\n\n00:01.000 --> 00:02.000\nHello there."), expected);
  assert.deepEqual(subtitleWords("1\n00:00:01.000 --> 00:00:02.000\nHello there."), expected);
  assert.deepEqual(subtitleWords("WEBVTT\n\n00:01,000 --> 00:02,000\nHello there."), expected);
  const short = subtitleWords("1\n00:00:01,5 --> 00:00:02,25\nHi");
  assert.equal(short[0].start, 1.5);
  assert.equal(short[0].end, 2.25);
  const blank = "1\n00:00:00,000 --> 00:00:01,000\nOne.\n\n2\n00:00:01,000 --> 00:00:02,000\n\n\n3\n00:00:02,000 --> 00:00:03,000\nThree.";
  assert.deepEqual(subtitleWords(blank).map(word => word.text), ["One.", "Three."]);
});

test("a one-tick caption can be exported and reopened on a seven-sample clip", async () => {
  const { roundedSubtitleCues, SAMPLE_RATE } = await import("../src/core/subtitle-clock.mjs");
  for (const separator of [",", "."]) {
    const file = "1\n00:00:00,000 --> 00:00:00,001\nGo! Stop.\n".replaceAll(",", separator);
    const words = readWordTimes(subtitleWords(file), 7 / SAMPLE_RATE, true);
    const exported = subtitles(roundedSubtitleCues(phrases(words), 7));
    assert.deepEqual(readWordTimes(subtitleWords(exported), 7 / SAMPLE_RATE, true), words);
    assert.throws(() => readWordTimes(subtitleWords(file), 7 / SAMPLE_RATE));
  }
});

test("re-exported caption words fit the fractional final sample", async () => {
  const { captionCues, roundedSubtitleCues } = await import("../src/core/subtitle-clock.mjs");
  const length = 1.00066;
  const words = readWordTimes([{ text: "a", start: 1, end: 1.0002 },
    { text: "b", start: 1.0002, end: 1.0004 }, { text: "c", start: 1.0004, end: length }], length);
  for (const vtt of [false, true]) {
    const saved = subtitles(captionCues(words), vtt);
    assert.deepEqual(readWordTimes(subtitleWords(saved), length, true).map(w => w.text), ["a", "b", "c"]);
    const collapsed = roundedSubtitleCues([{ text: "Go.", start: 1, end: 1 }], 16000);
    assert.equal(readWordTimes(subtitleWords(subtitles(collapsed, vtt)), 1, true)[0].text, "Go.");
  }
});

test("subtitle clocks reject overflowing hours and preserve long valid cues", () => {
  for (const vtt of [false, true]) {
    const cue = { start: 3600000, end: 3600000.001, text: "Ready" };
    const file = subtitles([cue], vtt);
    assert.deepEqual(subtitleWords(file), [cue]);
    assert.throws(() => subtitleWords(file.replace("--> 1000:", "--> " + "9".repeat(306) + ":")), /Invalid subtitle time/);
    assert.throws(() => subtitles([{ ...cue, end: Number.MAX_VALUE }], vtt), /Invalid subtitle time/);
  }
});
