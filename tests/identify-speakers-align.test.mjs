import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  assignedSpeakerLabel,
  coerceTimestamp,
  segmentTimes,
} from "../src/tools/identify-speakers/align.js";
import {
  CAPTION_MAX_CHARS,
  CAPTION_MAX_LINE,
  CAPTION_MAX_SEC,
  OVERLAP_MIN_SEC,
  alignTranscript,
  applySpeakerEdits,
  attachToCorrected,
  attachTranscript,
  formatSpeakersJson,
  formatSpeakersSrt,
  formatSpeakersTxt,
  formatSpeakersVtt,
  parseTranscript,
  splitTranscriptAtTurns,
  summarizeSpeakers,
  wrapSubtitleLines,
} from "../src/tools/identify-speakers/core.js";

test("identify-speakers align.js and format.js stay synced with CLI copies and have no default exports", async () => {
  const pairs = [
    ["../src/tools/identify-speakers/align.js", "../packages/tooldrawer/src/shared/identify-speakers/align.js"],
    ["../src/tools/identify-speakers/format.js", "../packages/tooldrawer/src/shared/identify-speakers/format.js"],
    ["../src/tools/identify-speakers/export.js", "../packages/tooldrawer/src/shared/identify-speakers/export.js"],
  ];
  for (const [webRel, pkgRel] of pairs) {
    const [webSrc, pkgSrc] = await Promise.all([
      readFile(new URL(webRel, import.meta.url), "utf8"),
      readFile(new URL(pkgRel, import.meta.url), "utf8"),
    ]);
    assert.equal(webSrc, pkgSrc, `${webRel} drifted from ${pkgRel}`);
    assert.doesNotMatch(webSrc, /\bexport\s+default\b/, `${webRel} must not have a default export`);
  }
});

test("alignTranscript preserves edge semantics across boundary ties, zero-length, inverted, non-finite, unsorted, and intervention cases", () => {
  // 1. Touching both sides & zero-length segments: earliest sorted turn wins dist === 0 tie.
  const boundaryTurns = [
    { speakerId: "speaker_1", speaker: "Speaker 1", start: 0, end: 5 },
    { speakerId: "speaker_2", speaker: "Speaker 2", start: 6, end: 10 },
  ];
  const boundaryAligned = alignTranscript(
    boundaryTurns,
    [
      { start: 5, end: 6, text: "touches both" },
      { start: 5.5, end: 5.5, text: "equidistant zero" },
      { start: 6, end: 6, text: "right zero boundary" },
    ],
    { maxMergeGapSec: -1 },
  );
  assert.deepEqual(
    boundaryAligned.map((t) => [t.speakerId, t.text]),
    [
      ["speaker_1", "touches both"],
      ["speaker_1", "equidistant zero"],
      ["speaker_2", "right zero boundary"],
    ],
  );

  // 2. Non-transitive 1e-6 overlap tolerance & insertion-order tie-breaking.
  const tieTurns = [
    { speakerId: "speaker_2", speaker: "Speaker 2", start: 1.0, end: 2.0 },
    { speakerId: "speaker_1", speaker: "Speaker 1", start: 1.0, end: 2.0000005 },
  ];
  const tieAligned = alignTranscript(tieTurns, [{ start: 1.0, end: 3.0, text: "same start within 1e-6" }]);
  assert.equal(tieAligned[0].speakerId, "speaker_2");

  // 3. IEEE-754 underflow nearest-turn tie and extreme float overflow distance.
  const underflowAligned = alignTranscript(
    [
      { speakerId: "speaker_1", speaker: "Speaker 1", start: 0, end: 1e-13 },
      { speakerId: "speaker_2", speaker: "Speaker 2", start: 0, end: 2e-13 },
    ],
    [{ start: 10000, end: 10001, text: "underflow tie" }],
    { maxNearestGapSec: 1e9 },
  );
  assert.equal(underflowAligned[0].speakerId, "speaker_1");

  const overflowAligned = alignTranscript(
    [{ speakerId: "speaker_1", speaker: "Speaker 1", start: -1e308, end: -1e308 }],
    [{ start: 1e308, end: 1e308, text: "overflow dist" }],
    { maxNearestGapSec: Infinity },
  );
  assert.equal(overflowAligned[0].speakerId, null);

  // 4. Empty-text merge spacing preserves trailing/internal spaces identically.
  const spaced = alignTranscript(
    [{ speakerId: "speaker_1", speaker: "Speaker 1", start: 0, end: 20 }],
    [
      { start: 0.1, end: 0.5, text: "" },
      { start: 0.6, end: 1.0, text: "hello" },
      { start: 1.1, end: 1.5, text: "" },
      { start: 1.6, end: 2.0, text: "world" },
      { start: 2.1, end: 2.5, text: "  " },
    ],
  );
  assert.equal(spaced.length, 1);
  assert.equal(spaced[0].text, "hello  world ");

  // 5. Intervention check: < 0.25s merges, >= 0.25s splits, dense same-speaker turns do not false-split.
  const denseTurns = [
    ...Array.from({ length: 40 }, (_, i) => ({
      speakerId: "speaker_1",
      speaker: "Speaker 1",
      start: 0,
      end: 20 + i * 0.01,
    })),
    { speakerId: "speaker_2", speaker: "Speaker 2", start: 4.0, end: 4.249 },
    { speakerId: "speaker_2", speaker: "Speaker 2", start: 8.0, end: 8.25 },
  ];
  const intervened = alignTranscript(denseTurns, [
    { start: 1.0, end: 3.9, text: "part one" },
    { start: 4.3, end: 7.9, text: "part two" },
    { start: 8.3, end: 10.0, text: "part three" },
  ]);
  assert.equal(intervened.length, 2);
  assert.equal(intervened[0].text, "part one part two");
  assert.equal(intervened[1].text, "part three");

  // 6. Unsorted, negative, zero-length, inverted, and non-finite inputs preserve segment order.
  const unsorted = alignTranscript(
    [
      { speakerId: "speaker_1", speaker: "Speaker 1", start: 0, end: 10 },
      { speakerId: "speaker_2", speaker: "Speaker 2", start: 12, end: 20 },
      { speakerId: "speaker_3", speaker: "Speaker 3", start: 15, end: 15 },
    ],
    [
      { start: 14, end: 16, text: "late first" },
      { start: 2, end: 4, text: "early second" },
      { start: 1, end: 3, text: "earlier third" },
    ],
  );
  assert.deepEqual(
    unsorted.map((t) => [t.speakerId, t.text]),
    [
      ["speaker_1", "earlier third early second"],
      ["speaker_2", "late first"],
    ],
  );
  assert.ok(unsorted[0].start <= unsorted[1].start, "aligned turns must be chronological");
  assert.equal(unsorted[0].start, 1);
  assert.equal(unsorted[0].end, 4);

  const nonFinite = alignTranscript(
    [
      { speakerId: "speaker_1", speaker: "Speaker 1", start: 10, end: 5 },
      { speakerId: "speaker_2", speaker: "Speaker 2", start: 0, end: 3 },
    ],
    [
      { start: -5, end: 0, text: "neg zero" },
      { start: 4, end: 11, text: "wraps inverted" },
      { start: NaN, end: 2, text: "nan start" },
    ],
    { maxNearestGapSec: 5 },
  );
  assert.equal(nonFinite.length, 2);
  assert.equal(nonFinite[0].speakerId, "speaker_2");
  assert.equal(nonFinite[0].text, "neg zero nan start");
  assert.equal(nonFinite[0].start, 0);
  assert.equal(nonFinite[0].end, 2);
  assert.equal(nonFinite[1].speakerId, "speaker_1");
});

test("attachTranscript recomputes solo samples cleanly without existing samples and preserves speaker meta ordering", () => {
  const turns = [
    { id: "turn_1", speakerId: "speaker_1", speaker: "Alice", start: 0, end: 2.5, durationSec: 2.5, overlap: true },
    { id: "turn_2", speakerId: "speaker_2", speaker: "Bob", start: 2.0, end: 5.0, durationSec: 3.0, overlap: true },
    { id: "turn_3", speakerId: "speaker_1", speaker: "Alice", start: 4.5, end: 10.0, durationSec: 5.5, overlap: true },
    { id: "turn_4", speakerId: "speaker_3", speaker: "Cara", start: 12, end: 18, durationSec: 6, overlap: false },
  ];
  const base = {
    durationSec: 20,
    speakerCount: 3,
    speakers: [
      { id: "speaker_dropped", label: "Dropped", color: "#111111", sampleStartSec: 0, sampleEndSec: 3 },
      { id: "speaker_1", label: "Host Alice", color: "#0072B2", sampleStartSec: 0, sampleEndSec: 0 },
      { id: "speaker_2", label: "Guest Bob", color: "#E69F00", sampleStartSec: 0, sampleEndSec: 0 },
    ],
    turns,
    transcriptAligned: false,
  };
  const attached = attachTranscript(base, [
    { start: 0.2, end: 2.4, text: "Intro solo." },
    { start: 2.1, end: 4.9, text: "Bob speaks over the middle." },
    { start: 4.6, end: 9.8, text: "Alice solo tail." },
    { start: 12.2, end: 17.8, text: "Cara joins later." },
  ]);
  assert.equal(attached.transcriptAligned, true);
  assert.deepEqual(
    attached.speakers.map((s) => [s.id, s.label]),
    [
      ["speaker_1", "Host Alice"],
      ["speaker_2", "Guest Bob"],
      ["speaker_3", "Cara"],
    ],
  );
  // Alice's solo span >= 1.5s after subtracting Bob (2.1..4.9) is 4.9..9.8 (> 3s).
  const alice = attached.speakers[0];
  assert.ok(alice.sampleStartSec >= 4.9 && alice.sampleEndSec <= 9.8, `unexpected Alice sample ${alice.sampleStartSec}-${alice.sampleEndSec}`);
  assert.equal(alice.sampleEndSec - alice.sampleStartSec, 3);
});

test("alignTranscript matches exact quadratic reference across seeded randomized and adverse inputs", () => {
  const round3Local = (n) => Math.round(n * 1000) / 1000;
  function referenceAlign(turns, transcriptSegments, options = {}) {
    const { maxNearestGapSec = 0.5, maxMergeGapSec = 2.0 } = options;
    if (!Array.isArray(transcriptSegments) || !transcriptSegments.length) return [];
    const sortedTurns = (turns || []).slice().sort((a, b) => a.start - b.start || a.end - b.end);
    const cleanTurns = sortedTurns.every((t) => Number.isFinite(t.start) && Number.isFinite(t.end) && t.end >= t.start);
    const labelById = new Map();
    for (const t of sortedTurns) {
      if (t.speakerId != null && t.speakerId !== "" && !labelById.has(t.speakerId)) {
        labelById.set(t.speakerId, t.speaker);
      }
    }
    const assigned = splitTranscriptAtTurns(transcriptSegments, sortedTurns).map((seg) => {
      const { start: segStart, end: segEnd } = segmentTimes(seg);
      const overlapBySpeaker = new Map();
      const firstTurnBySpeaker = new Map();
      for (const turn of sortedTurns) {
        if (turn.end <= segStart) continue;
        if (turn.start >= segEnd) break;
        const ov = Math.min(segEnd, turn.end) - Math.max(segStart, turn.start);
        if (ov > 0) {
          overlapBySpeaker.set(turn.speakerId, (overlapBySpeaker.get(turn.speakerId) || 0) + ov);
          if (!firstTurnBySpeaker.has(turn.speakerId)) firstTurnBySpeaker.set(turn.speakerId, turn.start);
        }
      }
      let chosenId = null;
      if (overlapBySpeaker.size > 0) {
        let bestOv = -1;
        let bestStart = Infinity;
        for (const [spkId, ov] of overlapBySpeaker.entries()) {
          const st = firstTurnBySpeaker.get(spkId) ?? Infinity;
          if (ov > bestOv + 1e-6 || (Math.abs(ov - bestOv) <= 1e-6 && st < bestStart)) {
            bestOv = ov;
            bestStart = st;
            chosenId = spkId;
          }
        }
      } else if (sortedTurns.length) {
        let bestDist = Infinity;
        let bestTurn = null;
        for (const turn of sortedTurns) {
          const dist = segEnd < turn.start ? turn.start - segEnd : segStart > turn.end ? segStart - turn.end : 0;
          if (dist < bestDist) {
            bestDist = dist;
            bestTurn = turn;
          }
        }
        if (bestTurn && bestDist <= maxNearestGapSec) chosenId = bestTurn.speakerId;
      }
      chosenId = seg.saidBy ?? chosenId;
      return {
        speakerId: chosenId,
        speaker: assignedSpeakerLabel(chosenId, labelById),
        start: round3Local(segStart),
        end: round3Local(segEnd),
        text: String(seg.text || "").trim(),
      };
    });
    assigned.sort((a, b) => a.start - b.start);
    const merged = [];
    for (const item of assigned) {
      const prev = merged[merged.length - 1];
      const gap = prev ? item.start - prev.end : Infinity;
      const otherIntervened =
        prev &&
        prev.speakerId != null &&
        prev.speakerId !== "" &&
        item.speakerId === prev.speakerId &&
        gap > 0 &&
        sortedTurns.some(
          (t) =>
            t.speakerId !== prev.speakerId &&
            Math.min(t.end, item.start) - Math.max(t.start, prev.end) >= 0.25,
        );
      const finiteBounds =
        Number.isFinite(item.start) &&
        Number.isFinite(item.end) &&
        (!prev || (Number.isFinite(prev.start) && Number.isFinite(prev.end)));
      // The detected turn this was said in: most overlap, else nearest, else earliest.
      let home = null;
      if (cleanTurns) {
        for (const t of sortedTurns) {
          if (t.speakerId !== item.speakerId) continue;
          const reach = (x) => Math.min(item.end, x.end) - Math.max(item.start, x.start);
          if (!home || reach(t) > reach(home)) home = t;
        }
      }
      const sameTurn = !prev || home === prev.home || (home && prev.home && home.start - prev.home.end < 0.5);
      if (prev && prev.speakerId === item.speakerId && gap <= maxMergeGapSec && sameTurn && !otherIntervened && finiteBounds) {
        prev.home = home;
        prev.start = Math.min(prev.start, item.start);
        prev.end = Math.max(prev.end, item.end);
        prev.text = prev.text ? `${prev.text} ${item.text}` : item.text;
      } else {
        merged.push({ ...item, home });
      }
    }
    const out = merged.map((b, idx) => {
      const start = round3Local(Number.isFinite(b.start) ? Math.max(0, b.start) : b.start);
      const end = round3Local(Math.max(start, Number.isFinite(b.end) ? Math.max(0, b.end) : b.end));
      return {
        id: `turn_${idx + 1}`,
        speakerId: b.speakerId,
        speaker: b.speaker,
        start,
        end,
        durationSec: round3Local(Math.max(0, end - start)),
        overlap: false,
        text: b.text,
      };
    });
    for (let i = 0; i < out.length; i++) {
      for (let j = i + 1; j < out.length; j++) {
        if (out[j].start >= out[i].end) break;
        if (
          out[i].speakerId === out[j].speakerId ||
          out[i].speakerId == null ||
          out[i].speakerId === "" ||
          out[j].speakerId == null ||
          out[j].speakerId === ""
        ) {
          continue;
        }
        if (Math.min(out[i].end, out[j].end) - Math.max(out[i].start, out[j].start) >= OVERLAP_MIN_SEC) {
          out[i].overlap = true;
          out[j].overlap = true;
        }
      }
    }
    return out;
  }

  let seed = 20261224;
  const rng = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  for (let trial = 0; trial < 200; trial++) {
    const mode = trial % 8;
    const horizon = 10 + rng() * 80;
    const numSpk = 1 + Math.floor(rng() * 6);
    const spkIds = Array.from({ length: numSpk }, (_, i) =>
      mode === 5 && i === numSpk - 1 ? (rng() < 0.5 ? null : "") : `speaker_${i + 1}`,
    );
    const numTurns = mode === 0 ? 0 : 1 + Math.floor(rng() * 25);
    const numSegs = 1 + Math.floor(rng() * 40);
    const turns = [];
    if (mode === 6 && numTurns > 0) turns.push({ speakerId: spkIds[0], speaker: "Giant", start: 0, end: horizon });
    for (let i = 0; i < numTurns; i++) {
      const k = Math.floor(rng() * numSpk);
      let s = Number((rng() * horizon - (mode === 4 ? 3 : 0)).toFixed(3));
      let e = Number((s + (rng() < 0.1 ? 0 : rng() * 8)).toFixed(3));
      if (mode === 4 && rng() < 0.15) [s, e] = [e, s];
      if (mode === 7 && rng() < 0.05) s = NaN;
      if (mode === 3 && turns.length > 0 && rng() < 0.2) {
        const prev = turns[turns.length - 1];
        s = prev.start;
        e = prev.end + (rng() - 0.5) * 2.5e-6;
      }
      turns.push({ speakerId: spkIds[k], speaker: `Spk ${k + 1}`, start: s, end: e });
    }
    const segments = [];
    for (let i = 0; i < numSegs; i++) {
      let s = Number((rng() * horizon - (mode === 4 ? 3 : 0)).toFixed(3));
      let e = Number((s + (rng() < 0.12 ? 0 : rng() * 3)).toFixed(3));
      if (mode === 4 && rng() < 0.15) e = Number((s - rng() * 2).toFixed(3));
      if (mode === 7 && rng() < 0.05) s = NaN;
      if (mode === 3 && turns.length > 0 && rng() < 0.25) {
        const t = turns[Math.floor(rng() * turns.length)];
        s = rng() < 0.5 ? t.end : Math.max(0, t.start - 0.2);
        e = rng() < 0.5 ? s : s + 0.2;
      }
      const texts = ["", "  ", "word", "two words", "line1\nline2"];
      segments.push({ start: s, end: e, text: texts[Math.floor(rng() * texts.length)] });
    }
    if (mode !== 2 && rng() < 0.6) {
      segments.sort((a, b) => (Number(a.start) || 0) - (Number(b.start) || 0));
    }
    const options =
      mode === 1
        ? {
            maxNearestGapSec: [0, 0.25, 0.5, 2, -1][Math.floor(rng() * 5)],
            maxMergeGapSec: [0, 0.2, 0.25, 2, 10][Math.floor(rng() * 5)],
          }
        : {};

    const expected = referenceAlign(turns, segments, options);
    const actual = alignTranscript(turns, segments, options).map(({ cues: _cues, ...rest }) => rest);
    assert.deepStrictEqual(actual, expected, `differential mismatch on trial ${trial} (mode ${mode})`);
  }
});

test("alignTranscript handles non-finite segments on clean turns (sorted and unsorted), -0/NaN/prototype speakerIds, and caption cues", () => {
  const cleanTurns = [
    { speakerId: "speaker_1", speaker: "Speaker 1", start: 0, end: 5 },
    { speakerId: "speaker_2", speaker: "Speaker 2", start: 6, end: 10 },
  ];

  // Sorted finite subset + non-finite segments (exercises sorted non-finite fallback path).
  const sortedInf = alignTranscript(cleanTurns, [
    { start: 1, end: 2, text: "early" },
    { start: Infinity, end: Infinity, text: "pos inf" },
    { start: -Infinity, end: 1, text: "neg inf" },
    { start: 7, end: 8, text: "late" },
  ]);
  assert.deepEqual(
    sortedInf.map((t) => [t.speakerId, t.text]),
    [
      ["speaker_1", "neg inf"],
      ["speaker_1", "early"],
      ["speaker_2", "late"],
      [null, "pos inf"],
    ],
  );

  // Unsorted finite subset + non-finite segments (exercises unsorted non-finite fallback path).
  const unsortedInf = alignTranscript(cleanTurns, [
    { start: 7, end: 8, text: "late" },
    { start: Infinity, end: Infinity, text: "pos inf" },
    { start: 1, end: 2, text: "early" },
    { start: 2, end: Infinity, text: "inf end" },
  ]);
  assert.deepEqual(
    unsortedInf.map((t) => [t.speakerId, t.text]),
    [
      ["speaker_1", "early"],
      ["speaker_2", "inf end"],
      ["speaker_2", "late"],
      [null, "pos inf"],
    ],
  );

  // speakerId === -0 canonicalizes to +0 on overlap (matching Map SameValueZero) and stays -0 on nearest-turn fallback.
  const negZeroOverlap = alignTranscript(
    [{ speakerId: -0, speaker: "NegZero", start: 0, end: 5 }],
    [{ start: 1, end: 2, text: "overlap" }],
  );
  assert.equal(Object.is(negZeroOverlap[0].speakerId, 0), true);

  const negZeroPosZero = alignTranscript(
    [
      { speakerId: -0, speaker: "NegZero", start: 0, end: 3 },
      { speakerId: 0, speaker: "PosZero", start: 2, end: 5 },
    ],
    [{ start: 1, end: 4, text: "both zeros" }],
  );
  assert.equal(Object.is(negZeroPosZero[0].speakerId, 0), true);

  const negZeroNearest = alignTranscript(
    [{ speakerId: -0, speaker: "NegZero", start: 0, end: 2 }],
    [{ start: 2.2, end: 2.4, text: "nearest" }],
  );
  assert.equal(Object.is(negZeroNearest[0].speakerId, -0), true);

  // Prototype-key speakerIds and NaN speakerId work cleanly.
  const protoTurns = [
    { speakerId: "__proto__", speaker: "Proto", start: 0, end: 4 },
    { speakerId: "constructor", speaker: "Ctor", start: 5, end: 9 },
    { speakerId: NaN, speaker: "NaNSpk", start: 10, end: 14 },
  ];
  const protoAligned = alignTranscript(protoTurns, [
    { start: 1, end: 2, text: "one" },
    { start: 6, end: 7, text: "two" },
    { start: 11, end: 12, text: "three" },
  ]);
  assert.equal(protoAligned[0].speakerId, "__proto__");
  assert.equal(protoAligned[1].speakerId, "constructor");
  assert.equal(Number.isNaN(protoAligned[2].speakerId), true);

  // Caption cues: word-level packing, whitespace normalization, empty skip, and long-segment splitting.
  const longText = Array.from({ length: 24 }, (_, i) => `word${i + 1}`).join(" ");
  const cueAligned = alignTranscript(
    [{ speakerId: "speaker_1", speaker: "Speaker 1", start: 0, end: 30 }],
    [
      { start: 0.1, end: 0.4, text: "  Hello\r\n" },
      { start: 0.5, end: 0.8, text: "world\tthere " },
      { start: 0.9, end: 1.0, text: "   " },
      { start: 2.0, end: 16.0, text: longText },
    ],
  );
  assert.equal(cueAligned.length, 1);
  assert.equal(cueAligned[0].cues[0].text, "Hello world there");
  assert.equal(cueAligned[0].cues[0].start, 0.1);
  assert.equal(cueAligned[0].cues[0].end, 0.8);
  assert.ok(cueAligned[0].cues.length >= 4, "long segment must split into caption-sized cues");
  for (const cue of cueAligned[0].cues) {
    assert.ok(cue.end - cue.start <= CAPTION_MAX_SEC + 0.01);
    assert.ok(cue.text.length <= CAPTION_MAX_CHARS);
  }
});

test("alignTranscript handles adversarial intervening-turn topologies and zero-length segments with spanning turns", () => {
  // Interleaved spanning speaker_1 turns + short speaker_2 turns (<0.25s) plus one true >=0.25s intervener.
  const mixedTurns = [];
  for (let i = 0; i < 60; i++) {
    mixedTurns.push({ speakerId: "speaker_1", speaker: "A", start: i * 0.5, end: 200 });
    mixedTurns.push({ speakerId: "speaker_2", speaker: "B", start: i * 0.5, end: i * 0.5 + 0.15 });
  }
  mixedTurns.push({ speakerId: "speaker_2", speaker: "B", start: 50, end: 50.1 }); // overlaps [50, 51] by only 0.1s
  mixedTurns.push({ speakerId: "speaker_2", speaker: "B", start: 60, end: 60.25 }); // overlaps [60, 61] by 0.25s -> splits!
  mixedTurns.push({ speakerId: NaN, speaker: "NaN", start: 70, end: 70.3 }); // NaN speakerId !== "speaker_1" -> splits!

  const segs = [
    { start: 48, end: 50, text: "s1" },
    { start: 51, end: 52, text: "s2" }, // no >=0.25s other-speaker overlap -> merges with s1
    { start: 59, end: 60, text: "s3" }, // gap > 2s -> new turn
    { start: 61, end: 62, text: "s4" }, // speaker_2 intervened by 0.25s -> splits from s3
    { start: 69, end: 70, text: "s5" },
    { start: 71, end: 72, text: "s6" }, // NaN speakerId intervened by 0.30s -> splits from s5
  ];
  const res = alignTranscript(mixedTurns, segs);
  assert.deepEqual(
    res.map((t) => t.text),
    ["s1 s2", "s3", "s4", "s5", "s6"],
  );

  // Zero-length segments against many spanning turns pick earliest sorted turn cleanly
  // (other spanning speakers intervene between consecutive 1s-spaced zero-length segments).
  const spanning = Array.from({ length: 100 }, (_, i) => ({
    speakerId: `speaker_${(i % 4) + 1}`,
    speaker: `S${(i % 4) + 1}`,
    start: 0,
    end: 100,
  }));
  const zeroSegs = Array.from({ length: 50 }, (_, i) => ({ start: i + 0.5, end: i + 0.5, text: `z${i}` }));
  const zeroOut = alignTranscript(spanning, zeroSegs);
  assert.equal(zeroOut.length, 50);
  assert.equal(zeroOut.every((t) => t.speakerId === "speaker_1"), true);
});

test("summarizeSpeakers preserves probInfo scoring, non-probInfo early exit, zero-length/inverted turns, and NaN edges", () => {
  // With probInfo: 10s span (1000 frames @ 0.01s) where quality peaks strongly at 5..8s (frames 500..800).
  const numFrames = 1000;
  const numSlots = 2;
  const flat = new Float32Array(numFrames * numSlots);
  for (let f = 0; f < numFrames; f++) {
    flat[f * numSlots + 0] = f >= 500 && f < 800 ? 0.99 : 0.4;
    flat[f * numSlots + 1] = f >= 500 && f < 800 ? 0.01 : 0.3;
  }
  const withProb = summarizeSpeakers(
    [{ speakerId: "speaker_1", speaker: "A", start: 0, end: 10 }],
    [{ id: "speaker_1", label: "A", color: "#0072B2" }],
    { probInfo: { flat, numFrames, numSlots }, rawSlotById: new Map([["speaker_1", 0]]) },
  );
  assert.equal(withProb[0].sampleStartSec, 5);
  assert.equal(withProb[0].sampleEndSec, 8);

  // Without probInfo + zero-length other turn (exercises clean disjoint subtraction + bestScore >= 3 early exit).
  const cleanZeroOther = summarizeSpeakers(
    [
      { speakerId: "speaker_1", speaker: "A", start: 0, end: 6 },
      { speakerId: "speaker_2", speaker: "B", start: 2, end: 2 },
      { speakerId: "speaker_1", speaker: "A", start: 10, end: 16 },
    ],
    [{ id: "speaker_1", label: "A", color: "#0072B2" }],
  );
  assert.equal(cleanZeroOther[0].sampleStartSec, 2);
  assert.equal(cleanZeroOther[0].sampleEndSec, 5);

  // NaN speakerId returns 0 turns; NaN turn duration propagates NaN speakingSec identically to baseline.
  const nanStats = summarizeSpeakers(
    [{ speakerId: "speaker_nan_dur", speaker: "N", start: 1, end: NaN }],
    [
      { id: NaN, label: "NaNId", color: "#E69F00" },
      { id: "speaker_nan_dur", label: "N", color: "#009E73" },
    ],
  );
  assert.equal(nanStats[0].turnCount, 0);
  assert.equal(nanStats[0].speakingSec, 0);
  assert.equal(Number.isNaN(nanStats[1].speakingSec), true);
});

test("coerceTimestamp and segmentTimes keep 0, invert collapsed ends, and skip NaN", () => {
  assert.equal(coerceTimestamp(0, 9), 0);
  assert.equal(coerceTimestamp(-0, 9), 0);
  assert.equal(coerceTimestamp("0", 9), 0);
  assert.equal(coerceTimestamp(undefined, 4), 4);
  assert.equal(coerceTimestamp(NaN, 4), 4);
  assert.equal(coerceTimestamp(-2, 4), -2);
  assert.equal(coerceTimestamp(Infinity, 4), Infinity);
  assert.deepEqual(segmentTimes({ start: 0, end: 0 }), { start: 0, end: 0 });
  assert.deepEqual(segmentTimes({ start: 1, end: 0 }), { start: 1, end: 1 });
  assert.deepEqual(segmentTimes({ start: -5, end: 0 }), { start: -5, end: 0 });
  assert.equal(assignedSpeakerLabel(0, new Map([[0, "Zero"]])), "Zero");
  assert.equal(assignedSpeakerLabel(null, new Map()), "Unknown");
  assert.equal(assignedSpeakerLabel("", new Map()), "Unknown");
});

test("a pause by one speaker must not leave the last word flashing in a separate subtitle", () => {
  const turns = [
    { speakerId: "host", speaker: "Host", start: 1.29, end: 2.96 },
    { speakerId: "host", speaker: "Host", start: 4.03, end: 5.24 },
    { speakerId: "guest", speaker: "Guest", start: 5.43, end: 6.2 },
  ];
  const captions = [
    { start: 1.3, end: 3.18, text: "Café & tea 2 < 5." },
    { start: 4.07, end: 5.43, text: "Later, 7 > 4." },
  ];
  const aligned = alignTranscript(turns, captions);
  assert.deepEqual(aligned.map(t => t.speaker), ["Host", "Host"]);
  assert.deepEqual(aligned.flatMap(t => t.cues), captions);
  assert.match(formatSpeakersVtt({ turns: aligned }), /00:00:01\.300 --> 00:00:03\.180\n<v Host>Café &amp; tea 2 &lt; 5\./);
  assert.match(formatSpeakersSrt({ turns: aligned }), /00:00:04,070 --> 00:00:05,430\nHost: Later, 7 > 4\./);
  const one = [{ start: 1.3, end: 3.18, text: "Hello." }];
  assert.deepEqual(alignTranscript(turns, one)[0].cues, one);
  const acrossPause = [{ start: 1.3, end: 5.43, text: "There was a pause in the middle." }];
  assert.deepEqual(alignTranscript(turns, acrossPause)[0].cues, acrossPause);
  const changedVoice = [turns[0], { ...turns[1], speakerId: "guest", speaker: "Guest" }];
  const split = alignTranscript(changedVoice, acrossPause);
  assert.deepEqual(split.map(t => t.speaker), ["Host", "Guest"]);
  assert.equal(split.map(t => t.text).join(" "), acrossPause[0].text);
});

test("alignTranscript splits phrases at speaker changes, keeps every word, and stays monotonic", () => {
  const turns = [
    { speakerId: "speaker_1", speaker: "Speaker 1", start: 0.0, end: 1.0 },
    { speakerId: "speaker_2", speaker: "Speaker 2", start: 1.0, end: 2.0 },
    { speakerId: "speaker_1", speaker: "Speaker 1", start: 2.0, end: 3.0 },
  ];
  const split = splitTranscriptAtTurns([{ start: 0.0, end: 3.0, text: "one two three four five six" }], turns);
  assert.ok(split.length >= 2);
  assert.equal(split.map((s) => s.text).join(" "), "one two three four five six");
  const aligned = alignTranscript(turns, [{ start: 0.0, end: 3.0, text: "one two three four five six" }]);
  assert.equal(aligned.map((t) => t.text).join(" "), "one two three four five six");
  assert.deepEqual(
    aligned.map((t) => t.speakerId),
    ["speaker_1", "speaker_2", "speaker_1"],
  );
  for (let i = 1; i < aligned.length; i++) {
    assert.ok(aligned[i].start >= aligned[i - 1].start, "aligned turns must stay chronological");
    assert.ok(aligned[i].end >= aligned[i].start);
  }

  const words = alignTranscript(turns, [
    { start: 0.0, end: 1.0, text: "one two" },
    { start: 1.0, end: 2.0, text: "three four" },
    { start: 2.0, end: 3.0, text: "five six" },
  ]);
  assert.deepEqual(
    words.map((t) => [t.start, t.end, t.speakerId, t.text]),
    [
      [0, 1, "speaker_1", "one two"],
      [1, 2, "speaker_2", "three four"],
      [2, 3, "speaker_1", "five six"],
    ],
  );

  const zeroEnd = alignTranscript(
    [{ speakerId: "speaker_1", speaker: "Speaker 1", start: 0, end: 2 }],
    [{ start: 0, end: 0, text: "at zero" }],
  );
  assert.equal(zeroEnd[0].start, 0);
  assert.equal(zeroEnd[0].end, 0);
  assert.equal(zeroEnd[0].text, "at zero");
  assert.equal(zeroEnd[0].speakerId, "speaker_1");
});

test("attachTranscript keeps original speakers and first-appearance labels without skipped numbers", () => {
  const base = {
    durationSec: 10,
    speakerCount: 2,
    speakers: [
      { id: "speaker_1", label: "Speaker 1", color: "#0072B2", speakingSec: 2, share: 0.5, turnCount: 1, sampleStartSec: 0, sampleEndSec: 2 },
      { id: "speaker_2", label: "Speaker 2", color: "#E69F00", speakingSec: 2, share: 0.5, turnCount: 1, sampleStartSec: 5, sampleEndSec: 7 },
    ],
    turns: [
      { id: "turn_1", speakerId: "speaker_1", speaker: "Speaker 1", start: 0, end: 2, durationSec: 2, overlap: false },
      { id: "turn_2", speakerId: "speaker_2", speaker: "Speaker 2", start: 5, end: 7, durationSec: 2, overlap: false },
    ],
  };
  const attached = attachTranscript(base, [{ start: 0.1, end: 1.9, text: "Only the first speaker talks here." }]);
  assert.deepEqual(
    attached.speakers.map((s) => [s.id, s.label, s.turnCount]),
    [
      ["speaker_1", "Speaker 1", 1],
      ["speaker_2", "Speaker 2", 0],
    ],
  );
  assert.equal(attached.speakers.some((s) => s.label === "Speaker 3"), false);

  const numeric = alignTranscript(
    [
      { speakerId: 0, speaker: "Zero", start: 0, end: 1.2 },
      { speakerId: 0, speaker: "Zero", start: 0.8, end: 2.0 },
    ],
    [{ start: 0.1, end: 1.9, text: "numeric zero is a real speaker" }],
  );
  assert.equal(numeric[0].speakerId, 0);
  assert.equal(numeric[0].speaker, "Zero");
  assert.equal(numeric[0].overlap, false);

  const edited = applySpeakerEdits(
    {
      speakers: [{ id: 0, label: "Zero", color: "#0072B2", speakingSec: 2, share: 1, turnCount: 1, sampleStartSec: 0, sampleEndSec: 2 }],
      turns: [{ id: "turn_1", speakerId: 0, speaker: "Zero", start: 0, end: 2, durationSec: 2, overlap: false, text: "Hi" }],
    },
    { renames: { 0: "Host" } },
  );
  assert.equal(edited.speakers[0].id, 0);
  assert.equal(edited.speakers[0].label, "Host");
  assert.equal(edited.turns[0].speaker, "Host");
});

test("speaker exports keep combining marks with their letters and normalize line endings", () => {
  const prefix = "x".repeat(CAPTION_MAX_LINE - 1);
  const word = prefix + "e\u0301";
  const text = word + "\r\nשלום\rمرحبا\n👩‍💻";
  const result = { turns: [{ start: 0, end: 2, speaker: "أ", text }] };
  const wrapped = prefix + "\ne\u0301 שלום مرحبا 👩‍💻";
  assert.equal(formatSpeakersSrt(result), `1\n00:00:00,000 --> 00:00:02,000\nأ:\n${wrapped}\n`);
  assert.equal(formatSpeakersVtt(result), `WEBVTT\n\n1\n00:00:00.000 --> 00:00:02.000\n<v أ>${wrapped}\n`);
  assert.equal(formatSpeakersTxt(result), `00:00 أ: ${word} שלום مرحبا 👩‍💻\n`);
  assert.equal(wrapSubtitleLines("ب\u0650a", 1), "ب\u0650\na");
  assert.equal(wrapSubtitleLines("👩‍💻a", 1), "👩‍💻\na");
});

test("subtitle wrap, escape, cue numbering, and TXT sanitizing stay valid", () => {
  assert.equal(CAPTION_MAX_LINE, 42);
  assert.equal(wrapSubtitleLines("short"), "short");
  const wrapped = wrapSubtitleLines("one two three four five six seven eight nine ten eleven twelve");
  assert.ok(wrapped.includes("\n"));
  for (const line of wrapped.split("\n")) assert.ok(line.length <= CAPTION_MAX_LINE);
  const hard = wrapSubtitleLines("x".repeat(90));
  assert.deepEqual(hard.split("\n").map((l) => l.length), [42, 42, 6]);
  assert.equal(wrapSubtitleLines("🟢a", 1), "🟢\na");
  assert.throws(() => wrapSubtitleLines("word", 0), /line length/);

  const result = {
    durationSec: 12,
    speakerCount: 2,
    transcriptAligned: true,
    speakers: [
      { id: "speaker_1", label: "Speaker 1", speakingSec: 6, share: 0.5, turnCount: 2, sampleStartSec: 0, sampleEndSec: 3 },
      { id: "speaker_2", label: "Speaker 2", speakingSec: 6, share: 0.5, turnCount: 1, sampleStartSec: 6, sampleEndSec: 9 },
    ],
    turns: [
      {
        id: "turn_1",
        speakerId: "speaker_1",
        speaker: "Speaker 1",
        start: 0,
        end: 0,
        durationSec: 0,
        overlap: false,
        text: "Instant.",
      },
      {
        id: "turn_2",
        speakerId: "speaker_1",
        speaker: "Host &\nGuest",
        start: 1,
        end: 5,
        durationSec: 4,
        overlap: false,
        text: "Use A < B & C in the notes.",
      },
      {
        id: "turn_3",
        speakerId: "speaker_2",
        speaker: "Speaker 2",
        start: 6,
        end: 11,
        durationSec: 5,
        overlap: false,
        text: "This caption is long enough that it must wrap onto a second subtitle line for readability.",
      },
    ],
  };

  const srt = formatSpeakersSrt(result);
  const srtCues = srt.trim().split(/\n\n+/);
  assert.ok(srtCues.length >= 3);
  for (let i = 0; i < srtCues.length; i++) {
    assert.match(srtCues[i], new RegExp(`^${i + 1}\\n`));
    assert.ok(srtCues[i].split("\n").slice(2).every((line) => line.length <= CAPTION_MAX_LINE));
  }
  assert.match(srtCues[0], /^1\n00:00:00,000 --> 00:00:00,001\n/);
  assert.match(srt, /Host & Guest: Use A < B & C in the notes\./);
  const tagged = formatSpeakersSrt({ turns: [{ start: 0, end: 1, speaker: "Host", text: "<i>Keep</i> 2 < 5 > 1." }] });
  assert.doesNotMatch(tagged, /<\/?i>/);
  assert.match(tagged, /2 < 5 > 1\./);

  const vtt = formatSpeakersVtt(result);
  assert.ok(vtt.startsWith("WEBVTT\n\n"));
  assert.match(vtt, /^WEBVTT\n\n1\n00:00:00\.000 --> 00:00:00\.001\n/m);
  assert.match(vtt, /\n2\n00:00:01\.000 --> 00:00:05\.000\n/);
  assert.match(vtt, /<v Host &amp; Guest>Use A &lt; B &amp; C in the notes\./);
  assert.doesNotMatch(vtt, /<v [^>]*[&<][^a]/);

  const txt = formatSpeakersTxt(result);
  assert.match(txt, /Host & Guest: Use A < B & C in the notes\./);
  assert.doesNotMatch(txt, /\nGuest/);
  assert.equal(txt.endsWith("\n"), true);

  const parsed = JSON.parse(formatSpeakersJson(result));
  assert.equal(parsed.turns.length, 3);
  assert.equal(parsed.turns[0].speaker, "Speaker 1");
  assert.equal(parsed.turns[1].text, "Use A < B & C in the notes.");
  assert.deepEqual(
    parsed.speakers.map((s) => s.id),
    ["speaker_1", "speaker_2"],
  );
});

const say = (speakerId, start, end) => ({ speakerId, speaker: speakerId, start, end });
const line = (start, end, text) => ({ start, end, text });
const heard = (turns) => turns.map((t) => [t.speakerId, t.text]);

test("a sentence that starts over somebody else stays whole and goes to the person who says it", () => {
  // Times from a recording of two people who keep talking over each other.
  const turns = [say("a", 0.76, 4.62), say("b", 3.37, 7.5), say("a", 7.87, 12.26), say("b", 11.05, 15.2)];
  const lines = [
    line(0.8, 4.62, "If the train is late again we should start without them."),
    line(3.42, 7.51, "The new sign looks good from the road, but the lights are too bright."),
    line(7.91, 12.27, "Somebody left the back door open, so the whole room was freezing."),
    line(11.07, 15.23, "The survey had four hundred answers, and nearly half asked for a shorter form."),
  ];
  const aligned = alignTranscript(turns, lines);
  assert.deepEqual(heard(aligned), lines.map((l, i) => ["ab"[i % 2], l.text]));
  for (const format of [formatSpeakersTxt, formatSpeakersJson]) {
    for (const l of lines) assert.ok(format({ durationSec: 16, turns: aligned }).includes(l.text));
  }

  // Both cover the short sentence. It belongs to the one who starts and stops with it.
  const inside = [say("a", 0, 20), say("b", 5, 8)];
  assert.deepEqual(heard(alignTranscript(inside, [line(5.1, 7.9, "We tried that in June.")])), [["b", "We tried that in June."]]);
  // A short "yes" from somebody else does not cut the sentence it falls in.
  assert.deepEqual(heard(alignTranscript([say("a", 0, 9), say("b", 4, 4.4)], [line(0, 9, "One two three four five.")])), [["a", "One two three four five."]]);
  // A word on its own says nothing about where a sentence starts and stops.
  assert.deepEqual(heard(alignTranscript(inside, [line(5.1, 5.4, "budget")])), [["a", "budget"]]);
  // A line that holds an answer from a second person is still cut.
  assert.deepEqual(
    heard(alignTranscript([say("a", 0, 9), say("b", 9.1, 9.9)], [line(0, 10, "Did you lock the door before you went home last night? Yes.")])).map(([id]) => id),
    ["a", "b"],
  );
});

test("separate turns by one speaker stay separate when a transcript is attached", () => {
  const turns = [say("a", 0.3, 4.1), say("a", 4.5, 8.9), say("a", 9.2, 13)];
  const lines = [line(0.3, 4.5, "First sentence here."), line(4.5, 9.2, "Second sentence here."), line(9.2, 13, "Third sentence here.")];
  // The lines touch, as many programs write them, but the turns do not.
  assert.deepEqual(heard(alignTranscript(turns, lines)), lines.map((l) => ["a", l.text]));
  // Many tiny lines inside one turn are still one turn, and a breath does not break a sentence.
  const words = "We walked the route and the gate was locked.".split(" ").map((text, i) => line(i * 0.5, i * 0.5 + 0.4, text));
  const joined = "We walked the route and the gate was locked.";
  assert.deepEqual(heard(alignTranscript([say("a", 0, 5)], words)), [["a", joined]]);
  assert.deepEqual(heard(alignTranscript([say("a", 0, 1.9), say("a", 2.2, 5)], words)), [["a", joined]]);
});

test("corrected turns keep their speaker when a transcript arrives or is replaced", () => {
  const detected = {
    durationSec: 20,
    speakers: [{ id: "a", label: "Speaker 1" }, { id: "b", label: "Speaker 2" }],
    turns: [say("a", 0, 3), say("b", 3.3, 6), say("a", 6.3, 9), say("b", 8, 12), say("a", 13, 19)].map((t, i) => ({ ...t, id: `turn_${i + 1}` })),
  };
  const lines = [line(0, 3, "One."), line(3.3, 6, "Two."), line(6.3, 9, "Three three."), line(8, 12, "Four four."), line(13, 19, "Five.")];
  // Row 2 goes to the first speaker. Rows 3 and 4 overlap and swap places.
  const first = attachToCorrected({ detected, shown: detected }, { turnOverrides: { turn_2: "a", turn_3: "b", turn_4: "a" } }, lines);
  const shown = applySpeakerEdits(first.shown, first).turns;
  assert.deepEqual(heard(shown), [["a", "One."], ["a", "Two."], ["b", "Three three."], ["a", "Four four."], ["a", "Five."]]);
  assert.deepEqual(detected.turns.map((t) => t.speakerId), ["a", "b", "a", "b", "a"], "Undo needs the detected turns unchanged");

  // A correction made to a row, then a transcript with other line breaks.
  const again = attachToCorrected(first, { turnOverrides: { turn_5: "b" } }, [...lines.slice(0, 4), line(13, 16, "Five and"), line(16, 19, "a half.")]);
  assert.deepEqual(heard(applySpeakerEdits(again.shown, again).turns), [["a", "One."], ["a", "Two."], ["b", "Three three."], ["a", "Four four."], ["b", "Five and a half."]]);

  // A line outside every detected turn has only the person's correction to go by.
  const quiet = { ...detected, turns: detected.turns.slice(0, 1) };
  const unknown = attachToCorrected({ detected: quiet, shown: quiet }, {}, [lines[0], line(15, 17, "A faint line.")]);
  assert.equal(unknown.shown.turns[1].speakerId, null);
  const kept = attachToCorrected(unknown, { turnOverrides: { turn_2: "a" } }, [lines[0], line(15, 17.2, "A faint line.")]);
  assert.deepEqual(heard(applySpeakerEdits(kept.shown, kept).turns).at(-1), ["a", "A faint line."]);

  // Correcting the end of a long turn leaves its start alone.
  const long = { ...detected, turns: [{ ...say("a", 0, 20), id: "turn_1" }, { ...say("b", 5, 8), id: "turn_2" }] };
  const parts = [line(0, 4.9, "Start here."), line(5, 8, "Middle here."), line(8.1, 20, "End here.")];
  const cut = attachToCorrected({ detected: long, shown: long }, {}, parts);
  const moved = attachToCorrected(cut, { turnOverrides: { turn_3: "b" } }, parts);
  assert.deepEqual(heard(applySpeakerEdits(moved.shown, moved).turns), [["a", "Start here."], ["b", "Middle here."], ["b", "End here."]]);
});

test("matching timed words keep transcript order when starts tie", () => {
  const words = [
    { start: 1, end: 2, text: "Keep" },
    { start: 1, end: 1.2, text: "going" },
  ];
  assert.deepEqual(parseTranscript({ text: "Keep going", words }), words);
});

test("edited speaker exports keep a zero-duration word after its same-start neighbor", () => {
  const turns = [{ speakerId: "a", speaker: "Speaker 1", start: 0, end: 4 }];
  const segments = parseTranscript([
    { start: 2, end: 3, text: "now" },
    { start: 1, end: 2, text: "Keep" },
    { start: 1, end: 1, text: "going" },
  ]);
  const edited = applySpeakerEdits(attachTranscript({ turns }, segments), { renames: { a: "Host" } });
  assert.equal(JSON.parse(formatSpeakersJson(edited)).turns[0].text, "Keep going now");
  assert.equal(formatSpeakersTxt(edited), "00:01 Host: Keep going now\n");
});

test("renamed speakers follow split phrases and joined turns through transcript exports", () => {
  const recording = {
    durationSec: 4,
    speakers: [
      { id: "speaker_1", label: "Speaker 1" },
      { id: "speaker_2", label: "Speaker 2" },
    ],
    turns: [
      { speakerId: "speaker_1", speaker: "Speaker 1", start: 0, end: 2 },
      { speakerId: "speaker_2", speaker: "Speaker 2", start: 2, end: 4 },
    ],
  };
  const aligned = attachTranscript(recording, [
    { start: 0, end: 1, text: "Welcome." },
    { start: 1, end: 3, text: "Ready now? Yes indeed." },
    { start: 3, end: 4, text: "Let's start." },
  ]);
  const renames = { speaker_1: "Host", speaker_2: "Guest" };
  const edited = applySpeakerEdits(aligned, { renames });
  const json = JSON.parse(formatSpeakersJson(edited));
  assert.deepEqual(json.speakers.map(s => [s.id, s.label, s.turnCount]), [
    ["speaker_1", "Host", 1],
    ["speaker_2", "Guest", 1],
  ]);
  assert.deepEqual(json.turns.map(t => [t.speakerId, t.speaker, t.start, t.end, t.text]), [
    ["speaker_1", "Host", 0, 2, "Welcome. Ready now?"],
    ["speaker_2", "Guest", 2, 4, "Yes indeed. Let's start."],
  ]);
  assert.equal(formatSpeakersTxt(edited), "00:00 Host: Welcome. Ready now?\n00:02 Guest: Yes indeed. Let's start.\n");

  // Each joined turn still has two independently labelled subtitle cues.
  const payloads = text => text.trim().split(/\n\n+/)
    .filter(block => block.includes("-->"))
    .map(block => block.split("\n").slice(2).join("\n"));
  assert.deepEqual(payloads(formatSpeakersSrt(edited)), [
    "Host: Welcome.", "Host: Ready now?", "Guest: Yes indeed.", "Guest: Let's start.",
  ]);
  assert.deepEqual(payloads(formatSpeakersVtt(edited)), [
    "<v Host>Welcome.", "<v Host>Ready now?", "<v Guest>Yes indeed.", "<v Guest>Let's start.",
  ]);

  const merged = applySpeakerEdits(aligned, { renames, merges: { speaker_2: "speaker_1" } });
  assert.deepEqual(payloads(formatSpeakersSrt(merged)), [
    "Host: Welcome.", "Host: Ready now?", "Host: Yes indeed.", "Host: Let's start.",
  ]);
});
