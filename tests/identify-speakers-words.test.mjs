import assert from "node:assert/strict";
import test from "node:test";
import { phrases } from "../src/tools/formats.js";
import { formatSpeakers } from "../src/tools/identify-speakers/export.js";
import { applySpeakerEdits, attachTranscript, parseTranscript } from "../src/tools/identify-speakers/format.js";

const words = [
  { start: 0.1, end: 0.55, text: "Set" },
  { start: 0.6, end: 0.85, text: "wait" },
  { start: 0.9, end: 1.4, text: "go." },
];
const turns = words.map(({ start, end }, i) => {
  const speaker = i === 1 ? "B" : "A";
  return { start, end, speaker, speakerId: speaker };
});

test("a ToolDrawer phrase spanning three turns preserves the interjection in every speaker export", () => {
  const segments = phrases(words);
  assert.deepEqual(segments, [{ start: 0.1, end: 1.4, text: "Set wait go." }]);
  const json = JSON.stringify({ version: 1, language: "en", durationSec: 1.5, text: "Set wait go.", segments, words });
  const aligned = attachTranscript({ durationSec: 1.5, turns }, parseTranscript(json, "clip.json"));
  const saved = JSON.parse(formatSpeakers(aligned, "json"));
  assert.equal(saved.speakerCount, 2);
  assert.deepEqual(saved.turns.map(({ start, end, speaker, text }) => [start, end, speaker, text]), [
    [0.1, 0.55, "A", "Set"],
    [0.6, 0.85, "B", "wait"],
    [0.9, 1.4, "A", "go."],
  ]);
  assert.match(formatSpeakers(aligned, "srt"), /A: Set\n\n2\n00:00:00,600 --> 00:00:00,850\nB: wait\n\n3\n.*\nA: go\./);
  assert.match(formatSpeakers(aligned, "vtt"), /<v A>Set\n\n2\n00:00:00\.600 --> 00:00:00\.850\n<v B>wait\n\n3\n.*\n<v A>go\./);
  assert.match(formatSpeakers(aligned, "txt"), /A: Set\n.*B: wait\n.*A: go\./);
});

test("empty or partial phrases cannot hide words, including repeated words", () => {
  for (const segments of [[], [words[0]], [words[1]], [words[0], words[2]]]) {
    assert.deepEqual(parseTranscript({ segments, words }), words);
  }
  const loose = [{ start: 0.1, end: 1.4, text: "Set wait go ." }];
  assert.deepEqual(parseTranscript({ segments: loose, words: words.slice().reverse() }), words);
  const repeated = [words[0], { ...words[1], text: "Set" }, words[2]];
  assert.deepEqual(parseTranscript({ words: repeated, segments: [words[0], words[2]] }), repeated);
});

test("inconsistent text or incomplete word timing fails explicitly instead of discarding dialogue", () => {
  const segments = phrases(words);
  for (const input of [
    { segments, words: words.slice(0, 2) },
    { segments: [], text: "Set wait go.", words: words.slice(0, 2) },
    { words, segments: [{ ...segments[0], text: "Set stop go." }] },
    { words, segments, text: "Set wait now go." },
    { words: words.map((word, i) => ({ ...word, text: words[2 - i].text })), segments },
    { words: [words[0], { text: "wait" }, words[2]], segments },
  ]) {
    assert.throws(() => parseTranscript(JSON.stringify(input)), /timed words/i);
  }
});

test("words with tied starts keep their times and order across a speaker change", () => {
  const turns = [
    { start: 0, end: 1.2, speakerId: "a", speaker: "A" },
    { start: 1.2, end: 3, speakerId: "b", speaker: "B" },
  ];
  const words = [{ start: 1, end: 2, text: "Keep" }, { start: 1, end: 1.1, text: "going" }];
  const result = attachTranscript({ durationSec: 3, turns }, parseTranscript({ text: "Keep going", words }));
  assert.deepEqual(result.turns.map(t => [t.start, t.end, t.speakerId, t.text]),
    [[1, 2, "b", "Keep"], [1, 1.1, "a", "going"]]);
  for (const format of ["json", "txt", "srt", "vtt"])
    assert.match(formatSpeakers(result, format), /Keep[\s\S]*going/);
});

test("a single word crossing two speaker changes belongs to the largest overlap", () => {
  const turns = [
    { start: 0, end: 1.2, speakerId: "a", speaker: "A" },
    { start: 1.2, end: 1.9, speakerId: "b", speaker: "B" },
    { start: 1.9, end: 3, speakerId: "c", speaker: "C" },
  ];
  const result = attachTranscript({ durationSec: 3, turns }, [{ start: 1, end: 2, text: "Good" }]);
  assert.deepEqual(result.turns.map(t => [t.start, t.end, t.speakerId, t.text]), [[1, 2, "b", "Good"]]);
});

test("single-source transcripts retain phrase and word formats", () => {
  const segments = phrases(words);
  assert.deepEqual(parseTranscript({ segments }), segments);
  assert.deepEqual(parseTranscript({ segments, words: [] }), segments);
  assert.deepEqual(parseTranscript({ words: words.map(({ start, end, text }) => ({ start, end, word: text })) }), words);
  assert.deepEqual(parseTranscript({ chunks: [{ timestamp: [0.1, 1.4], text: "Set wait go." }] }), segments);
});

test("merging or reassigning overlapping turns counts shared seconds once and keeps both rows", () => {
  const base = {
    durationSec: 10,
    speakers: ["A", "B", "C"].map(id => ({ id, label: id })),
    turns: [
      { id: "one", speakerId: "A", start: 0, end: 5, text: "First" },
      { id: "two", speakerId: "B", start: 3, end: 7, text: "Second" },
      { id: "three", speakerId: "C", start: 7, end: 10, text: "Third" },
    ],
  };
  assert.deepEqual(applySpeakerEdits(base).speakers.map(s => s.speakingSec), [5, 4, 3]);
  for (const edit of [{ merges: { B: "A" } }, { turnOverrides: { two: "A" } }]) {
    const result = applySpeakerEdits(base, { ...edit, renames: { A: " Lee  Ray " } });
    const saved = JSON.parse(formatSpeakers(result, "json"));
    assert.deepEqual(saved.speakers.map(s => [s.id, s.speakingSec, s.share, s.turnCount]), [
      ["A", 7, 0.7, 2], ["C", 3, 0.3, 1],
    ]);
    assert.equal(saved.speakers[0].label, "Lee Ray");
    assert.deepEqual(saved.turns.map(t => t.speaker), ["Lee Ray", "Lee Ray", "C"]);
    assert.deepEqual(saved.turns.map(t => t.overlap), [false, false, false]);
    for (const format of ["txt", "srt", "vtt"]) {
      assert.equal(formatSpeakers(result, format).match(/Lee Ray/g)?.length, 2);
    }
  }
});
