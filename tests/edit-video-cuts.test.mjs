// Edit Video's cut finder. Synthetic sound and made-up detector scores only.
import test from "node:test";
import assert from "node:assert/strict";
import { detectCuts } from "../src/tools/edit-video/precise-cuts.js";

const RATE = 16000;
const word = (text, start, end) => ({ text, start, end });
const near = (actual, expected, slack = 0.05) =>
  assert.ok(Math.abs(actual - expected) <= slack, actual + " is not within " + slack + " of " + expected);

// Sound that is loud wherever a span says so, and nearly silent elsewhere.
function sound(seconds, spans, floor = 0.001) {
  const pcm = new Float32Array(seconds * RATE);
  for (let i = 0; i < pcm.length; i++) {
    const t = i / RATE;
    const span = spans.find(([from, to]) => t >= from && t < to);
    pcm[i] = (span ? span[2] ?? 0.3 : floor) * (i % 2 ? 1 : -1);
  }
  return pcm;
}

// One value per 10 ms frame.
function curve(seconds, spans, floor = 0.02) {
  const out = new Float32Array(seconds * 100).fill(floor);
  for (const [from, to, value = 0.95] of spans) out.fill(value, Math.round(from * 100), Math.round(to * 100));
  return out;
}

async function run(words, { seconds = 4, hum = [], extra = [], tracks, pcm, laughter, overlap } = {}) {
  const spoken = words.map((w) => [w.start, w.end]);
  const calls = { acoustic: [], voice: 0, laughter: [], overlap: [], progress: [] };
  const heard = curve(seconds, [...spoken, ...extra]);
  const result = await detectCuts(pcm ?? sound(seconds, spoken), words, {
    acoustic: async (list) => (calls.acoustic.push(list), curve(seconds, hum, 0)),
    voice: async () => (calls.voice++, tracks ?? [heard, heard, heard]),
    laughter: async (a, b) => (calls.laughter.push([a, b]), laughter?.(a, b) ?? false),
    overlap: async (a, b) => (calls.overlap.push([a, b]), overlap?.(a, b) ?? false),
    progress: (f) => calls.progress.push(f),
  });
  return {
    ...result, calls,
    pauses: result.pieces.filter((p) => p.pause).map((p) => [p.start, p.end]),
    fillers: result.pieces.filter((p) => p.filler),
  };
}

// Two words with a gap between them, starting at 1.5 seconds.
const pair = (gap, before = "maybe", after = "later") => [word(before, 1, 1.5), word(after, 1.5 + gap, 2 + gap)];

test("no words and no gaps ask nothing of the models", async () => {
  assert.deepEqual((await run([])).pieces, []);
  const words = [word("Good", 0.5, 0.8), word("morning.", 0.85, 1.3)];
  const { pieces, held, calls } = await run(words);
  assert.deepEqual(pieces, words);
  assert.equal(held, 0);
  assert.deepEqual([calls.acoustic.length, calls.voice, calls.overlap.length], [0, 0, 0]);
});

test("long pauses are cut with room left beside both words", async () => {
  assert.deepEqual((await run(pair(1))).pauses, [[1.63, 2.37]]);
  // The long rule keeps working next to a number.
  assert.deepEqual((await run(pair(1, "room", "15"))).pauses, [[1.63, 2.37]]);
});

test("quiet time before the first word and after the last is never a pause", async () => {
  // Four silent seconds at each end, and every detector sure of it.
  const words = [word("Hello.", 4, 5), word("Bye.", 7, 8)];
  const { pauses, held, calls } = await run(words, { seconds: 12 });
  assert.deepEqual(pauses, [[5.13, 6.87]], "only the pause between the words");
  assert.equal(held, 0, "the ends are not counted as held back either");
  assert.deepEqual(calls.laughter, [[5, 7]], "nothing looked at the ends");
  // An um at either end goes without the quiet beside it.
  const ums = await run([word("Um,", 4, 4.4), word("hello", 4.6, 5), word("uh", 5.2, 5.6)], { seconds: 10, hum: [[4, 4.4], [5.2, 5.6]] });
  assert.deepEqual([ums.fillers.length, ums.pauses.length], [2, 0]);
  near(ums.fillers[0].start, 4);
  near(ums.fillers[1].end, 5.6);
});

test("a long pause before a hesitation leaves more room at the hesitation", async () => {
  assert.deepEqual((await run(pair(1, "maybe", "um"))).pauses, [[1.6, 2.34]]);
  assert.deepEqual((await run(pair(1.2, "maybe", "um"))).pauses, [[1.63, 2.57]]);
});

test("short pauses are cut only after a sentence break or a joining word", async () => {
  assert.deepEqual((await run(pair(0.56, "done."))).pauses, [[1.58, 1.98]]);
  assert.deepEqual((await run(pair(0.56, "and"))).pauses, [[1.58, 1.98]]);
  assert.deepEqual((await run(pair(0.56, "maybe"))).pauses, []);
  assert.deepEqual((await run(pair(0.56, "um."))).pauses.length, 0);
  const tight = await run(pair(0.53, "done."));
  assert.deepEqual(tight.pauses, []);
  assert.equal(tight.calls.voice, 0);
});

test("a gap of exactly 0.54 seconds counts despite floating point", async () => {
  const words = [word("done.", 1, 1.1), word("Next", 1.64, 2)];
  assert.ok(words[1].start - words[0].end < 0.54);
  const { pauses, calls } = await run(words);
  assert.equal(calls.voice, 1);
  assert.deepEqual(pauses, [[1.17, 1.57]]);
});

test("a short gap beside a quiet word needs more room, because its end is timed early", async () => {
  const cuts = async (gap, before, after) => {
    const words = pair(gap, "Sorry.", "The");
    const pcm = sound(4, [[1, 1.5, before], [1.5 + gap, 2 + gap, after]]);
    return (await run(words, { pcm })).pauses;
  };
  for (const gap of [0.54, 0.57, 0.61]) {
    assert.equal((await cuts(gap, 0.3, 0.3)).length, 1, "both at one level, " + gap);
    assert.deepEqual(await cuts(gap, 0.1, 0.3), [], "quiet word first, " + gap);
    assert.deepEqual(await cuts(gap, 0.3, 0.1), [], "quiet word second, " + gap);
  }
  assert.deepEqual(await cuts(0.64, 0.1, 0.3), [[1.6, 2.04]], "a clear pause is still cut");
  assert.deepEqual(await cuts(1, 0.1, 0.3), [[1.63, 2.37]]);
});

test("quiet interior cuts the middle 400 ms of a gap with no break before it", async () => {
  const [[start, end]] = (await run(pair(0.66))).pauses;
  near(start, 1.63, 0.011);
  near(end - start, 0.4, 0.001);
  assert.deepEqual((await run(pair(0.59))).pauses, [], "shorter than 0.6 seconds");
});

test("quiet interior moves away from sound and never touches either word", async () => {
  // Speech runs on after the first word, so the long rule cannot reach 450 ms.
  const words = pair(0.9);
  const tail = [[1.5, 1.8]];
  const pcm = sound(4, [[1, 1.8], [2.4, 2.9]]);
  const [[start, end]] = (await run(words, { extra: tail, pcm })).pauses;
  assert.ok(start >= 1.8, "starts after the speech, at " + start);
  assert.ok(end <= 2.3 + 1e-9, "stays 100 ms before the next word, at " + end);
  near(end - start, 0.4, 0.001);
});

test("quiet interior stops at 1.05 seconds", async () => {
  const cut = async (gap) => {
    const from = 1.5, to = from + gap;
    // Speech at both ends leaves 430 ms free: enough for 400, not for 450.
    const extra = [[from, to - 0.55], [to - 0.12, to]];
    const pcm = sound(4, [[1, to - 0.55], [to - 0.12, to + 0.5]]);
    return (await run(pair(gap), { extra, pcm })).pauses.length;
  };
  assert.equal(await cut(1.04), 1);
  assert.equal(await cut(1.08), 0);
});

test("short gaps beside numbers are left alone", async () => {
  for (const [before, after] of [["5.", "Then"], ["done.", "15"], ["7", "8"], ["room", "4B"]]) {
    for (const gap of [0.56, 0.66]) {
      assert.deepEqual((await run(pair(gap, before, after))).pauses, [], before + " " + after + " at " + gap);
    }
  }
});

test("a gap that is not much quieter than the talking stays", async () => {
  const words = pair(0.66, "done.");
  const pcm = sound(4, words.map((w) => [w.start, w.end]), 0.12);
  assert.deepEqual((await run(words, { pcm })).pauses, []);
});

test("a word the transcript missed keeps the pause", async () => {
  // Quiet in the recording, but the detectors hear a short word in the middle.
  assert.deepEqual((await run(pair(0.66, "done."), { extra: [[1.78, 1.88]] })).pauses, []);
  assert.deepEqual((await run(pair(0.66), { extra: [[1.78, 1.88]] })).pauses, []);
  // In a long gap, two of three detectors agreeing for 80 ms is enough.
  const words = pair(1.6);
  const spoken = words.map((w) => [w.start, w.end]);
  const yes = (to) => curve(4, [...spoken, [2.2, to, 0.8]]), no = curve(4, spoken);
  assert.deepEqual((await run(words, { tracks: [yes(2.28), no, yes(2.28)] })).pauses, []);
  assert.equal((await run(words, { tracks: [yes(2.27), no, yes(2.27)] })).pauses.length, 1);
  assert.equal((await run(words, { tracks: [yes(2.28), no, no] })).pauses.length, 1);
});

test("steady speech through a long gap keeps the pause", async () => {
  // Each frame alone is just under the speech line. The average is not.
  assert.deepEqual((await run(pair(1), { extra: [[1.5, 2.5, 0.6]] })).pauses, []);
});

test("speech that may fade into a pause keeps it", async () => {
  // The transcript missed a false start. Two detectors then hear silence, but
  // one stays unsure all the way to the next word.
  const cuts = async (gap, from, to, { value = 0.6, until = 1.5 + gap } = {}) => {
    const words = pair(gap, "but", "to");
    const spoken = [...words.map((w) => [w.start, w.end]), [from, to]];
    const clear = curve(4, spoken), unsure = curve(4, [[1.5, until, value], ...spoken]);
    const pcm = sound(4, spoken);
    const results = [];
    for (const tracks of [[unsure, clear, clear], [clear, unsure, clear], [clear, clear, unsure]]) {
      results.push((await run(words, { tracks, pcm })).pauses.length);
    }
    return results;
  };
  assert.deepEqual(await cuts(1.36, 1.9, 2.2), [0, 0, 0]);
  // The quiet interior rule must not take the same sound back out.
  assert.deepEqual(await cuts(1, 1.55, 1.8), [0, 0, 0]);
  // Any one of these missing, and the pause is cut as before.
  assert.deepEqual(await cuts(1.36, 1.9, 2.2, { value: 0.45 }), [1, 1, 1], "no detector is unsure enough");
  assert.deepEqual(await cuts(1.36, 1.9, 2.2, { until: 2.5 }), [1, 1, 1], "the detector settles during the pause");
  assert.deepEqual(await cuts(1.36, 1.9, 2.05), [1, 1, 1], "only a short sound");
  assert.deepEqual(await cuts(1.36, 2.6, 2.86), [1, 1, 1], "the speech comes after the cut");
});

test("a protected false start still warns a nearby hesitation about overlapping voices", async () => {
  const words = [word("but", 1, 1.5), word("um", 2.86, 3.2)];
  const spoken = [[1, 1.5], [1.9, 2.2], [2.86, 3.2]];
  const clear = curve(4, spoken), unsure = curve(4, [[1.5, 2.86, 0.6], ...spoken]);
  const options = { tracks: [clear, unsure, clear], pcm: sound(4, spoken), hum: [[2.86, 3.2]] };
  const free = await run(words, options);
  assert.equal(free.fillers.length, 1);
  assert.deepEqual(free.pauses, []);
  const guarded = await run(words, { ...options, overlap: (start) => start < 2.5 });
  assert.equal(guarded.fillers.length, 0);
  assert.deepEqual(guarded.pauses, []);
});

test("laughter keeps the pause, checked over the whole gap", async () => {
  for (const gap of [0.56, 0.66, 1]) {
    const { pauses, held, calls } = await run(pair(gap, gap === 0.56 ? "done." : "maybe"), { laughter: () => true });
    assert.deepEqual(pauses, []);
    assert.equal(held, 0);
    assert.deepEqual(calls.laughter, [[1.5, 1.5 + gap]]);
    assert.deepEqual(calls.overlap, []);
  }
});

test("overlapping voices hold back the cut and any cut beside it", async () => {
  const words = [word("so", 0.5, 0.9), word("um", 1, 1.4), word("later", 2.4, 2.9), word("done.", 4, 4.5), word("Next", 5.5, 6)];
  const options = { seconds: 7, hum: [[1, 1.46]], extra: [[1, 1.46]] };
  const free = await run(words, options);
  assert.deepEqual([free.fillers.length, free.pauses.length, free.held], [1, 3, 0]);
  near(free.pauses[0][0] - free.fillers[0].end, 0.06, 0.03);
  // Only the hesitation overlaps. The pause right after it waits too.
  const guarded = await run(words, { ...options, overlap: (start) => start < 1.2 });
  assert.equal(guarded.fillers.length, 0);
  assert.equal(guarded.held, 2);
  assert.deepEqual(guarded.pauses, free.pauses.slice(1), "far cuts are unaffected");
  assert.equal(guarded.pieces.find((p) => p.text === "um").filler, undefined);
});

test("hesitations are marked at the edges of their sound", async () => {
  const words = [word("I", 0.5, 0.9), word("um,", 1.1, 1.4), word("agree", 1.7, 2.1)];
  const { pieces, fillers, held, calls } = await run(words, { hum: [[1.05, 1.48]] });
  assert.equal(held, 0);
  assert.equal(pieces.length, 3);
  assert.deepEqual(calls.acoustic, [[words[1]]]);
  assert.equal(fillers[0].text, "um,");
  near(fillers[0].start, 1.05);
  near(fillers[0].end, 1.48);
  assert.deepEqual(words[1], word("um,", 1.1, 1.4), "the transcript is not changed");
});

test("each supported hesitation is marked, and real words never are", async () => {
  const around = (text, after = "agree") => [word("I", 0.5, 0.9), word(text, 1.1, 1.4), word(after, 1.7, 2.1)];
  for (const text of ["uh", "Uhh,", "um", "ummm...", "ah", "erm", "uhm."]) {
    assert.equal((await run(around(text), { hum: [[1.1, 1.4]] })).fillers.length, 1, text);
  }
  for (const text of ["like", "umbrella", "a", "her", "hmm", "mm-hmm", "uh-huh", "well,", "ahead", "err on", "error", "hum", "human", "I"]) {
    const { fillers, calls } = await run(around(text), { hum: [[1.1, 1.4]] });
    assert.equal(fillers.length, 0, text);
    assert.equal(calls.acoustic.length, 0, text);
  }
});

test("replies and drawn-out sounds are kept", async () => {
  const reply = [word("Uh", 1, 1.3), word("huh.", 1.35, 1.7)];
  assert.equal((await run(reply, { hum: [[1, 1.3]] })).fillers.length, 0);
  const long = [word("so", 0.5, 0.9), word("ahhh", 1, 1.96), word("right", 2.1, 2.5)];
  assert.equal((await run(long, { hum: [[1, 1.96]] })).fillers.length, 0);
});

test("an \"ah\" the sound does not support is kept, and a faint uh or um is still marked", async () => {
  const around = (text) => [word("Look.", 0.5, 0.9), word(text, 1.1, 1.4), word("Snow", 1.7, 2.1)];
  for (const text of ["Ah!", "ah", "Ahh,"]) {
    // Nothing at all, a weak hint, and a hesitation that belongs to another moment.
    for (const hum of [[], [[1.1, 1.4, 0.3]], [[2.5, 2.9]]]) {
      const words = around(text), { pieces, fillers, held } = await run(words, { hum });
      assert.equal(fillers.length, 0, text);
      assert.equal(held, 0);
      assert.deepEqual(pieces, words, "the word stays, to delete by hand");
    }
    assert.equal((await run(around(text), { hum: [[1.15, 1.35]] })).fillers.length, 1, text + " with a hesitation in the sound");
  }
  // The sound was timed just before the word, as for any other hesitation.
  const late = [word("I", 0.3, 0.8), word("ah", 1.5, 1.6), word("agree", 1.9, 2.3)];
  assert.equal((await run(late, { hum: [[1.2, 1.46]], extra: [[1.2, 1.46]] })).fillers.length, 1);
  for (const text of ["uh,", "Um"]) assert.equal((await run(around(text), { hum: [[1.1, 1.4, 0.14]] })).fillers.length, 1, text);
});

test("a hesitation never takes in the words beside it", async () => {
  const words = [word("I", 0.5, 1.09), word("um", 1.1, 1.4), word("agree", 1.41, 2.1)];
  const { fillers } = await run(words, { hum: [[0.9, 1.9]] });
  assert.ok(fillers[0].start >= 1.078 && fillers[0].end <= 1.42, JSON.stringify(fillers[0]));
});

test("a hesitation timed too long stops where its sound does", async () => {
  // The timing took in the start of the next word. The hum itself ends at 1.3.
  const words = [word("I", 0.5, 0.9), word("um", 1.1, 1.55), word("agree", 1.56, 2.1)];
  const { fillers } = await run(words, { hum: [[1.1, 1.3]] });
  near(fillers[0].end, 1.3);
});

test("a hesitation timed too late moves back only into free space", async () => {
  const late = (before) => [word("I", 0.3, before), word("um", 1.5, 1.6), word("agree", 1.9, 2.3)];
  // The voice detectors hear the hum too, so the gap before it is not a pause.
  const options = { hum: [[1.2, 1.46]], extra: [[1.2, 1.46]] };
  const free = await run(late(0.8), options);
  near(free.fillers[0].start, 1.2);
  near(free.fillers[0].end, 1.46);
  const taken = await run(late(1.18), options);
  assert.ok(taken.fillers[0].start > 1.4, "stayed at " + taken.fillers[0].start);
});

test("a pause after a hesitation keeps 60 ms, or is skipped when too little is left", async () => {
  const after = (next) => [word("so", 0.5, 0.9), word("um", 1, 1.3), word("agree", next, next + 0.5)];
  const roomy = await run(after(2.4), { hum: [[1, 1.6]], pcm: sound(4, [[0.5, 0.9], [1, 1.6], [2.4, 2.9]]) });
  assert.equal(roomy.fillers.length, 1);
  assert.equal(roomy.pauses.length, 1);
  assert.ok(roomy.pauses[0][0] - roomy.fillers[0].end >= 0.06 - 1e-9);
  const small = await run(after(2.02), { hum: [[1, 1.6]], pcm: sound(4, [[0.5, 0.9], [1, 1.6], [2.02, 2.5]]) });
  assert.equal(small.fillers.length, 1);
  assert.deepEqual(small.pauses, []);
  assert.equal(small.held, 0);
});

test("pieces come back in order without overlapping, and progress only rises", async () => {
  const words = [word("so", 0.5, 0.9), word("um", 1.9, 2.2), word("we", 3.2, 3.6), word("go.", 3.7, 4), word("Now", 4.6, 5)];
  const { pieces, fillers, pauses, calls } = await run(words, { seconds: 6, hum: [[1.9, 2.2]] });
  assert.equal(fillers.length, 1);
  assert.equal(pauses.length, 3);
  for (let i = 1; i < pieces.length; i++) assert.ok(pieces[i].start >= pieces[i - 1].end - 0.012);
  assert.deepEqual(pieces.filter((p) => !p.pause).map((p) => p.text), words.map((w) => w.text));
  assert.deepEqual(calls.progress, [...calls.progress].sort((a, b) => a - b));
  assert.ok(calls.progress.every((f) => f >= 0 && f <= 1));
});

test("cancelling a model call rejects instead of returning partial cuts", async () => {
  const stop = () => { throw new DOMException("stopped", "AbortError"); };
  await assert.rejects(run(pair(1), { laughter: stop }), { name: "AbortError" });
  await assert.rejects(run(pair(1), { overlap: stop }), { name: "AbortError" });
});
