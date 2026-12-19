import test from "node:test";
import assert from "node:assert/strict";
import { substitute, compareLines } from "../src/tools/workflow-text.js";
import { parseCSV, duplicate, reconcile } from "../src/tools/workflow-tables.js";
import { editPCM, parseCues, exportCues, repeatedWords, wordTimeline } from "../src/tools/workflow-audio.js";
import { workflows } from "../src/tools/workflow-list.js";
import { searchCatalog } from "../src/worker/catalog.js";
import { followWords } from "../src/tools/controls.js";

test("playback follows the words but yields to a reader and their momentum", t => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const list = Object.assign(new EventTarget(), {
    clientHeight: 90, scrollHeight: 900, scrollTop: 0,
    getBoundingClientRect: () => ({ top: 0, bottom: 90 }),
  });
  const follow = followWords(list);
  const word = { getBoundingClientRect: () => ({ top: 120, bottom: 140 }) };
  follow(word);
  list.dispatchEvent(new Event("scroll"));
  follow(word);
  assert.equal(list.scrollTop, 180, "automatic scroll does not pause playback tracking");
  for (const event of ["focusin", "pointerdown", "scroll", "wheel", "keydown"]) {
    list.scrollTop = 30;
    list.dispatchEvent(new Event(event));
    now += 1700;
    list.scrollTop = 25;
    list.dispatchEvent(new Event("scroll"));
    now += 1200;
    follow(word);
    assert.equal(list.scrollTop, 25, event);
    now += 1500;
    follow(word);
    assert.equal(list.scrollTop, 115, event);
  }
});

test("CSV response numbers follow spreadsheet rows across blank records and quoted line breaks", () => {
  const positions = [];
  const rows = parseCSV('Name,Reply\r\nA,"Early,\r\nthank you"\r\n\r\nB,\r\nC,Late', positions);
  assert.deepEqual(positions, [1, 2, 4, 5]);
  assert.equal(rows[1][1], "Early,\r\nthank you");
  assert.equal(rows[3][1], "Late");
});

test("word highlights keep the original indexes and count overlapping cuts once", () => {
  const words = [[0, 0.5], [0.5, 1], [0.75, 1.25], [1.5, 2]].map(([start, end]) => ({ start, end }));
  assert.equal(wordTimeline(words)[3].start, 1.5);
  assert.deepEqual(wordTimeline(words, new Set(words.slice(1, 3))), [
    { index: 0, start: 0, end: 0.5 },
    { index: 3, start: 0.75, end: 1.25 },
  ]);
});

test("repeat suggestions select only later copies of adjacent phrases, ignoring case and punctuation", () => {
  const repeats = text => {
    const words = text.split(" ").map((text, index) => ({ text, index }));
    return repeatedWords(words).map(w => w.index);
  };
  assert.deepEqual(repeats("When life gives you lemons, when life gives you lemons, make something bright."), [5,6,7,8,9]);
  assert.deepEqual(repeats("oh YES oh yes oh yes!"), [2,3,4,5]);
  assert.deepEqual(repeats("first cut and the first cut"), []);
  assert.deepEqual(repeats("a very very good day"), []);
  assert.deepEqual(repeats("A … A …"), []);
});

test("all twenty actions resolve directly without posting file content", () => {
  assert.equal(workflows.length, 20);
  for (const t of workflows) {
    assert.equal(searchCatalog(t.mcpToolName).liveMatches[0].id, t.id);
    assert.equal(searchCatalog(t.examplePrompt).liveMatches[0].id, t.id);
  }
});
test("aliases respect punctuation, existing tokens, and repeated contact details", () => {
  const { copy, changes } = substitute("A. Moss [Private 1]\na@demo.test\nA. Moss\na@demo.test", [
    "A.",
    "A. Moss",
  ]);
  assert.equal(copy, "[Private 2] [Private 1]\n[Private 3]\n[Private 2]\n[Private 3]");
  assert.equal(changes.length, 2);
});
test("estimates surface exclusions alongside absent items", () => {
  const result = compareLines(
    [
      { name: "Bid A", text: "Cleanup excluded" },
      { name: "Bid B", text: "Total $300" },
    ],
    ["cleanup"],
  );
  assert.match(result, /Excluded or extra · Cleanup excluded/);
  assert.match(result, /Bid B — Unclear/);
});
test("CSV preserves quoted commas, quotes, CRLF and Unicode", () => {
  assert.deepEqual(parseCSV('\uFEFFName,Notes\r\n"Li, Lee","A ""quote""\r\nétude"'), [
    ["Name", "Notes"],
    ["Li, Lee", 'A "quote"\r\nétude'],
  ]);
  assert.throws(() => parseCSV('a,b\n1,"two'));
  assert.throws(() => parseCSV("a,b\n1,2,3"));
});
test("keeping one duplicate apart does not hide a third match", () => {
  const rows = [
    ["North Books", "a@test"],
    ["Nort Books", "b@test"],
    ["Shop", "a@test"],
  ];
  assert.deepEqual(duplicate(rows, 0, 1), [0, 1]);
  assert.deepEqual(duplicate(rows, 0, 1, new Map([[rows[0], new Set([rows[1]])]])), [0, 2]);
});
test("duplicate charges and currencies require manual review", () => {
  const fields = ["Date", "Merchant", "Amount", "Currency"],
    row = ["2026-11-15", "Shop", "20", "USD"];
  const slips = [["receipt", "Shop", "11/15/2026", "20.00", "USD"]];
  assert.equal(reconcile(fields, [row], slips)[0][0], "Matched");
  assert.deepEqual(
    reconcile(fields, [row, row], slips).map((r) => r[0]),
    ["Review", "Review"],
  );
  assert.equal(reconcile(fields, [[...row.slice(0, 3), "EUR"]], slips)[0][0], "Review");
  assert.equal(reconcile(fields, [row], [])[0][0], "Missing");
});
test("refunds keep their sign and never match a receipt", () => {
  const fields = ["Date", "Merchant", "Amount"];
  const slips = [["river.pdf", "River Market", "2026-11-05", "32.95", "USD"]];
  const status = (amount) => reconcile(fields, [["2026-11-05", "River Market", amount]], slips)[0];
  assert.equal(status("32.95")[0], "Matched");
  assert.equal(status("$32.95")[0], "Matched");
  for (const refund of ["-32.95", "-$32.95", "$-32.95", "(32.95)", "($32.95)"]) {
    assert.deepEqual([status(refund)[0], status(refund).at(-1)], ["Review", ""], refund);
  }
  // Unbalanced parentheses or doubled signs are not amounts.
  assert.equal(status("(32.95")[0], "Missing");
  assert.equal(status("--32.95")[0], "Missing");
});
test("statement dates follow the order the dates themselves reveal", () => {
  const fields = ["Date", "Merchant", "Amount"];
  const slip = (date) => ["lake.pdf", "Lake Books", date, "18.50", "USD"];
  const run = (dates, receiptDate) =>
    reconcile(fields, dates.map((d, i) => [d, i ? "Shop " + i : "Lake Books", i ? "1.0" + i : "18.50"]), [slip(receiptDate)])[0][0];
  // Two-digit years match four-digit ones.
  assert.equal(run(["11/15/26"], "2026-11-15"), "Matched");
  assert.equal(run(["2026-11-15"], "11/15/26"), "Matched");
  // A day over 12 anywhere in the column shows the statement is day-first.
  assert.equal(run(["05/11/2026", "25/11/2026"], "2026-11-05"), "Matched");
  assert.equal(run(["05/11/2026", "25/11/2026"], "2026-05-11"), "Review");
  assert.equal(run(["11/05/2026", "11/25/2026"], "2026-11-05"), "Matched");
  // With no telling date, an order-dependent pair needs review rather than a guess.
  assert.equal(run(["05/11/2026"], "2026-11-05"), "Review");
  assert.equal(run(["05/11/2026"], "2026-05-11"), "Review");
  // Identical text agrees under either order.
  assert.equal(run(["12/11/2026"], "12/11/2026"), "Matched");
  assert.equal(run(["12/11/2026"], "11/12/2026"), "Review");
});
test("caption conversion keeps cue identifiers, milliseconds and VTT hours", () => {
  const cues = parseCues("WEBVTT\n\n17\n00:02.250 --> 00:05.000 align:start\nBuenos días");
  cues[0].text = "Good morning";
  assert.equal(exportCues(cues, false), "17\n00:00:02,250 --> 00:00:05,000\nGood morning\n");
  assert.match(exportCues(cues, true), /00:02.250 --> 00:05.000 align:start/);
  assert.throws(() => parseCues("Broken\n00:02 --> 00:05\nHola"));
});
test("mute and bleep replace samples with safety padding without modifying the source", () => {
  const pcm = new Float32Array(16000).fill(0.75);
  const words = [{ start: 0.25, end: 0.5 }];
  const muted = editPCM(pcm, words, "mute"),
    beep = editPCM(pcm, words, "bleep");
  assert.equal(muted.length, pcm.length);
  assert(muted.slice(2720, 9280).every((x) => x === 0));
  assert(beep.slice(4000, 8000).every((x) => Math.abs(x) < 0.19));
  assert(beep.some((x) => x < 0));
  assert(pcm.every((x) => x === 0.75));
});
test("audio cuts coalesce overlapping words and preserve untouched samples", () => {
  const pcm = Float32Array.from({ length: 16000 }, (_, i) => i / 16000);
  const cut = editPCM(
    pcm,
    [
      { start: 0.125, end: 0.375 },
      { start: 0.25, end: 0.5 },
      { start: 0.75, end: 0.875 },
    ],
    "cut",
  );
  assert.equal(cut.length, 8000);
  assert.equal(cut[3000], pcm[9000]);
  assert.equal(cut.at(-1), pcm.at(-1));
});
test("audio cuts closer than both fades join, so no sample fades twice", () => {
  const pcm = new Float32Array(16000).fill(1);
  // 100 samples apart: the fade after the first cut and before the second would overlap.
  const near = editPCM(pcm, [{ start: 0.25, end: 0.3 }, { start: 0.30625, end: 0.35 }], "cut");
  assert.equal(near.length, 16000 - (5600 - 4000));
  // One fade out and one fade in around the joined cut, nothing faded twice.
  const fade = Array.from({ length: 64 }, (_, j) => j / 64);
  assert.deepEqual(Array.from(near.subarray(4000 - 64, 4000 + 64)), [...fade.toReversed(), ...fade]);
  assert.equal(near.filter((x) => x < 1).length, 128);
  // Far enough apart, the kept gap stays.
  const far = editPCM(pcm, [{ start: 0.25, end: 0.3 }, { start: 0.3125, end: 0.35 }], "cut");
  assert.equal(far.length, 16000 - 800 - 600);
});
