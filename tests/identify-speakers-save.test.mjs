// Identify Speakers unsaved-edit protection across browser saves, host saves
// (declined, cancelled/unconfirmed, failed, timed out, unsupported, rejected,
// unresolved), Undo-after-save, Attach-transcript, formatting failures, Send
// to chat resilience, and late completions after newer edits, tool switch, or
// disposal.
import test from "node:test";
import assert from "node:assert/strict";
import {
  audioClip,
  fake,
  installHost,
  installIdentifySpeakersHooks,
  openHarness,
  settle,
  until,
} from "./fixtures/telemetry/identify-speakers-harness.mjs";

installIdentifySpeakersHooks();

const { setHostSave } = await import("../src/tools/controls.js");
const { checkReports } = await import("./reports.mjs");

async function attach(h, file) {
  const input = h.container.querySelector(".is-toolbar-actions input");
  input.files = [file];
  await input.onchange();
}

test("identify-speakers save and unsaved-edit protection", async (suite) => {
  checkReports(suite, "identify-speakers");

  await suite.test("undoing a rename preserves the previous reassignment until the next Undo", async t => {
    const h = await openHarness(t);
    await h.load("dialogue.wav");
    h.reassignFirstTurn("speaker_2");
    h.renameFirst("Host");
    const undo = h.findBtn("Undo");
    assert.equal(undo.hidden, false);
    assert.equal(undo.attributes["aria-label"], "Undo last rename");
    undo.click();
    assert.equal(h.container.querySelector(".is-chip-name").value, "Speaker 1");
    assert.equal(h.container.querySelector(".is-turn").dataset.speakerId, "speaker_2");
    assert.equal(undo.attributes["aria-label"], "Undo last reassignment");
    h.assertProtected("reassignment remains unsaved after undoing the rename");
    undo.click();
    assert.equal(h.container.querySelector(".is-turn").dataset.speakerId, "speaker_1");
    assert.equal(undo.hidden, true);
    h.assertNotProtected("both edits were undone");
  });

  await suite.test("a last line that ends just after the recording is kept, and ends with it", async t => {
    const { timingIssue, endInside } = await import("../src/tools/identify-speakers/view.js");
    const line = end => [{ start: 8, end, text: "Bye." }];
    for (const end of [12, 12.005, 12.5]) {
      assert.equal(timingIssue(line(end), 12), "");
      assert.equal(endInside(line(end), 12)[0].end, 12);
    }
    assert.equal(endInside(line(11), 12)[0].end, 11);
    assert.match(timingIssue(line(12.6), 12), /past the end/);
    assert.match(timingIssue([{ start: 12, end: 12.2, text: "Bye." }], 12), /past the end/);
  });

  await suite.test("out-of-range timestamps keep the detected turns, transcript and unsaved corrections", async t => {
    const h = await openHarness(t);
    const cue = (start, end, text) => new File([JSON.stringify({ chunks: [{ timestamp: [start, end], text }] })], "words.json");
    await h.load("interview.wav", [cue(660, 690, "Unrelated cue.")]);
    assert.match(h.inlineNote().textContent, /past the end of this recording/);
    const root = h.container.querySelector(".is-root");
    assert.ok(root.firstChild === h.inlineNote(), "show the initial warning before long speaker lists");
    assert.doesNotMatch(h.container.textContent, /Unrelated cue|Transcript aligned/);
    assert.equal(h.container.querySelectorAll(".is-turn").length, 3);
    await attach(h, cue(8, 12, "A line that fits."));
    assert.match(h.container.textContent, /A line that fits/);
    h.renameFirst("Host");
    const turns = h.container.querySelector(".is-turns").textContent;
    await attach(h, cue(9, 20, "Also unrelated."));
    assert.match(h.inlineNote().textContent, /past the end of this recording/);
    assert.ok(root.firstChild !== h.inlineNote(), "subsequent warnings belong by the attachment control");
    assert.equal(h.container.querySelector(".is-turns").textContent, turns);
    assert.equal(h.container.querySelector(".is-chip-name").value, "Host");
    h.assertProtected("rejected replacement keeps the edited alignment");
    h.findBtn("Undo").click();
    assert.equal(h.container.querySelector(".is-chip-name").value, "Speaker 1");
    assert.doesNotMatch(JSON.stringify(h.entries), /Unrelated cue|Also unrelated|A line that fits/);
  });

  await suite.test("unplayable transcript lines cannot replace detected turns or an edited transcript", async t => {
    const h = await openHarness(t);
    const file = (...segments) => new File([JSON.stringify({ segments })], "lines.json");
    const valid = { start: 2, end: 4, text: "Earlier line." };
    const reversed = { start: 4, end: 3, text: "Reversed line." };
    await h.load("dialogue.wav", [file(reversed)]);
    assert.match(h.inlineNote().textContent, /end time after its start/);
    assert.doesNotMatch(h.container.textContent, /Reversed line|Transcript aligned/);
    assert.equal(h.container.querySelectorAll(".is-turn").length, 3);
    await attach(h, file(valid));
    const aligned = h.container.querySelectorAll(".is-turn");
    assert.equal(aligned.length, 2, "valid line spans two speakers");
    assert.match(aligned[0].textContent, /Earlier/);
    assert.match(aligned[1].textContent, /line\./);
    h.renameFirst("Host");
    const turns = h.container.querySelector(".is-turns").textContent;
    for (const [start, end] of [[1, 1], [-8, -3], [7, undefined], [6, 5]]) {
      await attach(h, file(valid, { start, end, text: "Broken line." }));
      assert.match(h.inlineNote().textContent, /end time after its start/);
      assert.equal(h.container.querySelector(".is-turns").textContent, turns);
      assert.equal(h.container.querySelector(".is-chip-name").value, "Host");
      h.assertProtected("rejected changes cannot discard a correction");
    }
    h.findBtn("Undo").click();
    assert.equal(h.container.querySelector(".is-chip-name").value, "Speaker 1");
  });

  await suite.test("a transcript cannot manufacture speaker turns over silence", async t => {
    const h = await openHarness(t);
    fake.runDiarizationInWorker = async () => ({ durationSec: 5, speakerCount: 0, turns: [], speakers: [], transcriptAligned: false });
    await h.load("silence.wav", [new File(["1\n00:00:00,100 --> 00:00:01,500\nA line.\n"], "words.srt")]);
    assert.match(h.container.textContent, /No speech detected/);
    assert.doesNotMatch(h.container.textContent, /Transcript aligned|A line\./);
    assert.equal(h.container.querySelector(".is-exports").hidden, true);
    assert.equal(h.findBtn("Save JSON").disabled, true);
    assert.equal(h.findBtn("Attach transcript").hidden, true);
    h.assertNotProtected("no turns or edits to lose");
  });

  const names = h => h.container.querySelectorAll(".is-chip-name").map(input => input.value);
  const badges = h => h.container.querySelectorAll(".is-turn-badge");
  const move = (h, row, value) => { const badge = badges(h)[row]; badge.value = value; badge.onchange(); };
  const saved = async (t, h, label) => {
    let blob;
    h.setObjectUrlHook(b => { blob = b; return "blob:saved"; });
    h.findBtn(label).click();
    await settle();
    return blob.text();
  };

  await suite.test("a recording becomes named turns, and every saved file holds them", async t => {
    const h = await openHarness(t);
    await h.load("dialogue.wav");
    assert.doesNotMatch(h.container.textContent, /Could not finish processing/);
    h.renameFirst("Host");
    const second = h.container.querySelectorAll(".is-chip-name")[1];
    second.value = "Guest";
    second.dispatchEvent(new Event("blur"));
    const wanted = ["Host", "Guest", "Host"];
    const { turns } = JSON.parse(await saved(t, h, "Save JSON"));
    assert.deepEqual(turns.map(({ speaker, start, end }) => [speaker, start, end]), [["Host", 0.2, 3.1], ["Guest", 3.4, 6.3], ["Host", 6.6, 9.2]]);
    for (const [label, time] of [["Save SRT", "00:00:03,400 --> 00:00:06,300"], ["Save VTT", "00:00:03.400 --> 00:00:06.300"], ["Save TXT", "0:03"]]) {
      const text = await saved(t, h, label);
      assert.deepEqual(text.match(/Host|Guest/g), wanted, label);
      assert.ok(text.includes(time), `${label} has the second turn's time: ${text}`);
    }
  });

  await suite.test("a turn can go to someone the model missed, and Undo takes them away again", async t => {
    const h = await openHarness(t);
    await h.load("dialogue.wav");
    assert.equal(badges(h)[0].options.at(-1).textContent, "Someone else");
    move(h, 0, "someone-else");
    assert.deepEqual(names(h), ["Speaker 1", "Speaker 2", "Speaker 3"]);
    assert.equal(h.container.querySelector(".is-turn").dataset.speakerId, "speaker_3");
    assert.deepEqual(JSON.parse(await saved(t, h, "Save JSON")).turns.map(turn => turn.speaker), ["Speaker 3", "Speaker 2", "Speaker 1"]);
    h.findBtn("Undo").click();
    assert.deepEqual(names(h), ["Speaker 1", "Speaker 2"]);
    move(h, 0, "someone-else");
    move(h, 0, "speaker_2");
    assert.deepEqual(names(h), ["Speaker 1", "Speaker 2"], "an added speaker without a turn goes away");
  });

  await suite.test("eight speakers leave no room for someone else", async t => {
    const h = await openHarness(t);
    const turns = Array.from({ length: 9 }, (_, i) => ({
      id: `turn_${i + 1}`, speakerId: "speaker_1", speaker: "Speaker 1", start: i, end: i + 0.9, durationSec: 0.9, overlap: false,
    }));
    fake.runDiarizationInWorker = async () => ({
      durationSec: 12, speakerCount: 1, transcriptAligned: false, turns, speakers: [{ id: "speaker_1", label: "Speaker 1", color: "#0072B2" }],
    });
    await h.load("panel.wav");
    for (let row = 1; row < 8; row++) move(h, row, "someone-else");
    assert.equal(names(h).length, 8);
    assert.ok(!badges(h)[8].options.some(option => option.value === "someone-else"));
  });

  await suite.test("two speakers with one name can be merged, and Undo splits them", async t => {
    const h = await openHarness(t);
    await h.load("dialogue.wav");
    const row = h.container.querySelector(".is-same");
    assert.equal(row.hidden, true);
    h.renameFirst(" speaker 2 ");
    t.mock.timers.tick(60);
    await settle();
    assert.equal(row.hidden, false);
    assert.equal(row.querySelector("span").textContent, "Two speakers are called speaker 2.");
    h.findBtn("Merge them").click();
    assert.equal(row.hidden, true);
    assert.deepEqual(names(h), ["speaker 2"]);
    h.findBtn("Undo").click();
    assert.equal(row.hidden, false);
    assert.deepEqual(names(h), ["speaker 2", "Speaker 2"]);
    h.findBtn("Undo").click();
    assert.equal(row.hidden, true);
  });

  await suite.test("a second tap stops the playing turn, and the stop mark follows the sound", async t => {
    const h = await openHarness(t);
    await h.load("dialogue.wav");
    const media = h.container.querySelector("audio");
    const marked = () => h.container.querySelectorAll(".is-turn").findIndex(row => row.querySelector(".is-turn-stop"));
    const play = row => h.container.querySelectorAll(".is-turn-play")[row];
    assert.equal(marked(), -1);
    play(0).click();
    media.dispatchEvent(new Event("play"));
    assert.equal(marked(), 0);
    assert.match(play(0).attributes["aria-label"], /^Stop Speaker 1/);
    media.currentTime = 4;
    media.dispatchEvent(new Event("play"));
    assert.equal(marked(), 1);
    assert.match(play(0).attributes["aria-label"], /^Play Speaker 1/);
    play(1).click();
    media.dispatchEvent(new Event("pause"));
    assert.equal(media.paused, true);
    assert.equal(marked(), -1);
    assert.match(play(1).attributes["aria-label"], /^Play Speaker 2/);
  });

  const phrases = ["The gate opens at noon.", "Bring the blue ticket.", "See you there."];
  const engineThat = run => {
    const made = [];
    fake.createEngine = (kind, options) => {
      made.push({ kind, options, cleared: 0 });
      const mine = made.at(-1);
      return { run: (...args) => run(...args), clear: () => { mine.cleared++; mine.drop?.(); } };
    };
    return made;
  };
  const longClip = () => { fake.decodeMediaTo16k = async () => new Float32Array(12 * 16000).fill(0.2); };
  const ready = async (t, h) => { await settle(); t.mock.timers.tick(60); await settle(); };

  await suite.test("Add the words puts each turn's words beside its speaker and in the saved files", async t => {
    const h = await openHarness(t);
    longClip();
    let at = 0;
    const made = engineThat(async (_pcm, onProgress) => { onProgress({ phase: "ready" }); return { text: phrases[at++] }; });
    await h.load("private-interview-42.wav");
    h.renameFirst("Mara");
    assert.equal(made.length, 0, "nothing loads before the press");
    h.findBtn("Add the words").click();
    await ready(t, h);
    assert.deepEqual(made.map(engine => [engine.kind, engine.options.tool]), [["transcribe", "identify-speakers"]]);
    assert.ok(made[0].cleared, "the model is let go");
    assert.equal(h.container.querySelector(".is-words"), null);
    assert.equal(h.findBtn("Add the words").hidden, true);
    const text = await saved(t, h, "Save TXT");
    assert.match(text, /Mara: The gate opens at noon\.[\s\S]*Speaker 2: Bring the blue ticket\.[\s\S]*Mara: See you there\./);
    assert.doesNotMatch(JSON.stringify(h.entries), /gate opens|blue ticket|Mara|private-interview/);
    h.findBtn("Undo").click();
    assert.doesNotMatch(h.container.textContent, /blue ticket/);
    assert.equal(names(h)[0], "Mara");
    assert.equal(h.findBtn("Add the words").hidden, false);
  });

  await suite.test("a failed try keeps the speakers and their edits, and the next one carries on", async t => {
    const h = await openHarness(t);
    longClip();
    await h.load("dialogue.wav");
    h.renameFirst("Mara");
    h.findBtn("Add the words").click();
    await ready(t, h);
    assert.match(h.inlineNote().textContent, /Check your connection.*Your speakers are still here/);
    let at = 0;
    engineThat(async () => {
      if (at === 1) { at++; throw new Error("ORT failed"); }
      return { text: phrases[at++ ? 1 : 0] };
    });
    h.findBtn("Add the words").click();
    await ready(t, h);
    assert.match(h.inlineNote().textContent, /model stopped.*still here/);
    assert.equal(names(h)[0], "Mara");
    assert.equal(h.container.querySelectorAll(".is-turn").length, 3);
    assert.equal(h.findBtn("Add the words").disabled, false);
    h.findBtn("Add the words").click();
    await ready(t, h);
    assert.match(h.container.textContent, /gate opens at noon.*blue ticket/s);
    assert.equal(at, 4, "the first turn was not heard again");
  });

  await suite.test("Cancel, a transcript file and Start over each stop the words being added", async t => {
    for (const how of ["cancel", "attach", "start over"]) {
      const h = await openHarness(t, { useMockTimers: how === "cancel" });
      longClip();
      const made = engineThat(() => new Promise((_done, fail) => { made.at(-1).drop = () => fail(new DOMException("Stopped", "AbortError")); }));
      await h.load("dialogue.wav");
      h.findBtn("Add the words").click();
      await settle();
      assert.equal(h.container.querySelector(".is-words .td-meter > span")?.textContent ?? "Preparing model", "Preparing model");
      if (how === "cancel") h.findBtn("Cancel", h.container.querySelector(".is-words")).click();
      if (how === "attach") await attach(h, new File(["1\n00:00:00,500 --> 00:00:02,000\nFrom a file.\n"], "words.srt"));
      if (how === "start over") h.findBtn("Start over").click();
      await settle();
      assert.ok(made[0].cleared, how);
      assert.equal(h.container.querySelector(".is-words"), null, how);
      if (how === "cancel") assert.equal(h.inlineNote().hidden, true);
      if (how === "attach") assert.match(h.container.textContent, /From a file/);
      if (how !== "start over") assert.equal(h.container.querySelectorAll(".is-chip").length > 0, true);
    }
  });

  await suite.test("legitimate browser save clears unsaved guard synchronously, updates saveNotice, and keeps telemetry private", async (t) => {
    const h = await openHarness(t, { standalone: true });
    await h.load("private-interview-42.wav");

    // Unedited view resets without prompting.
    h.assertNotProtected("no edits yet");

    // Reload, make an edit, verify guard triggers, then save in browser mode.
    await h.load("private-interview-42.wav");
    h.renameFirst("SecretSpeaker99");
    h.assertProtected("after rename before save");

    h.findBtn("Save JSON").click();
    assert.equal(h.downloads.length, 1);
    assert.equal(h.downloads[0].download, "private-interview-42-speakers.json");
    assert.equal(h.saveNotice.textContent, "Saved");

    // Legitimate browser save clears dirty immediately without waiting on microtasks.
    h.assertNotProtected("after successful browser save");

    // Verify no personal data (speaker name or filename) leaked into telemetry.
    const serialized = JSON.stringify(h.entries);
    assert.ok(!serialized.includes("SecretSpeaker99"), "renamed speaker text leaked into telemetry");
    assert.ok(!serialized.includes("private-interview-42"), "filename leaked into telemetry");
  });

  await suite.test("a transcript error clears after a rename, merge or reassignment", async (t) => {
    const h = await openHarness(t, { standalone: true });
    await h.load("note-clip.wav");
    for (const edit of [() => h.renameFirst("Host"), () => h.reassignFirstTurn(), () => h.mergeSecondIntoFirst()]) {
      const input = h.container.querySelector(".is-toolbar-actions input");
      input.files = [new File(["not a transcript"], "notes.json", { type: "application/json" })];
      await input.onchange();
      assert.notEqual(h.inlineNote().textContent, "");
      edit();
      assert.equal(h.inlineNote().textContent, "");
      assert.equal(h.inlineNote().hidden, true);
    }
  });

  await suite.test("Undo after confirmed save protects changed state; Undo back to saved or initial state is clean", async (t) => {
    const h = await openHarness(t, { standalone: true });
    await h.load("undo-clip.wav");

    // Case 1: Merge -> Undo (never saved) returns to untouched initial state (clean).
    h.mergeSecondIntoFirst();
    h.assertProtected("after merge before undo");
    h.findBtn("Undo").click();
    h.assertNotProtected("undo back to initial unsaved state is clean");

    // Case 2 (F-EVT-6a): Merge -> Save -> Undo differs from what was saved (protected).
    await h.load("undo-clip.wav");
    h.mergeSecondIntoFirst();
    h.findBtn("Save JSON").click();
    h.findBtn("Undo").click();
    h.assertProtected("after Save -> Undo, state differs from saved export");
    h.findBtn("Save JSON").click();
    h.assertNotProtected("saving after Undo clears guard");

    // Case 3: Rename -> Save -> Merge -> Undo returns to the exact saved state (clean).
    await h.load("undo-clip.wav");
    h.renameFirst("Host");
    h.findBtn("Save JSON").click();
    h.mergeSecondIntoFirst();
    h.assertProtected("merge after save is dirty");
    h.findBtn("Undo").click();
    h.assertNotProtected("undo back to exact saved rename state is clean");
  });

  await suite.test("attaching a transcript protects unsaved alignment until exported (F-EVT-6b)", async (t) => {
    const h = await openHarness(t, { standalone: true });
    await h.load("transcript-clip.wav");

    const txInput = h.container.querySelector(".is-toolbar-actions input");
    txInput.files = [
      new File(
        [JSON.stringify({ chunks: [{ timestamp: [0.2, 3.0], text: "Aligned transcript line." }] })],
        "notes.json",
        { type: "application/json" },
      ),
    ];
    await txInput.onchange();
    assert.match(h.container.textContent, /Aligned transcript line/);
    h.assertProtected("attaching a transcript without prior edits must protect unsaved alignment");

    h.findBtn("Save JSON").click();
    h.assertNotProtected("saving aligned transcript clears guard");
  });

  await suite.test("corrections stay when a transcript is attached or replaced, and Undo goes back past it", async t => {
    const h = await openHarness(t, { standalone: true });
    await h.load("corrected.wav");
    const speakers = () => h.container.querySelectorAll(".is-turn").map((row) => row.dataset.speakerId);
    const pick = (row, id) => {
      const badge = h.container.querySelectorAll(".is-turn-badge")[row];
      badge.value = id;
      badge.onchange();
    };
    const srt = (lines) => new File([lines.map(([a, b, text], i) => `${i + 1}\n00:00:0${a},000 --> 00:00:0${b},000\n${text}\n`).join("\n")], "words.srt");
    const undo = h.findBtn("Undo");
    h.renameFirst("Host");
    pick(1, "speaker_1");
    assert.deepEqual(speakers(), ["speaker_1", "speaker_1", "speaker_1"]);
    await attach(h, srt([[1, 3, "First line."], [4, 6, "Second line."], [7, 9, "Third line."]]));
    assert.match(h.container.textContent, /Second line/);
    assert.deepEqual(speakers(), ["speaker_1", "speaker_1", "speaker_1"], "the correction survives");
    assert.equal(h.container.querySelector(".is-chip-name").value, "Host");
    assert.ok(h.findBtn("Replace transcript"));
    await attach(h, srt([[1, 3, "First line."], [4, 6, "Second line, checked."]]));
    assert.deepEqual(speakers(), ["speaker_1", "speaker_1"]);

    undo.click();
    assert.match(h.container.textContent, /Third line/);
    assert.doesNotMatch(h.container.textContent, /checked/);
    assert.equal(undo.attributes["aria-label"], "Undo last transcript");
    undo.click();
    assert.doesNotMatch(h.container.textContent, /First line/);
    assert.ok(h.findBtn("Attach transcript"));
    assert.deepEqual(speakers(), ["speaker_1", "speaker_1", "speaker_1"], "Undo takes back the transcript, not the correction");
    undo.click();
    assert.deepEqual(speakers(), ["speaker_1", "speaker_2", "speaker_1"]);
    undo.click();
    assert.equal(undo.hidden, true);
    h.assertNotProtected("everything was undone");
  });

  await suite.test("closing the page asks first while a name or a correction is not saved", async t => {
    const h = await openHarness(t, { standalone: true });
    await h.load("names.wav");
    assert.equal(h.leaving(), false, "nothing to lose yet");
    const field = h.container.querySelector(".is-chip-name");
    document.activeElement = field;
    assert.equal(h.leaving(), false, "a name nobody changed");
    field.value = "Host";
    assert.equal(h.leaving(), true, "a name still being typed");
    document.activeElement = null;
    h.renameFirst("Host");
    assert.equal(h.leaving(), true, "a finished name");
    h.findBtn("Save TXT").click();
    assert.equal(h.leaving(), false, "saved");
    h.reassignFirstTurn("speaker_2");
    assert.equal(h.leaving(), true, "a correction");
    h.findBtn("Undo").click();
    assert.equal(h.leaving(), false, "undone, back to what was saved");
    h.reassignFirstTurn("speaker_2");
    h.findBtn("Start over").click();
    h.dialogBtn("Discard edits").click();
    assert.equal(h.leaving(), false, "started over on purpose");
  });

  await suite.test("the title names the recording, not the transcript that came with it", async t => {
    const h = await openHarness(t);
    const title = () => h.container.querySelector(".filename").textContent;
    const words = new File(["1\n00:00:01,000 --> 00:00:03,000\nHello.\n"], "interview.srt");
    await h.load("interview.wav", [words]);
    assert.equal(title(), "interview.wav");
    h.drawer.acceptFiles([words, audioClip("first-in-the-list.wav")]);
    h.findBtn("Discard edits")?.click();
    assert.equal(title(), "first-in-the-list.wav");
    await settle();
  });

  await suite.test("in a chat the page is not ours to hold", async t => {
    const h = await openHarness(t, { standalone: false });
    await h.load("names.wav");
    h.renameFirst("Host");
    assert.equal(h.leaving(), false);
  });

  await suite.test("an attachment that finishes after switching tools cannot replace the timeline or clear Undo", async t => {
    const h = await openHarness(t, { standalone: true });
    await h.load("interview.wav");
    h.mergeSecondIntoFirst();
    const read = Promise.withResolvers();
    const picker = h.container.querySelector(".is-toolbar-actions input");
    picker.files = [{ name: "late.srt", arrayBuffer: () => read.promise }];
    const pending = picker.onchange();
    h.drawer.onDeactivate();
    h.drawer.onActivate();
    read.resolve(new TextEncoder().encode("1\n00:00:00,200 --> 00:00:03,000\nLate words.\n").buffer);
    await pending;
    assert.doesNotMatch(h.container.textContent, /Late words/);
    assert.equal(h.findBtn("Undo").hidden, false);
    h.findBtn("Undo").click();
    h.assertNotProtected("undoing the only edit restores the original timeline");
  });

  await suite.test("a transcript picker from an earlier visit cannot deliver a new selection", async t => {
    const h = await openHarness(t, { standalone: true });
    await h.load();
    const picker = h.container.querySelector(".is-toolbar-actions input");
    h.drawer.onDeactivate();
    h.drawer.onActivate();
    assert.equal(picker.onchange, null);
    const fresh = h.container.querySelector(".is-toolbar-actions input");
    fresh.files = [new File(["1\n00:00:00,100 --> 00:00:02,000\nNew words.\n"], "notes.srt")];
    await fresh.onchange();
    assert.match(h.container.textContent, /New words/);
  });

  await suite.test("edits made during a slow transcript read keep their Undo history", async t => {
    const h = await openHarness(t, { standalone: true });
    await h.load();
    const read = Promise.withResolvers();
    const picker = h.container.querySelector(".is-toolbar-actions input");
    picker.files = [{ name: "slow.srt", arrayBuffer: () => read.promise }];
    const pending = picker.onchange();
    h.mergeSecondIntoFirst();
    read.resolve(new TextEncoder().encode("1\n00:00:00,100 --> 00:00:02,000\nOlder text.\n").buffer);
    await pending;
    assert.doesNotMatch(h.container.textContent, /Older text/);
    h.findBtn("Undo").click();
    h.assertNotProtected("undoing the newer edit restores the original timeline");
  });

  await suite.test("initial UTF-16 subtitles and unsaved speaker edits survive a damaged replacement", async t => {
    const h = await openHarness(t, { standalone: true });
    const cue = "1\r\n00:00:00,500 --> 00:00:01,500\r\nCafé & tea 2 < 5.";
    await h.load("clip.wav", [new File([Buffer.from("\uFEFF" + cue, "utf16le")], "original.srt")]);
    assert.match(h.container.textContent, /Café & tea 2 < 5\./);
    h.renameFirst("Host");
    const picker = h.container.querySelector(".is-toolbar-actions input");
    picker.files = [new File([Buffer.from(cue.replace("tea", "secret"), "latin1")], "replacement.srt")];
    await picker.onchange();
    assert.match(h.container.textContent, /UTF-8/);
    assert.match(h.container.textContent, /Café & tea 2 < 5\./);
    assert.equal(h.container.querySelector(".is-chip-name").value, "Host");
    h.assertProtected("the failed replacement must preserve the pending rename");
    assert.doesNotMatch(JSON.stringify(h.entries), /secret|Café|replacement\.srt/);
  });

  await suite.test("browser save failure preserves unsaved edits, shows inline note, and reports export error once", async (t) => {
    const h = await openHarness(t, { standalone: true });
    await h.load("private-interview-42.wav");
    h.renameFirst("Host");

    h.setClickHook(() => {
      throw new DOMException("Download blocked by sandbox", "SecurityError");
    });

    h.findBtn("Save JSON").click();
    await settle();

    assert.equal(h.saveNotice.textContent, "", "failed browser save must not show Saved");
    assert.equal(h.inlineNote().hidden, false, "failed save should show inline recovery note");
    assert.match(h.inlineNote().textContent, /Could not save|Try again|Copy/i);
    const exportErrors = h.entries.filter((e) => e.event === "error" && e.action === "export");
    assert.equal(exportErrors.length, 1, "save() reports export error once without duplication");
    h.assertProtected("after failed browser save");

    // Using Copy as the recovery action clears the prior failed-save inline note.
    h.findBtn("Copy").click();
    await settle();
    assert.equal(h.inlineNote().hidden, true, "successful Copy clears prior save error note");
    h.assertProtected("Copy does not clear unsaved edits");

    // Re-trigger a save error, then verify retrying browser save clears it and unguards.
    h.findBtn("Save JSON").click();
    await settle();
    assert.equal(h.inlineNote().hidden, false);

    h.setClickHook(null);
    h.findBtn("Save JSON").click();
    assert.equal(h.inlineNote().hidden, true, "successful retry clears prior save error note");
    assert.equal(h.inlineNote().textContent, "");
    h.assertNotProtected("after successful browser retry");
  });

  await suite.test("export preparation failure preserves unsaved edits, reports output error, and never leaks content (F-EVT-6c)", async (t) => {
    const h = await openHarness(t, { standalone: true });
    await h.load("private-interview-42.wav");
    h.renameFirst("CanaryExportName77");

    const origBlob = globalThis.Blob;
    t.after(() => { globalThis.Blob = origBlob; });
    globalThis.Blob = class extends origBlob {
      constructor() {
        super([]);
        throw new RangeError("Failed to allocate buffer for CanaryExportName77");
      }
    };

    h.findBtn("Save JSON").click();
    await settle();

    assert.equal(h.inlineNote().hidden, false);
    h.assertProtected("after export preparation throw");
    const outErrors = h.entries.filter((e) => e.event === "error" && e.action === "output");
    assert.equal(outErrors.length, 1, "formatting/Blob failure reports error:output once");
    assert.equal(outErrors[0].fields.err_code, "encode_failed");
    assert.ok(!JSON.stringify(h.entries).includes("CanaryExportName77"), "export error must not leak speaker name");
  });

  await suite.test("host save preserves unsaved edits while unresolved and on declined, cancelled, refused, failed, timed out, and unsupported outcomes", async (t) => {
    const h = await openHarness(t, { standalone: false });
    await h.load("private-interview-42.wav");
    h.renameFirst("Host");

    // 1. Unresolved (consent dialog still open) + duplicate save while pending + Declined (Close before approval).
    let host = installHost(t);
    h.findBtn("Save JSON").click();
    await settle();
    assert.ok(h.hostSaveDialog(), "host consent dialog should be open");
    assert.equal(h.saveNotice.textContent, "", "unresolved host save must not mark Saved");
    h.assertProtected("while host consent dialog is unresolved");

    // Duplicate save while dialog is open resolves false immediately without clearing edits.
    h.findBtn("Save SRT").click();
    await settle();
    h.assertProtected("after duplicate save refused while pending");

    // Opening another recording while edits are unsaved also asks before discarding.
    h.drawer.acceptFiles([audioClip("second-clip.wav")], { via: "drop" });
    const replaceGuard = h.unsavedDialog();
    assert.ok(replaceGuard, "opening another recording must prompt while host save is unresolved");
    assert.match(replaceGuard.textContent, /^Open another recording and lose your edits\?/);
    h.dialogBtn("Keep editing", replaceGuard).click();
    assert.equal(h.unsavedDialog(), null);

    h.dialogBtn("Cancel", h.hostSaveDialog()).click();
    await settle();
    assert.equal(h.hostSaveDialog(), null);
    h.assertProtected("after host save declined");

    // 2. Cancelled / Stop waiting (unconfirmed), even if host later replies { isError: false }.
    host = installHost(t);
    h.findBtn("Save SRT").click();
    await settle();
    h.dialogBtn("Save", h.hostSaveDialog()).click();
    await until(() => host.calls.length === 1, "host downloadFile call");
    h.assertProtected("while host downloadFile call is pending/unresolved");

    h.dialogBtn("Stop waiting", h.hostSaveDialog()).click();
    await settle();
    host.calls[0].resolve({ isError: false });
    await settle();
    assert.equal(h.saveNotice.textContent, "", "cancelled/unconfirmed save must not show Saved");
    h.assertProtected("after Stop waiting and late host confirmation");

    // 3. Host refusal ({ isError: true }).
    host = installHost(t, { handler: (c) => c.resolve({ isError: true }) });
    h.findBtn("Save VTT").click();
    await settle();
    h.dialogBtn("Save", h.hostSaveDialog()).click();
    await until(() => h.hostSaveDialog()?.querySelectorAll("button").some((b) => b.textContent === "Close"), "refusal fallback");
    h.dialogBtn("Close", h.hostSaveDialog()).click();
    await settle();
    h.assertProtected("after host refusal");

    // 4. Host rejection (thrown error).
    host = installHost(t, { handler: (c) => c.reject(new Error("transport broken")) });
    h.findBtn("Save TXT").click();
    await settle();
    h.dialogBtn("Save", h.hostSaveDialog()).click();
    await until(() => h.hostSaveDialog()?.querySelectorAll("button").some((b) => b.textContent === "Close"), "rejection fallback");
    h.dialogBtn("Close", h.hostSaveDialog()).click();
    await settle();
    h.assertProtected("after host download rejection");

    // 5. Host timeout (-32001).
    host = installHost(t, {
      handler: (c) => c.reject(Object.assign(new Error("MCP error -32001: Request timed out"), { code: -32001 })),
    });
    h.findBtn("Save JSON").click();
    await settle();
    h.dialogBtn("Save", h.hostSaveDialog()).click();
    await until(() => h.hostSaveDialog()?.querySelectorAll("button").some((b) => b.textContent === "Close"), "timeout fallback");
    h.dialogBtn("Close", h.hostSaveDialog()).click();
    await settle();
    h.assertProtected("after host timeout");

    // 6. Unsupported host (no downloadFile capability).
    host = installHost(t, { canDownload: false });
    h.findBtn("Save JSON").click();
    await settle();
    h.dialogBtn("Close", h.hostSaveDialog()).click();
    await settle();
    h.assertProtected("after unsupported host save");

    // 7. Finally, a confirmed host save clears the guard and shows Saved.
    host = installHost(t, { handler: (c) => c.resolve({ isError: false }) });
    h.findBtn("Save JSON").click();
    await settle();
    h.dialogBtn("Save", h.hostSaveDialog()).click();
    await settle();
    assert.equal(h.saveNotice.textContent, "Saved");
    h.assertNotProtected("after confirmed host save");
  });

  await suite.test("rejected or non-boolean hostSave promises preserve unsaved edits cleanly", async (t) => {
    const h = await openHarness(t, { standalone: false });
    await h.load();
    h.renameFirst("Host");

    setHostSave(async () => undefined);
    h.findBtn("Save JSON").click();
    await settle();
    h.assertProtected("after hostSave resolving undefined");

    setHostSave(async () => {
      throw new Error("host bridge crashed");
    });

    h.findBtn("Save JSON").click();
    await settle();

    assert.equal(h.inlineNote().hidden, false);
    h.assertProtected("after rejected hostSave promise");

    // If an older overlapping hostSave rejects after a newer hostSave succeeds, the error note stays clear.
    let rejectOlder;
    let resolveNewer;
    let callNum = 0;
    setHostSave(() => {
      callNum++;
      if (callNum === 1) return new Promise((_, reject) => { rejectOlder = reject; });
      return new Promise((resolve) => { resolveNewer = resolve; });
    });
    h.findBtn("Save JSON").click();
    h.findBtn("Save SRT").click();
    await until(() => typeof rejectOlder === "function" && typeof resolveNewer === "function", "overlapping saves");
    resolveNewer(true);
    await settle();
    assert.equal(h.inlineNote().hidden, true);
    rejectOlder(new Error("older save timed out"));
    await settle();
    assert.equal(h.inlineNote().hidden, true, "stale older rejection must not re-show error note after newer save succeeded");
    h.assertNotProtected("newer confirmed save keeps state clean after older save rejects");
  });

  await suite.test("late host save completion after a newer edit does not clear unsaved edits", async (t) => {
    const h = await openHarness(t, { standalone: false });
    await h.load();

    let resolveFirst;
    setHostSave(() => new Promise((resolve) => { resolveFirst = resolve; }));

    // Edit 1 + start save 1 (stays pending).
    h.renameFirst("Host");
    h.findBtn("Save JSON").click();
    await until(() => typeof resolveFirst === "function", "first hostSave started");

    // Edit 2 happens before save 1 completes (turn reassignment).
    h.reassignFirstTurn("speaker_2");

    // Save 1 now completes with true — must NOT clear dirty because edit 2 is unsaved.
    resolveFirst(true);
    await settle();
    h.assertProtected("late host save completion after turn reassignment");

    // Also check late completion after a speaker merge.
    let resolveSecond;
    setHostSave(() => new Promise((resolve) => { resolveSecond = resolve; }));
    h.findBtn("Save JSON").click();
    await until(() => typeof resolveSecond === "function", "second hostSave started");
    h.mergeSecondIntoFirst();
    resolveSecond(true);
    await settle();
    h.assertProtected("late host save completion after speaker merge");

    // Also check late completion after Undo.
    let resolveThird;
    setHostSave(() => new Promise((resolve) => { resolveThird = resolve; }));
    h.findBtn("Save JSON").click();
    await until(() => typeof resolveThird === "function", "third hostSave started");
    h.findBtn("Undo").click();
    resolveThird(true);
    await settle();
    h.assertProtected("late host save completion after Undo back to earlier dirty state");

    // Also check late completion after attaching a transcript.
    let resolveFourth;
    setHostSave(() => new Promise((resolve) => { resolveFourth = resolve; }));
    h.findBtn("Save JSON").click();
    await until(() => typeof resolveFourth === "function", "fourth hostSave started");
    const txInput = h.container.querySelector(".is-toolbar-actions input");
    const txFile = new File(
      [JSON.stringify({ chunks: [{ timestamp: [0.2, 3.0], text: "Hello there." }] })],
      "notes.json",
      { type: "application/json" },
    );
    txInput.files = [txFile];
    await txInput.onchange();
    resolveFourth(true);
    await settle();
    h.assertProtected("late host save completion after attaching transcript");
  });

  await suite.test("late host save completion after tool switch (onDeactivate) does not clear unsaved edits", async (t) => {
    const h = await openHarness(t, { standalone: false });
    await h.load();

    let resolveSave;
    setHostSave(() => new Promise((resolve) => { resolveSave = resolve; }));

    h.renameFirst("Host");
    h.findBtn("Save JSON").click();
    await until(() => typeof resolveSave === "function", "hostSave started");

    // Switching to another tool deactivates Identify Speakers and bumps ctx.activation.
    h.drawer.onDeactivate();
    resolveSave(true);
    await settle();

    // Returning to Identify Speakers must still protect unsaved edits.
    h.drawer.onActivate();
    h.assertProtected("late host save completion after tool deactivation");
  });

  await suite.test("late host save completion after disposal or recording replacement does not affect the new view", async (t) => {
    const h = await openHarness(t, { standalone: false });
    await h.load("clip-one.wav");

    let resolveOldSave;
    setHostSave(() => new Promise((resolve) => { resolveOldSave = resolve; }));

    h.renameFirst("Host One");
    h.findBtn("Save JSON").click();
    await until(() => typeof resolveOldSave === "function", "old hostSave started");

    // User starts over and discards clip-one edits, disposing view 1.
    h.findBtn("Start over").click();
    h.dialogBtn("Discard edits", h.unsavedDialog()).click();
    await settle();

    // User opens clip-two and makes a new edit.
    await h.load("clip-two.wav");
    h.renameFirst("Host Two");

    // Old save from disposed view 1 resolves true late.
    resolveOldSave(true);
    await settle();

    // New view's edits must stay protected.
    h.assertProtected("late host save from disposed view must not affect replacement view");
  });

  await suite.test("Send to chat recovers cleanly if host context bridge rejects and emits valid host.send_context control", async (t) => {
    let rejectSend;
    const h = await openHarness(t, {
      standalone: false,
      connected: true,
      onSendToHost: () => new Promise((_, reject) => { rejectSend = reject; }),
    });
    await h.load();
    fake.buildChatContextPayload = () => ({ summary: "2 speakers", structured: {} });

    const sendBtn = h.findBtn("Send to chat");
    assert.ok(sendBtn && !sendBtn.hidden, "Send to chat button should be visible in connected panel");
    sendBtn.click();
    await until(() => typeof rejectSend === "function", "onSendToHost called");
    assert.equal(sendBtn.ariaBusy, "true");

    rejectSend(new Error("host bridge disconnected"));
    await settle();

    assert.equal(sendBtn.ariaBusy, "false", "ariaBusy must reset after rejection");
    assert.equal(sendBtn.textContent, "Use Copy", "failed send must fall back to Use Copy");
    const controls = h.entries.filter((e) => e.event === "control" && e.action === "host.send_context");
    assert.equal(controls.length, 1);
    assert.equal(controls[0].fields.tool, "identify-speakers");
  });
});
