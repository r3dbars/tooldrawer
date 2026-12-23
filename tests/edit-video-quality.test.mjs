// Edit Video's quality metrics (scripts/bench/tasks/edit-video-refs.mjs), checked offline with
// made-up sound lengths. The benchmark that speaks the scripts and runs the models is
// `npm run bench:models -- --run edit-video`; it needs Chrome and about 580 MB of downloads.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { soundsOf, placeSounds, idealKept, cutsOf, joinKept, findPhrase, editScores, wordScores, keptText, keptErrors,
  editVideoQuality, SHORT_PAUSE } from "../scripts/bench/tasks/edit-video-refs.mjs";
import { TOOL_METRICS, SHIPPED } from "../scripts/bench/tool-metrics.mjs";
import { benchScores } from "../scripts/bench/scores.mjs";
import { formatScorecard } from "../scripts/bench/scorecard.mjs";
import { validateScore } from "../scripts/loop/contracts.mjs";
import { precisePieces } from "../src/tools/edit-video/cuts.js";
import { createEdits } from "../src/tools/edit-video/edits.js";

const read = (f) => readFileSync(new URL("../" + f, import.meta.url), "utf8");
const { cases } = JSON.parse(read("scripts/bench/references/edit-video.json"));
const near = (a, b, slack = 1e-6) => assert.ok(Math.abs(a - b) <= slack, `${a} is not within ${slack} of ${b}`);

// A stand-in for the spoken lengths: 0.35 s for a hesitation, 60 ms a letter otherwise.
const truthOf = (test) => placeSounds(test, soundsOf(test.script).map((s) => (s.kind === "um" ? 0.35 : 0.06 * s.text.length)));
const [clean, pair, alone] = cases.map(truthOf);

// What a perfect analysis returns: every word at an even share of its line, each hesitation and
// long pause marked. `change` edits the list to make a mistake.
function analysis(truth, change = (p) => p) {
  const pieces = truth.events.flatMap((e) => {
    const words = e.text.split(" "), step = (e.end - e.start) / words.length;
    return words.map((text, i) => ({ text, start: e.start + i * step, end: e.start + (i + 1) * step, ...(e.kind === "um" && !e.together && { filler: true }) }));
  });
  for (const p of truth.pauses) pieces.push({ text: "", pause: true, start: p.start + 0.13, end: p.end - 0.13 });
  return change(pieces.sort((a, b) => a.start - b.start));
}
// The panel's own edits on those pieces.
function press(truth, found) {
  const pieces = precisePieces(found, truth.length);
  const edit = (act) => { const e = createEdits(pieces.map((p) => ({ ...p })), truth.length); act(e); return e.kept; };
  const drop = truth.events.find((e) => e.drop), range = drop && findPhrase(pieces, truth.events, drop);
  return { fillers: edit((e) => e.removeFillers()), pauses: edit((e) => e.shortenPauses()),
    both: edit((e) => { e.removeFillers(); e.shortenPauses(); }), ...(drop && { phrase: range && edit((e) => e.cut(...range)) }) };
}
const scoreOf = (truth, change) => { const found = analysis(truth, change); return { ...editScores(truth, press(truth, found)), ...wordScores(truth, found) }; };

test("the scripts repeat for their seed and place every sound where the truth says", () => {
  assert.deepEqual(truthOf(cases[0]), clean);
  assert.notDeepEqual(truthOf({ ...cases[0], seed: 1 }).events, clean.events);
  assert.equal(new Set(cases.map((c) => c.seed)).size, cases.length);
  for (const [i, truth] of [clean, pair, alone].entries()) {
    const { script, voices } = cases[i];
    assert.equal(truth.events.length, soundsOf(script).length);
    assert.ok(truth.events.every((e) => e.voice < voices.length && e.start >= 0.4 && e.end < truth.length));
    // Only sounds that are meant to overlap do.
    const order = truth.events.filter((e) => !e.together);
    order.slice(1).forEach((e, k) => assert.ok(e.start > order[k].end, e.text));
    for (const p of truth.pauses) assert.ok(truth.events.every((e) => e.end <= p.start + 1e-9 || e.start >= p.end - 1e-9), "a pause holds no sound");
  }
  assert.ok(clean.pauses.length && clean.events.some((e) => e.drop) && !alone.pauses.length);
});

test("a perfect edit scores full marks and an untouched video scores none", () => {
  for (const truth of [clean, pair]) {
    const s = scoreOf(truth);
    assert.deepEqual([s.fillerRecall, s.pauseRecall, s.falseCuts, s.squeezed], [1, 1, 0, 0]);
    near(s.speechCutMs, 0);
    near(s.fillerLeftMs, 0);
    near(s.phraseRemoved, 1);
    near(s.phraseSpillMs, 0);
    assert.equal(s.wer, 0);
    near(s.edgeMs, 0);
    const whole = [[0, truth.length]];
    const idle = editScores(truth, { fillers: whole, pauses: whole, both: whole, phrase: null });
    assert.deepEqual([idle.fillerRecall, idle.pauseRecall, idle.phraseRemoved, idle.falseCuts, idle.speechCutMs], [0, 0, 0, 0, 0]);
  }
});

test("each kind of mistake moves its own score", () => {
  const isFiller = (p) => p.filler, missed = scoreOf(clean, (list) => list.map((p, i) => (i === list.findIndex(isFiller) ? { ...p, filler: false } : p)));
  assert.equal(missed.fillerRecall, 0.5);
  assert.equal(missed.falseCuts, 0);
  // Cutting 100 ms late leaves some of the sound behind and takes 0 to 100 ms of the next line.
  const late = scoreOf(clean, (list) => list.map((p) => (isFiller(p) ? { ...p, start: p.start + 0.1, end: p.end + 0.1 } : p)));
  assert.equal(late.fillerRecall, 0, "less than 80% of each hesitation is gone");
  near(late.fillerLeftMs, 100);
  const deep = scoreOf(clean, (list) => list.map((p) => (isFiller(p) ? { ...p, end: p.end + 0.4 } : p)));
  assert.equal(deep.fillerRecall, 1);
  assert.ok(deep.speechCutMs > 250, "speech after the hesitation was cut: " + deep.speechCutMs);
  // A real word taken for a hesitation is a false cut and lost speech.
  const wrong = scoreOf(clean, (list) => list.map((p) => (p.text === "beans." ? { ...p, filler: true } : p)));
  assert.equal(wrong.falseCuts, 1);
  assert.ok(wrong.speechCutMs > 100);
  const timid = scoreOf(clean, (list) => list.map((p) => (p.pause ? { ...p, end: p.start + 0.45 } : p)));
  assert.equal(timid.pauseRecall, 0, "more than " + SHORT_PAUSE + " s is left");
  const greedy = scoreOf(clean, (list) => list.map((p) => (p.pause ? { ...p, start: p.start - 0.1, end: p.end + 0.1 } : p)));
  assert.deepEqual([greedy.pauseRecall, greedy.squeezed], [1, 2]);
});

test("the leave-alone recording gives credit only for restraint", () => {
  const calm = scoreOf(alone);
  assert.deepEqual([calm.fillerRecall, calm.pauseRecall, calm.falseCuts, calm.speechCutMs, calm.wer], [null, null, 0, 0, null]);
  // Taking out a hesitation under somebody else's sentence cuts that sentence.
  const under = scoreOf(alone, (list) => list.map((p) => (p.text === "Um," ? { ...p, filler: true } : p)));
  assert.equal(under.falseCuts, 1);
  assert.ok(under.speechCutMs > 300);
  // So does closing the gap around a quiet word nobody transcribed.
  const aside = alone.events.find((e) => e.quiet);
  const quiet = scoreOf(alone, (list) => [...list.filter((p) => p.text !== "Sorry."), { text: "", pause: true, start: aside.start - 0.3, end: aside.end + 0.3 }]
    .sort((a, b) => a.start - b.start));
  assert.equal(quiet.falseCuts, 1);
  near(quiet.speechCutMs, 1000 * (aside.end - aside.start), 1e-6);
});

test("words are scored against the script, and uh and um count as the same sound", () => {
  assert.equal(scoreOf(clean, (list) => list.map((p) => (p.text === "Uh," ? { ...p, text: "Um" } : p))).wer, 0);
  const lost = scoreOf(clean, (list) => list.filter((p) => p.text !== "beans."));
  assert.ok(lost.wer > 0 && lost.edgeMs > 0, "a lost last word leaves its line without an edge");
  const shifted = scoreOf(clean, (list) => list.map((p) => ({ ...p, start: p.start + 0.05, end: p.end + 0.05 })));
  near(shifted.edgeMs, 50, 1e-6);
  // A phrase that was not read cannot be deleted by its words.
  const drop = clean.events.find((e) => e.drop), words = new Set(drop.text.split(" "));
  assert.equal(scoreOf(clean, (list) => list.filter((p) => !words.has(p.text) || p.start < drop.start || p.start > drop.end)).phraseRemoved, 0);
});

test("the finished sound is judged by what is left in it", () => {
  const kept = idealKept(clean), cuts = cutsOf(kept, clean.length);
  assert.equal(cuts.length, clean.pauses.length + clean.events.filter((e) => e.kind === "um").length);
  assert.deepEqual(cutsOf([], 3), [[0, 3]]);
  const joined = joinKept(Float32Array.from({ length: 100 }, (_, i) => i), [[0, 0.1], [0.5, 0.6]], 100);
  assert.deepEqual([...joined], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59]);
  assert.equal(keptErrors(clean, keptText(clean)), 0);
  assert.ok(keptErrors(clean, "Um, " + keptText(clean)) > 0, "a hesitation still heard is an error");
  assert.equal(keptErrors(alone, "anything"), null);
});

const row = (scores) => ({ task: "edit-video", id: SHIPPED["edit-video"], firstMs: 1, medianMs: 1, coldBytes: 1, deltaMiB: 1, scores });
const result = (test, truth, change) => ({ name: test.name, seed: test.seed, ...scoreOf(truth, change), keptWer: 0, idealWer: 0 });

test("scores become records with seeds, and every gate can both pass and fail", () => {
  const good = [clean, pair, alone].map((truth, i) => result(cases[i], truth));
  const records = benchScores(row(good), { git: { commit: "abcdef0", dirty: false } });
  records.forEach(validateScore);
  assert.ok(records.every((r) => r.tool === "edit-video" && r.check === "bench.edit-video"));
  assert.equal(records.find((r) => r.metric === "filler_recall.clean").seed, cases[0].seed);
  assert.ok(!records.some((r) => r.metric === "filler_recall.leave-alone"), "nothing to find is not a score");
  const gates = Object.keys(TOOL_METRICS["edit-video"].thresholds["edit-video"]);
  assert.ok(gates.length >= 5);
  for (const metric of gates) assert.equal(records.find((r) => r.metric === metric)?.verdict, "pass", metric);
  // An analysis that marks every word as a hesitation and finds no pause fails the gates.
  const reckless = (list) => list.filter((p) => !p.pause).map((p) => ({ ...p, filler: !p.filler }));
  const bad = benchScores(row([clean, pair, alone].map((truth, i) => ({ ...result(cases[i], truth, reckless), keptWer: 1 }))), { git: { commit: "abcdef0", dirty: false } });
  for (const metric of gates) if (!/^phrase|^transcript/.test(metric)) assert.equal(bad.find((r) => r.metric === metric)?.verdict, "fail", metric);
  assert.match(formatScorecard({ results: [row(good)] }), /Hesitations and pauses found clean 100% and 100% \(0 false cuts/);
  assert.deepEqual(editVideoQuality([]), []);
});

test("the benchmark runs the panel's own analysis and edits", () => {
  // analyze.js, cuts.js and edits.js: metric-bar.mjs SHARED cites this file for them.
  const panel = read("src/tools/edit-video.js"), bench = read("scripts/bench/tasks/edit-video.mjs"), run = read("scripts/bench/run.mjs");
  for (const name of ["analyze", "cuts", "edits"]) {
    assert.ok(panel.includes(`"./edit-video/${name}.js"`), "the panel uses " + name);
    assert.ok(bench.includes(`from "/edit-video/${name}.js"`), "the benchmark uses " + name);
    assert.ok(run.includes(`"src/tools/edit-video/${name}.js"`), "run.mjs serves " + name);
  }
  assert.match(panel, /precisePieces\(found, length, pcm\)/);
  assert.match(panel, /edits\.removeFillers\(\)/);
  assert.match(panel, /edits\.shortenPauses\(\)/);
  assert.match(read("src/tools/edit-video/analyze.js"), /\/edit-video-runtime\/worker\.js/);
  // A default run must not start the large download.
  assert.match(run, /const BY_NAME = \{[^}]*"edit-video"/);
  assert.match(run, /const BY_NAME = \{[^}]*"add-captions"/);
});
