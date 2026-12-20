// Offline checks for the text tool metrics: the scorers, the seeded fixtures, and that the
// benchmark runs the same modules as the panels. The benchmark itself needs Chrome and network.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { cardText, changeScores, flagScores, privateScores, excerptScores, clusterScores, themeScores, textScore } from "../scripts/bench/text-quality.mjs";
import { draftPair, proposal, privatePages, chatThread, noteSet, NOTE_SETS, NOTE_TOPICS, surveyExport, sourceDocument, textPDF,
  SOURCE_PASSAGES, HANDBOOK, OTHER_CLIENTS, CLIENTS, textFixtures, TEXT_ADAPTERS } from "../scripts/bench/text-references.mjs";
import { passages, compareRows, reviewNames, rankedLines, THREAD_BUDGETS, THREAD_BUDGET } from "../src/tools/review-rules.js";
import { noteLines, groupNotes, replyColumn, surveyReplies, themeTitles, themeReport } from "../src/tools/note-groups.js";
import { parseCSV } from "../src/tools/csv-rows.js";
import { substitute, suggestedNames, nameList } from "../src/tools/private-names.js";
import { pageText, passagesOf, searchPassages, rankPassages, RELATED_LIMIT } from "../src/tools/passage-search.js";
import { code, body, declares, assertCalls, assertShared } from "./shared-code.mjs";
import { assertImported } from "./shared-code.mjs";
import { benchScores } from "../scripts/bench/scores.mjs";
import { formatScorecard } from "../scripts/bench/scorecard.mjs";
import { TOOL_METRICS, SHIPPED } from "../scripts/bench/tool-metrics.mjs";
import { validateScore } from "../scripts/loop/contracts.mjs";

const read = (f) => readFileSync(f, "utf8");
const TEXT = ["compare", "client-check", "private-copy", "fit-thread", "cluster", "feedback", "find-source"];
// One-hot vectors: equal keys embed alike, every other pair is orthogonal.
const oneHot = (keys) => {
  const ids = [...new Set(keys)];
  return keys.map((k) => Float32Array.from(ids, (id) => (id === k ? 1 : 0)));
};

test("the text panels and the benchmark share the same modules", () => {
  const uses = {
    "src/tools/review.js": ["./review-rules.js"],
    "src/tools/notes.js": ["./note-groups.js"],
    "src/tools/workflow-text.js": ["./note-groups.js", "./private-names.js", "./csv-rows.js", "./passage-search.js"],
    "src/tools/workflow-tables.js": ["./csv-rows.js"],
    "src/tools/local-vision.js": ["./passage-search.js"],
  };
  for (const [file, mods] of Object.entries(uses))
    for (const mod of mods) assert.ok(read(file).includes('from "' + mod + '"'), file + " imports " + mod);
  const bench = read("scripts/bench/text-bench.mjs"), run = read("scripts/bench/run.mjs");
  for (const mod of ["review-rules", "note-groups", "csv-rows", "private-names", "passage-search"]) {
    assert.ok(bench.includes('from "/' + mod + '.js"'), "bench imports " + mod);
    assert.ok(run.includes('"' + mod + '.js"'), "run.mjs serves " + mod);
  }
  // The app's own worker program for every text model, and the same pdf.js build as readPDF.
  assert.match(run, /\["upscale", "trace", "cluster", "compare", "fit-thread", "client-check", "private-copy"\]\s*\.map\(type => \[type, compactScript\(type, null\)\]\)/);
  for (const type of ["compare", "client-check", "private-copy", "fit-thread", "cluster"]) assert.ok(bench.includes('worker("' + type + '")'), type);
  assert.ok(read("src/tools/local-vision.js").includes('"pdfjs-dist@5.4.624/"'));
  assert.ok(bench.includes("pdfjs-dist@5.4.624/"));
  assert.ok(bench.includes("isEvalSupported: false, useSystemFonts: true"));
  assert.ok(read("src/tools/local-vision.js").includes("isEvalSupported: false,\n    useSystemFonts: true,"));
});

// Each panel step and the bench call the shared functions with the same inputs, write no
// threshold inline and keep no local copy of a shared name.
const TEXT_SHARED = ["compareRows", "reviewNames", "rankedLines", "THREAD_BUDGETS", "THREAD_BUDGET", "noteLines",
  "groupNotes", "replyColumn", "surveyReplies", "themeTitles", "themeReport", "parseCSV", "substitute", "suggestedNames",
  "nameList", "pageText", "passagesOf", "searchPassages", "rankPassages", "searchPhrase", "RELATED_LIMIT"];
test("each text panel step calls the shared code the benchmark scores", () => {
  const review = code("src/tools/review.js"), notes = code("src/tools/notes.js"), text = code("src/tools/workflow-text.js");
  const vision = code("src/tools/local-vision.js"), bench = code("scripts/bench/text-bench.mjs");
  for (const [src, where] of [[review, "review.js"], [notes, "notes.js"], [text, "workflow-text.js"], [vision, "local-vision.js"], [bench, "text-bench.mjs"]])
    for (const name of TEXT_SHARED) assert.ok(!declares(src, name), `${where} defines its own ${name}; import the shared one`);
  for (const [src, where] of [[review, "review.js"], [notes, "notes.js"], [text, "workflow-text.js"], [vision, "local-vision.js"], [bench, "text-bench.mjs"]])
    assertImported(src, TEXT_SHARED, where);
  // Find the Source names its passage list "passages" too, so review-rules' passages is checked where it is used.
  for (const [src, where] of [[review, "review.js"], [bench, "text-bench.mjs"]])
    assert.ok(!declares(src, "passages"), where + " defines its own passages; import the shared one");
  const adapter = body(bench, "textAdapter");

  // Compare, Client Check and Fit Thread: lines from passages(), then the shared rule on the vectors.
  const analyze = body(review, "analyze");
  assertCalls(analyze, "passages", "first.value", "review analyze()");
  assertCalls(analyze, "passages", "second.value", "review analyze()");
  assertCalls(analyze, "compareRows", "a, b, vectors", "review analyze()");
  assertCalls(analyze, "reviewNames", "a, vectors, second.value", "review analyze()");
  // Fit Thread ranks within the chosen budget; the select offers THREAD_BUDGETS, first selected.
  assertCalls(analyze, "rankedLines", "a, vectors, limit", "review analyze()");
  assert.match(analyze, /const limit = Number\(budget\.value\)/, "Fit Thread reads the chosen budget");
  assertCalls(body(review, "openReview"), "select", '"Character budget", THREAD_BUDGETS', "Fit Thread budget");
  assert.ok(!/budget\.(?:value|selectedIndex)\s*=(?!=)/.test(review), "review.js changes the default budget");
  assertShared(analyze, [], "review analyze()");
  assertCalls(adapter, "passages", "first", "bench Compare");
  assertCalls(adapter, "passages", "second", "bench Compare");
  assertCalls(adapter, "compareRows", "a, b, await run([...a, ...b].map((r) => r.value))", "bench Compare");
  assertCalls(adapter, "reviewNames", "a, await run(a.map((r) => r.value)), client", "bench Client Check");
  assertCalls(adapter, "passages", "thread", "bench Fit Thread");
  assertCalls(adapter, "rankedLines", "a, await run([q, ...a.map((r) => r.value)]), THREAD_BUDGET", "bench Fit Thread");

  // Note Sorter: lines from noteLines(), groups from groupNotes() on the vectors.
  const sort = body(notes, "analyze");
  assertCalls(sort, "noteLines", "source.value", "Note Sorter");
  assertCalls(sort, "groupNotes", "vectors", "Note Sorter");
  assertShared(sort, [], "Note Sorter analyze()");
  assertCalls(adapter, "noteLines", "text", "bench Note Sorter");
  assertCalls(adapter, "groupNotes", "await run(notes)", "bench Note Sorter");

  // Feedback Themes: the suggested reply column, its replies, noteLines, groups, titles, report.
  const feedback = body(text, "feedback"), group = body(text, "groupFeedback");
  assertCalls(feedback, "parseCSV", "text, rows", "Feedback");
  assertCalls(feedback, "replyColumn", "fields", "Feedback");
  assert.match(feedback, /if \(suggested >= 0\) column\.selectedIndex = suggested;/, "Feedback starts on the suggested column");
  assertCalls(feedback, "surveyReplies", "records, rows, column.selectedIndex", "Feedback");
  assertCalls(feedback, "noteLines", 'replies.join("\\n")', "Feedback");
  assert.match(group, /groupNotes\(await infer\(ctx, "cluster", notes\)\)/, "Feedback groups the replies with groupNotes");
  assertCalls(group, "themeTitles", "notes, groups", "Feedback");
  assertCalls(group, "themeReport", "notes, positions, groups, labels.map((l) => l.value), enabled", "Feedback");
  assertShared(group, [], "groupFeedback()");
  assertCalls(adapter, "parseCSV", "csv, rows", "bench Feedback");
  assertCalls(adapter, "replyColumn", "fields", "bench Feedback");
  assertCalls(adapter, "surveyReplies", "records, rows, column", "bench Feedback");
  assertCalls(adapter, "noteLines", 'replies.join("\\n")', "bench Feedback");
  assertCalls(adapter, "groupNotes", "await run(notes)", "bench Feedback");
  assertCalls(adapter, "themeTitles", "notes, groups", "bench Feedback");
  assertCalls(adapter, "themeReport", "notes, positions, groups, themeTitles(notes, groups), notes.map(() => true)", "bench Feedback");

  // Private Copy: the detected names as the editor shows them, read back, then substitute().
  const copy = body(text, "privateCopy");
  assertCalls(copy, "suggestedNames", "detected", "Private Copy");
  assertCalls(copy, "substitute", "text, nameList(names.value)", "Private Copy");
  assertCalls(adapter, "substitute", /^pages\.join\("\\n\\n"\), nameList\(suggestedNames\(await run\(pages\)\)\)$/, "bench Private Copy");

  // Find the Source: the page text, its passages and the shared search.
  assert.match(vision, /const text = pageText\(items\);/);
  const search = body(text, "search");
  assertCalls(search, "passagesOf", "pages", "Find the Source");
  assertCalls(search, "searchPassages", /^passages, lower, query\.value, semantic && /, "Find the Source");
  assertShared(search, [], "Find the Source search()");
  assertCalls(body(bench, "pdfPages"), "pageText", "(await page.getTextContent()).items", "bench pdfPages()");
  assertCalls(adapter, "searchPassages", 'list, lower, phrase, mode === "related" && embed', "bench Find the Source");
});

test("the shared text rules keep the values the gates were measured with", () => {
  assert.deepEqual(Object.keys(THREAD_BUDGETS), ["500", "1500", "4000"]);
  assert.equal(THREAD_BUDGET, 500);
  assert.equal(RELATED_LIMIT, 250);
  assert.equal(suggestedNames([["Avery Okafor", "Wren"], ["Wren"]]), "Avery Okafor\nWren");
  assert.equal(suggestedNames(null), "");
  assert.deepEqual(nameList("a\nb"), ["a", "b"]);
});

test("Find the Source's shared search ranks as the panel did", async () => {
  const { passages: list, lower } = passagesOf([{ name: "Handbook.pdf · 1", text: "Bikes stay in the shed overnight.", pageIndex: 1 },
    { name: "Handbook.pdf · 2", text: "Visitors sign in at the front desk.", pageIndex: 2 }]);
  const exact = await searchPassages(list, lower, "  Front Desk ");
  assert.deepEqual(exact.map((h) => [h.pageIndex, h.score]), [[2, 2]]);
  await assert.rejects(searchPassages(list, lower, "  "), /Enter a search phrase/);
  // Related wording: unit vectors, cut at 0.35; the phrase passed to embed is lowercased.
  let asked;
  const related = await searchPassages(list, lower, "Where Do Bicycles Go", async (q) => {
    asked = q;
    return { vectors: [Float32Array.of(1, 0), Float32Array.of(0, 1)], target: Float32Array.of(0.9, 0.3) };
  });
  assert.equal(asked, "where do bicycles go");
  assert.deepEqual(related.map((h) => h.pageIndex), [1]);
  const many = passagesOf(Array.from({ length: 260 }, (_, i) => ({ name: "p" + i, text: "line " + i, pageIndex: i })));
  await assert.rejects(searchPassages(many.passages, many.lower, "line", async () => ({})), /fewer than 250 passages/);
});

// Each text tool's panel steps with the model taken away: every embedding zero (or no names
// detected), plus the trivial groupings for Note Sorter. Every gated tier must fail at least one
// gate, so a broken or missing model can never leave a text tool green.
function noModel(task, input, trivial) {
  const zero = (n) => Array.from({ length: n }, () => new Float32Array(8));
  if (task === "compare") return input.map(([first, second]) => {
    const a = passages(first), b = passages(second);
    return compareRows(a, b, zero(a.length + b.length));
  });
  if (task === "client-check") return input.map(([text, client]) => {
    const a = passages(text);
    return reviewNames(a, a.map(() => []), client);
  });
  if (task === "private-copy") return input.map((pages) => substitute(pages.join("\n\n"), nameList(suggestedNames(null))).copy);
  if (task === "fit-thread") {
    const [thread, ...questions] = input, a = passages(thread);
    return questions.map(() => [...rankedLines(a, zero(a.length + 1), THREAD_BUDGET)].sort((x, y) => x - y));
  }
  if (task === "cluster") {
    const notes = noteLines(input);
    return trivial === "singletons" ? notes.map((_, i) => [i]) : trivial === "one" ? [notes.map((_, i) => i)] : groupNotes(zero(notes.length));
  }
  if (task === "feedback") {
    const rows = [], [fields, ...records] = parseCSV(input, rows);
    const { replies, positions } = surveyReplies(records, rows, replyColumn(fields));
    const notes = noteLines(replies.join("\n")), groups = groupNotes(zero(notes.length));
    return themeReport(notes, positions, groups, themeTitles(notes, groups), notes.map(() => true));
  }
  if (task === "find-source") {
    const { passages: list, lower } = passagesOf(input.map((lines, i) => ({ name: "Handbook.pdf · " + (i + 1), text: lines.join("\n"), pageIndex: i + 1 })));
    return [...SOURCE_PASSAGES.entries()].flatMap(([query, p]) => [["words", p.words], ["related", p.related]].map(([mode, phrase]) => {
      const q = phrase.toLowerCase().trim();
      const ranked = mode === "words" ? rankPassages(list, lower, q) : rankPassages(list, lower, q, { vectors: zero(list.length), target: new Float32Array(8) });
      return { query, mode, pages: [...new Set(ranked.map((h) => h.pageIndex))] };
    }));
  }
}
test("without the model every gated text tier fails a gate", () => {
  const git = { commit: "abcdef0", dirty: false };
  const runs = [...TEXT.map((task) => [task, null]), ["cluster", "singletons"], ["cluster", "one"]];
  for (const [task, trivial] of runs) {
    const scores = textFixtures(task).map(({ name, seed, input, reference }) => {
      // Find the Source reads a PDF on the page; here its pages' text stands in for the text layer.
      const given = task === "find-source" ? sourceDocument(seed, name === "plain" ? { pages: 8 } : { pages: 12, hard: true }).pages : input;
      return { name, seed, ...textScore(task, reference, noModel(task, given, trivial)) };
    });
    const records = benchScores({ task, id: SHIPPED[task], scores }, { git });
    for (const { name } of scores) {
      const gated = records.filter((r) => r.threshold && r.metric.endsWith("." + name));
      if (!gated.length) continue;
      assert.ok(gated.some((r) => r.verdict === "fail"), `${task}${trivial ? " (" + trivial + ")" : ""} ${name} passes every gate without the model: ` +
        gated.map((r) => r.metric + " " + r.value).join(", "));
    }
  }
});

test("a text task runs only its shipped adapter", () => {
  for (const id of TEXT) assert.equal(TEXT_ADAPTERS[id], SHIPPED[id], id);
  const load = body(code("scripts/bench/models.mjs"), "load");
  assert.match(load, /if \(TEXT_ADAPTERS\[task\] !== id\) throw Error\(/, "load() refuses another adapter for a text task");
  assert.ok(load.indexOf("TEXT_ADAPTERS[task] !== id") < load.indexOf("return textAdapter("));
});

test("every text tool has its own task, shipped adapter and gates", () => {
  for (const id of TEXT) {
    const entry = TOOL_METRICS[id];
    assert.deepEqual(entry.tasks, [id], id);
    assert.ok(!entry.same && !entry.info, id + " has a gate, not a pointer or a note");
    assert.ok(SHIPPED[id], id);
    assert.ok(Object.keys(entry.thresholds[id]).length >= 2, id + ": gates on both tiers");
  }
});

test("change scores count planted edits and false changes", () => {
  assert.equal(cardText("L4 · Rules: › Keep hoses off the paths."), "Keep hoses off the paths.");
  assert.equal(cardText("L2 · Rules:"), "Rules:");
  const edits = [{ kind: "reword", before: "A b.", after: "A c." }, { kind: "delete", before: "Gone." }, { kind: "add", after: "New." }];
  const cards = [["Review pair", "L2 · S: › A b.", "L2 · S: › A c."], ["Removed", "L3 · S: › Gone.", ""], ["Added", "", "L5 · S: › New."]];
  assert.deepEqual(changeScores(edits, cards), { edits: 3, cards: 3, right: 3, falseChanges: 0, shifted: 0, precision: 1, recall: 1, f1: 1 });
  // A reword shown as a removal and an addition is two false changes and one miss; an
  // untouched line that only changed number is a shifted false change.
  const split = changeScores(edits.slice(0, 1), [["Removed", "L2 · S: › A b.", ""], ["Added", "", "L2 · S: › A c."], ["Moved", "L4 · S: › Same.", "L5 · S: › Same."]]);
  assert.deepEqual([split.right, split.falseChanges, split.shifted, split.recall], [0, 3, 1, 0]);
  assert.equal(changeScores([], []).f1, 1);
});

test("the app's compare rule finds every planted edit with ideal vectors", () => {
  for (const [seed, opts] of [[111, { reword: 2, move: 1, add: 1, remove: 1 }], [121, { reword: 4 }], [131, { reword: 3, heavy: true, move: 1, moveSection: true, add: 1, remove: 1 }]]) {
    const d = draftPair(seed, opts), a = passages(d.original), b = passages(d.revised);
    const key = (t) => d.edits.find((e) => e.kind === "reword" && e.after === t)?.before ?? t;
    const s = changeScores(d.edits, compareRows(a, b, oneHot([...a, ...b].map((r) => key(r.value)))));
    assert.equal(s.recall, 1, "seed " + seed);
    // Rewording alone keeps line numbers, so nothing else is reported.
    if (seed === 121) assert.equal(s.precision, 1);
    // Added or removed lines renumber the lines after them, which the rule reports as moved.
    else assert.ok(s.shifted > 0 && s.falseChanges === s.shifted, "seed " + seed);
  }
});

test("compare fixtures plant edits on real lines", () => {
  const d = draftPair(131, { reword: 3, heavy: true, move: 1, moveSection: true, add: 1, remove: 1 });
  assert.deepEqual(d, draftPair(131, { reword: 3, heavy: true, move: 1, moveSection: true, add: 1, remove: 1 }));
  for (const e of d.edits) {
    if (e.before) assert.ok(d.original.split("\n").includes(e.before), e.before);
    if (e.after) assert.ok(d.revised.split("\n").includes(e.after), e.after);
  }
  assert.ok(HANDBOOK.every((row) => row.length === 3 && new Set(row).size === 3));
  assert.equal(d.edits.filter((e) => e.kind === "move").length, 1 + 6, "one line and a section of a heading and five lines");
});

test("flag scores: a missed name lowers recall, a false flag lowers precision", () => {
  const ref = [{ planted: [{ name: "Larkspur Analytics", lines: [3] }, { name: "Mossgate Realty", lines: [6, 7] }], recipients: [1] }];
  const flags = [["L1 · Recipient", "Prepared for: X", ""], ["L3 · Check company", "…", "Larkspur Analytics"], ["L7 · Check company", "…", "Realty"], ["L9 · Check company", "…", "Summit"]];
  assert.deepEqual(flagScores(ref, [flags]), { names: 2, caught: 2, listed: 2, flags: 3, falseFlags: 1, recall: 1, nameRecall: 1, precision: 2 / 3, f1: 0.8 });
  assert.equal(flagScores(ref, [[flags[0]]]).recall, 0);
});

test("client check fixtures name the intended client and fictional others on known lines", () => {
  const p = proposal(221, { others: 4, hard: true, near: 2, lookalike: 2 }), lines = p.text.split("\n");
  assert.ok(CLIENTS.includes(p.client));
  assert.deepEqual(p.planted.map((x) => x.kind).sort(), ["lowercase", "possessive", "split", "word"]);
  for (const x of p.planted) {
    const joined = x.lines.map((n) => lines[n - 1]).join(" ").toLowerCase();
    assert.ok(joined.includes(x.name.toLowerCase()), x.name);
  }
  assert.ok(p.recipients.every((n) => lines[n - 1].endsWith(p.client)));
  // The app's rule flags recipient lines and any other company the model lists.
  const rows = passages(p.text), names = rows.map((r) => OTHER_CLIENTS.filter((o) => r.value.includes(o)));
  const s = flagScores([p], [reviewNames(rows, names, p.client)]);
  assert.equal(s.falseFlags, 0);
  assert.ok(s.caught >= 1 && s.caught < 4, "only the plain-case name is listed in this stand-in");
});

test("private scores align the copy word by word", () => {
  const text = "Call Avery Lockwood on (312) 555-0147 or avery.lockwood@example.com. Avery agreed.";
  const at = (s, from = 0) => text.indexOf(s, from);
  const mentions = [
    { entity: "person:0", type: "person", start: at("Avery Lockwood"), end: at("Avery Lockwood") + 14 },
    { entity: "phone:0", type: "phone", start: at("(312)"), end: at("(312)") + 14 },
    { entity: "email:0", type: "email", start: at("avery.l"), end: at("avery.l") + 26 },
    { entity: "person:0", type: "person", start: at("Avery agreed"), end: at("Avery agreed") + 5 },
  ];
  const secrets = [{ entity: "person:0", word: "Avery" }, { entity: "person:0", word: "Lockwood" }, { entity: "phone:0", word: "0147" },
    { entity: "email:0", text: "avery.lockwood@example.com" }];
  const ideal = privateScores({ text, mentions, secrets }, "Call [Private 1] on [Private 2] or [Private 3]. [Private 1] agreed.");
  assert.deepEqual([ideal.recall, ideal.leaked, ideal.consistency, ideal.precision], [1, 0, 1, 1]);
  // The short name gets its own alias: replaced, but the person is no longer consistent.
  const split = privateScores({ text, mentions, secrets }, "Call [Private 1] on [Private 2] or [Private 3]. [Private 4] agreed.");
  assert.deepEqual([split.recall, split.consistent, split.entities], [1, 2, 3]);
  // A missed last name leaks; a replaced ordinary word costs precision.
  const leak = privateScores({ text, mentions, secrets }, "[Private 9] [Private 1] Lockwood on [Private 2] or [Private 3]. [Private 1] agreed.");
  assert.deepEqual([leak.replaced, leak.leaked, leak.precision], [3, 1, 9 / 10]);
  assert.equal(privateScores({ text, mentions, secrets }, text).leaked, 4);
});

test("private copy fixtures are fictional, and ideal names leave nothing behind", () => {
  for (const hard of [false, true]) {
    const b = privatePages(hard ? 321 : 311, { hard }), text = b.pages.join("\n\n");
    for (const m of b.mentions) assert.equal(text.slice(m.start, m.end), m.text);
    assert.ok(b.mentions.filter((m) => m.type === "email").every((m) => /@example\.(com|org)$/i.test(m.text)));
    assert.ok(b.mentions.filter((m) => m.type === "phone").every((m) => /555[ .-]01\d\d$/.test(m.text)));
    const names = b.mentions.filter((m) => m.type === "person" || m.type === "address").map((m) => m.text);
    const s = privateScores({ ...b, text }, substitute(text, names).copy);
    assert.deepEqual([s.recall, s.leaked, s.precision], [1, 0, 1], hard ? "hard" : "easy");
    // Every form of a name keeps its own alias, so the hard tier cannot be fully consistent.
    if (hard) assert.ok(s.consistency < 1);
    else assert.equal(s.consistency, 1);
  }
});

test("excerpt scores count planted lines kept within the budget", () => {
  const ref = { lines: ["a: x", "b: decision", "c: y", "d: reversal"], planted: [[1, 3]], reversals: [3] };
  assert.deepEqual(excerptScores(ref, [[1, 2]]), { questions: 1, planted: 2, found: 1, kept: 2, recall: 0.5, precision: 0.5, f1: 0.5,
    keptRatio: 15 / 30, reversals: 1, reversalRecall: 0 });
  // The app's selection keeps the closest lines up to the budget.
  const t = chatThread(421, { topics: 5, filler: 120, reversals: true, near: true, ask: true }), rows = passages(t.thread);
  assert.equal(rows.length, t.thread.split("\n").length);
  const vectors = oneHot([t.questions[0], ...rows.map((_, i) => (t.planted[0].includes(i) ? t.questions[0] : "line " + i))]);
  assert.deepEqual([...rankedLines(rows, vectors, 500)].sort((a, b) => a - b), t.planted[0]);
  assert.ok(t.reversals.every((i, q) => i > 0.75 * rows.length && t.planted[q].includes(i)), "reversals come late");
});

test("cluster scores match worked values", () => {
  const same = clusterScores(["a", "a", "b", "b"], [[0, 1], [2, 3]]);
  assert.deepEqual([same.ari, same.vMeasure, same.countError], [1, 1, 0]);
  // Hubert and Arabie's example: two partitions of six items.
  const ex = clusterScores(["x", "x", "x", "y", "y", "y"], [[0, 1], [2, 3], [4, 5]]);
  assert.ok(Math.abs(ex.ari - 0.24242424242424243) < 1e-12, String(ex.ari));
  const one = clusterScores(["a", "a", "b", "b"], [[0, 1, 2, 3]]);
  assert.deepEqual([one.ari, one.homogeneity, one.completeness, one.countError], [0, 0, 1, -1]);
  assert.throws(() => clusterScores(["a", "b"], [[0]]));
  // The app's grouping with ideal vectors recovers the topics.
  const n = noteSet(521, NOTE_SETS.overlapping);
  assert.equal(clusterScores(n.topics, groupNotes(oneHot(n.topics))).ari, 1);
  assert.equal(noteLines(n.text).length, n.topics.length);
  for (const [topic, k] of Object.entries(NOTE_SETS.overlapping)) assert.ok(NOTE_TOPICS[topic].length >= k, topic);
});

test("theme scores read the report the person copies", () => {
  for (const [seed, opts] of [[611, { perTheme: 5 }], [621, { perTheme: 4, hard: true }]]) {
    const e = surveyExport(seed, opts), rows = [], [fields, ...records] = parseCSV(e.csv, rows);
    const { replies, positions } = surveyReplies(records, rows, replyColumn(fields));
    assert.equal(replies.length, e.replies.length, "every nonempty reply is read");
    assert.deepEqual(positions, e.replies.map((r) => r.row), "rows match the spreadsheet");
    const notes = noteLines(replies.join("\n")), byTheme = oneHot(e.replies.map((r) => r.theme));
    const groups = groupNotes(byTheme), report = themeReport(notes, positions, groups, themeTitles(notes, groups), notes.map(() => true));
    const s = themeScores(e.replies, report);
    assert.deepEqual([s.verbatim, s.invented, s.ari, s.headingCounts], [1, 0, 1, 1], "seed " + seed);
    // An altered quote is invented and its reply is no longer quoted.
    const bad = themeScores(e.replies, report.replace(/(Row \d+ · )(\S)/, "$1X$2"));
    assert.deepEqual([bad.verbatim < 1, bad.invented], [true, 1]);
  }
  const hard = surveyExport(621, { perTheme: 4, hard: true }).csv;
  assert.ok(hard.includes('""soon""') && /"[^"\n]*\n[^"]*"/.test(hard) && hard.includes(",3,\r\n"), "CSV quirks present");
});

test("source documents are seeded PDFs with a known page per passage", () => {
  const d = sourceDocument(721, { pages: 12, hard: true });
  assert.deepEqual(d, sourceDocument(721, { pages: 12, hard: true }));
  assert.equal(d.passagePage.length, SOURCE_PASSAGES.length);
  for (const [i, p] of SOURCE_PASSAGES.entries()) {
    const page = d.pages[d.passagePage[i] - 1].join(" ");
    assert.ok(page.includes(p.key), p.key);
    assert.ok(p.key.toLowerCase().includes(p.words), p.words);
    assert.ok(!p.lookalike.toLowerCase().includes(p.words), "look-alike holds the words: " + p.words);
  }
  const pdf = new TextDecoder().decode(textPDF(d.pages));
  assert.match(pdf, /^%PDF-1\.4\n/);
  assert.equal((pdf.match(/\/Type \/Page /g) || []).length, 12);
  const xref = Number(/startxref\n(\d+)/.exec(pdf)[1]);
  assert.equal(pdf.slice(xref, xref + 4), "xref");
  // pdf.js items for one page, as the panel joins them.
  assert.equal(pageText([{ str: "Line one", hasEOL: true }, { str: "two", hasEOL: false }, { str: "end", hasEOL: true }]), "Line one\ntwo end");
  assert.ok(passagesOf([{ name: "p", text: d.pages[0].join("\n") }]).passages.length >= 1);
});

test("text tasks become score records with their seeds and gates", () => {
  const rows = [
    { task: "compare", id: "minilm", scores: [{ name: "easy", seed: 111, f1: 0.3, precision: 0.2, recall: 0.8, falseChanges: 12 }] },
    { task: "client-check", id: "ettin", scores: [{ name: "hard", seed: 221, recall: 0.5, precision: 0.9, nameRecall: 0.4, falseFlags: 1 }] },
    { task: "private-copy", id: "ettin", scores: [{ name: "easy", seed: 311, recall: 0.9, leaked: 2, consistency: 0.8, precision: 1 }] },
    { task: "fit-thread", id: "granite", scores: [{ name: "long-reversals", seed: 421, recall: 0.5, precision: 0.6, keptRatio: 0.03, reversalRecall: 0.4 }] },
    { task: "cluster", id: "bge-micro", scores: [{ name: "overlapping", seed: 521, ari: 0.4, vMeasure: 0.6, countError: -2 }] },
    { task: "feedback", id: "bge-micro", scores: [{ name: "easy", seed: 611, verbatim: 1, invented: 0, ari: 0.5, vMeasure: 0.6, countError: 3 }] },
    { task: "find-source", id: "bge-micro", scores: [{ name: "plain", seed: 711, wordsTop1: 1, wordsMrr: 1, relatedTop1: 0.5, relatedMrr: 0.7 }] },
  ];
  const records = rows.flatMap((row) => benchScores(row, { git: { commit: "abcdef0", dirty: false } }));
  records.forEach(validateScore);
  const by = Object.fromEntries(records.map((r) => [r.check + " " + r.metric, r]));
  assert.equal(by["bench.compare change_f1.easy"].tool, "compare");
  assert.equal(by["bench.cluster topic_count_error.overlapping"].value, 2);
  assert.equal(by["bench.fit-thread kept_ratio.long-reversals"].better, "none");
  assert.equal(by["bench.private-copy leaked.easy"].better, "lower");
  assert.equal(by["bench.find-source top1_words.plain"].seed, 711);
  for (const id of TEXT) assert.ok(records.some((r) => r.tool === id && r.threshold), id + " has a gated record");
  const table = formatScorecard({ results: rows.map((r) => ({ ...r, coldBytes: 1, firstMs: 2, medianMs: 3, deltaMiB: 4,
    scores: r.scores.map((s) => ({ ...s, right: 4, edits: 5, caught: 3, names: 4, groups: 5, topics: 7 })) })) });
  assert.match(table, /Change F1 easy 30\.0% \(4\/5 edits, 12 false\)/);
  assert.match(table, /ARI overlapping 0\.40/);
});
