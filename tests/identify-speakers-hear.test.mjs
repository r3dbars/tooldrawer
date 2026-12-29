// Add the words: each detected turn is heard on its own, so every word stays with its speaker
// through renames, merges and moved turns. Checked in the text that gets saved.
import test from "node:test";
import assert from "node:assert/strict";
import {
  applySpeakerEdits, attachToCorrected, formatSpeakersJson, formatSpeakersSrt, formatSpeakersTxt, formatSpeakersVtt,
} from "../src/tools/identify-speakers/core.js";
import { hearTurns, shareSound } from "../src/tools/identify-speakers/words.js";
import { sameName, withSomeoneElse } from "../src/tools/identify-speakers/turns.js";

const RATE = 16000;
const turn = (id, speaker, start, end) => ({
  id: `turn_${id}`, speakerId: `speaker_${speaker}`, speaker: `Speaker ${speaker}`, start, end, durationSec: end - start, overlap: false,
});
const recording = (durationSec, ...turns) => ({
  durationSec,
  transcriptAligned: false,
  speakers: [...new Set(turns.map((t) => t.speakerId))].map((id, i) => ({ id, label: `Speaker ${id.slice(8)}`, color: ["#0072B2", "#E69F00", "#009E73"][i] })),
  turns,
});
// Loud where somebody talks, and the sample itself says which second it came from.
const sound = (seconds, value = () => 0.3) => Float32Array.from({ length: seconds * RATE }, (_, i) => value(i / RATE) * (i % 2 ? 1 : -1));
const noEdits = () => ({ renames: {}, merges: {}, turnOverrides: {} });
const attach = (result, edits, lines) => {
  const { turnOverrides, ...rows } = attachToCorrected({ detected: result, shown: result }, edits, lines);
  return applySpeakerEdits(rows.shown, { ...edits, turnOverrides });
};
const said = (result) => result.turns.map((t) => [t.speaker, t.text || ""]);

test("no moment is heard twice, and every turn long enough to hold a word gets its sound", () => {
  const pcm = sound(20, (at) => (at > 5.4 && at < 5.6 ? 0.001 : 0.3));
  const spans = shareSound([turn(1, 1, 0.5, 6), turn(2, 2, 5, 9), turn(3, 1, 10, 18), turn(4, 2, 12, 14)], pcm);
  assert.deepEqual(spans.map((s) => s.turn), [0, 1, 2, 3, 2]);
  for (let i = 1; i < spans.length; i++) assert.ok(spans[i].from >= spans[i - 1].to - 1e-9, "stretches never overlap");
  assert.ok(spans[0].to > 5.35 && spans[0].to < 5.65, "two voices change over at the quiet moment");
  assert.deepEqual([spans[3].start, spans[3].end], [12, 14], "a turn inside another has its own stretch");
});

test("a short sound over somebody else leaves their sentence whole and keeps its own row", async () => {
  const result = recording(8, turn(1, 1, 0, 6), turn(2, 2, 3, 3.4));
  const lines = await hearTurns(sound(8), result.turns, async () => ({ text: "The gate opens at noon." }));
  assert.deepEqual(said(attach(result, noEdits(), lines)), [["Speaker 1", "The gate opens at noon."], ["Speaker 2", ""]]);
});

test("words follow renames, merges and moved turns into every saved file", async () => {
  const result = recording(12, turn(1, 1, 0, 3), turn(2, 2, 3.2, 6), turn(3, 1, 6.2, 9), turn(4, 3, 9.2, 12));
  const phrases = ["First words.", "Second words.", "Third words.", "Fourth words."];
  let at = 0;
  const lines = await hearTurns(sound(12), result.turns, async () => ({ text: phrases[at++] }));
  const edits = { renames: { speaker_1: "Mara", speaker_2: "Theo" }, merges: { speaker_3: "speaker_1" }, turnOverrides: { turn_3: "speaker_2" } };
  const labeled = attach(result, edits, lines);
  const expected = [["Mara", "First words."], ["Theo", "Second words."], ["Theo", "Third words."], ["Mara", "Fourth words."]];
  assert.deepEqual(JSON.parse(formatSpeakersJson(labeled)).turns.map((t) => [t.speaker, t.text]), expected);
  for (const [name, text] of expected) {
    assert.ok(formatSpeakersTxt(labeled).includes(`${name}: ${text}`));
    assert.ok(formatSpeakersSrt(labeled).includes(`${name}: ${text}`));
    assert.ok(formatSpeakersVtt(labeled).includes(`<v ${name}>${text}`));
  }
});

test("words stay with a speaker added by hand", async () => {
  const result = recording(9, turn(1, 1, 0, 3), turn(2, 1, 3.5, 6), turn(3, 1, 6.5, 9));
  const edits = noEdits();
  const added = withSomeoneElse({ detected: result, shown: result }, edits, result.speakers);
  assert.equal(added.id, "speaker_2");
  edits.turnOverrides.turn_2 = added.id;
  let at = 0;
  const lines = await hearTurns(sound(9), result.turns, async () => ({ text: ["One.", "Two.", "Three."][at++] }));
  const { turnOverrides, ...rows } = attachToCorrected(added.rows, edits, lines);
  const labeled = applySpeakerEdits(rows.shown, { ...edits, turnOverrides });
  assert.deepEqual(said(labeled), [["Speaker 1", "One."], ["Speaker 2", "Two."], ["Speaker 1", "Three."]]);
  assert.equal(labeled.speakers[1].color, added.rows.shown.speakers[1].color);
});

test("a long turn is heard in short pieces, with a subtitle for each", async () => {
  const result = recording(60, turn(1, 1, 0, 60));
  const lengths = [];
  const lines = await hearTurns(sound(60), result.turns, async (pcm) => {
    lengths.push(pcm.length / RATE);
    return { text: `Part ${lengths.length}.` };
  });
  assert.ok(lengths.length >= 5);
  assert.ok(Math.max(...lengths) <= 12.5, "no piece runs past the cut length");
  assert.ok(Math.abs(lengths.reduce((a, b) => a + b) - 60) < 0.01, "nothing is left out");
  const labeled = attach(result, noEdits(), lines);
  assert.equal(labeled.turns.length, 1);
  assert.equal(formatSpeakersSrt(labeled).match(/-->/g).length, lengths.length);
});

test("a second try carries on where the first one stopped", async () => {
  const { turns } = recording(9, turn(1, 1, 0, 3), turn(2, 2, 3.5, 6), turn(3, 1, 6.5, 9));
  const heard = new Map();
  let calls = 0;
  await assert.rejects(hearTurns(sound(9), turns, async () => {
    if (++calls === 3) throw new Error("Connection lost");
    return { text: "Kept." };
  }, { heard }), /Connection lost/);
  calls = 0;
  const lines = await hearTurns(sound(9), turns, async () => (calls++, { text: "New." }), { heard });
  assert.equal(calls, 1);
  assert.deepEqual(lines.map((l) => l.text), ["Kept.", "Kept.", "New."]);
});

test("Cancel stops between pieces, and a recording without words gives none", async () => {
  const { turns } = recording(9, turn(1, 1, 0, 3), turn(2, 2, 3.5, 6));
  const job = new AbortController();
  let calls = 0;
  await assert.rejects(hearTurns(sound(9), turns, async () => { calls++; job.abort(); return { text: "x" }; }, { signal: job.signal }), { name: "AbortError" });
  assert.equal(calls, 1);
  assert.deepEqual(await hearTurns(sound(9), turns, async () => ({ text: " " })), []);
});

test("someone else takes the next free number and colour, and an unused one is taken again", () => {
  const result = recording(9, turn(1, 1, 0, 3), turn(2, 2, 3.5, 6));
  const rows = { detected: result, shown: result };
  const one = withSomeoneElse(rows, noEdits(), result.speakers);
  assert.equal(one.id, "speaker_3");
  assert.equal(rows.shown.speakers.length, 2, "Undo needs the old rows untouched");
  const colors = one.rows.shown.speakers.map((s) => s.color);
  assert.equal(new Set(colors).size, 3);
  assert.equal(withSomeoneElse(one.rows, noEdits(), result.speakers).id, "speaker_3", "nobody has a turn from it now");
  assert.equal(withSomeoneElse(one.rows, { renames: { speaker_3: "Theo" }, merges: {} }, result.speakers).id, "speaker_4", "its old name stays behind");
  assert.equal(withSomeoneElse(rows, noEdits(), [{ id: "speaker_1", label: "Speaker 3" }]).id, "speaker_4", "a typed name is not repeated");
});

test("two names match without capitals and outer spaces", () => {
  const people = (...labels) => labels.map((label, i) => ({ id: `speaker_${i + 1}`, label }));
  assert.deepEqual(sameName(people("Mara", "Theo", " mara ")).map((s) => s.id), ["speaker_1", "speaker_3"]);
  assert.deepEqual(sameName(people("Mara", "Mara E", "Theo")), []);
});
