// Offline checks for the document, OCR and data tool metrics: their seeded references, scorers,
// the panel modules the benchmark shares, and the YouTube task, which runs in Node.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { textKey, boxIoU, covered, boxMatch, setScores, wordBoxHits, ticketSections, ticketScores, leftOutPairs, formScores,
  cueScores, redactScores, estimateScores, CUE_START_MS } from "../scripts/bench/quality-docs.mjs";
import { scanPages, ticketScreens, estimateBids, ESTIMATE_ITEMS, handwritingLines, formAnswers, FORM_SETS, FORM_LOCKED, captionCues,
  chartLayout, PAGE, redactDocument } from "../scripts/bench/references-docs.mjs";
import { ticketReport } from "../src/tools/ticket-report.js";
import { estimateItems, itemList, compareLines } from "../src/tools/estimate-compare.js";
import { OCR, ocrMirror, ocrOutput } from "../src/tools/ocr-settings.js";
import { code, body, declares, assertCalls } from "./shared-code.mjs";
import { assertImported } from "./shared-code.mjs";
import { fieldKey } from "../src/tools/form-fill.js";
import { figureCrops } from "../src/tools/figure-crops.js";
import { padded, autoMasks } from "../src/tools/redact-masks.js";
import { captionTranscript, fmtPad } from "../src/tools/caption-transcript.js";
import { mask } from "../src/tools/formats.js";
import { cases as youtubeCases, run as youtubeRun, transcriptScores } from "../scripts/bench/tasks/youtube.mjs";
import { TOOL_METRICS, PENDING, SHIPPED } from "../scripts/bench/tool-metrics.mjs";
import { benchScores } from "../scripts/bench/scores.mjs";
import { validateScore } from "../scripts/loop/contracts.mjs";

const git = { commit: "abcdef0", dirty: false };
const read = (f) => readFileSync(f, "utf8");
const TASKS = ["searchable-pdf", "support-ticket", "compare-estimates", "handwriting", "fill-forms", "charts", "redact", "youtube"];

test("box, set and word scores", () => {
  assert.equal(boxIoU([0, 0, 10, 10], [0, 0, 10, 10]), 1);
  assert.equal(boxIoU([0, 0, 10, 10], [5, 0, 10, 10]), 50 / 150);
  assert.equal(boxIoU([0, 0, 10, 10], [20, 20, 5, 5]), 0);
  assert.equal(covered([0, 0, 10, 10], [[0, 0, 5, 10]]), 0.5);
  assert.equal(covered([0, 0, 10, 10], [[-5, -5, 30, 30]]), 1);
  const m = boxMatch([[0, 0, 10, 10], [50, 50, 10, 10]], [[1, 0, 10, 10], [0, 0, 10, 10], [200, 200, 5, 5]]);
  assert.deepEqual([m.matched, m.precision, m.recall, m.meanIoU], [1, 1 / 3, 1 / 2, 1]);
  assert.equal(boxMatch([], []).f1, 1);
  assert.deepEqual(setScores(["a", "b"], ["b", "c"]), { expected: 2, found: 2, right: 1, precision: 0.5, recall: 0.5, f1: 0.5 });
  const hits = wordBoxHits([["Dock", [0, 0, 40, 10]], ["dock.", [100, 0, 40, 10]], ["up", [0, 20, 20, 10]]],
    [{ text: "dock", box: [101, 0, 40, 10] }, { text: "Dock", box: [0, 1, 40, 10] }, { text: "up", box: [60, 20, 20, 10] }]);
  assert.equal(hits.hits, 2);
  assert.equal(textKey("Save-changes!"), "savechanges");
});

test("support ticket scores read the panel's own report", () => {
  const screens = [
    { button: "Save changes", error: null, private: ["avery.okafor@example.com"] },
    { button: "Confirm card", error: "Payment failed: card declined", private: ["(555) 014-3291"] },
  ];
  const sections = ["Billing\nSave changes\nSigned in as avery.okafor@example.com", "Payment failed: card declined\nRetry failed payments automatically\nConfirm card\nCall (555) 014-3291"].map(mask);
  const { text, errors } = ticketReport(sections);
  assert.ok(errors.includes("2. Payment failed: card declined"));
  const parts = ticketSections(text);
  assert.equal(parts.steps.length, 2);
  assert.match(parts.steps[1], /^Payment failed/);
  const s = ticketScores(screens, text);
  assert.equal(s.stepRecall, 1);
  assert.equal(s.errorRecall, 1);
  // Precision is the planted error's share of whatever the report puts under Observed.
  assert.equal(s.errorPrecision, 1 / errors.length);
  assert.equal(s.maskRecall, 1);
  // A misread email is absent from the report but not masked: it does not count.
  const misread = ticketScores(screens, ticketReport(["Save changes\nSigned in as avery.okafor@exarnple.com", sections[1]]).text);
  assert.deepEqual([misread.leaked, misread.masked, misread.maskRecall], [0, 1, 0.5]);
  // A report with nothing masked and nothing private in it masks nothing.
  assert.equal(ticketScores(screens, ticketReport(["Save changes", "Confirm card"]).text).maskRecall, 0);
  // A step in the wrong place counts as found but out of order; an unmasked email is a leak.
  const swapped = ticketScores(screens, ticketReport(["Confirm card", "Save changes avery.okafor@example.com"]).text);
  assert.equal(swapped.stepRecall, 0);
  assert.equal(swapped.orderAccuracy, 0);
  assert.equal(swapped.leaked, 1);
});

test("estimate scores read the panel's own items and comparison", () => {
  const pages = [
    { name: "bid-0", text: "North Builders\nEstimate 1042\nInstallation $250.00\nDelivery included\nCleanup not included" },
    { name: "bid-1", text: "South Builders\nDelivery $40.00\nSite clean-up $90.00" },
  ];
  assert.deepEqual(estimateItems(pages), ["estimate", "installation", "delivery", "cleanup", "site clean"]);
  const left = leftOutPairs(compareLines(pages, ["installation", "delivery", "cleanup"]), ["installation", "delivery", "cleanup"], 2);
  assert.deepEqual([...left].sort(), ["cleanup|0", "cleanup|1", "installation|1"]);
  // Several matching lines in one bid: one listed line is enough.
  const twice = leftOutPairs(compareLines([{ name: "bid-0", text: "Delivery extra\nDelivery $10" }], ["delivery"]), ["delivery"], 1);
  assert.equal(twice.size, 0);
  // The scorer reads the panel's own suggested list: "site clean" names the cleanup item.
  const bids = [
    { lines: [{ item: "installation", status: "priced", text: "Installation $250.00" }, { item: "delivery", status: "included", text: "Delivery included" },
      { item: "cleanup", status: "excluded", text: "Cleanup not included" }] },
    { lines: [{ item: "installation", status: "absent" }, { item: "delivery", status: "priced", text: "Delivery $40.00" },
      { item: "cleanup", status: "priced", text: "Site clean-up $90.00" }] },
  ];
  const run = (texts) => {
    const p = texts.map((text, i) => ({ name: "bid-" + i, text })), items = estimateItems(p), names = itemList(items.join("\n"));
    return estimateScores(bids, { items, names, text: compareLines(p, names) }, ["installation", "delivery", "cleanup", "permit fee"]);
  };
  const clean = run(["Installation $250.00\nDelivery included\nCleanup not included", "Delivery $40.00\nSite clean-up $90.00"]);
  assert.equal(clean.itemRecall, 1);
  assert.equal(clean.itemPrecision, 1, "\"site clean\" is the cleanup item");
  assert.equal(clean.leftRecall, 1);
  // "cleanup" shows Unclear for bid-1 (it says "Site clean-up"): one false flag the person would see.
  assert.equal(clean.leftPrecision, 2 / 3);
  // A misread item name changes the list and the comparison, so OCR quality moves the score.
  const misread = run(["lnstallation $250.00\nDelivery included\nCleanup not included", "Delivery $40.00\nSite clean-up $90.00"]);
  assert.ok(misread.leftF1 < clean.leftF1 && misread.itemF1 < clean.itemF1);
});

test("form scores count right fields, shared answers and untouched fields", () => {
  const forms = [[["name", "Full name"], ["email", "Email"]], [["name", "full_name"], ["emergencyName", "Name"]]];
  const answers = { name: "Avery Okafor", email: "a@example.com", emergencyName: "Wren Ashby" };
  const cards = [[[0, "Full name"], [1, "full_name"]], [[0, "Email"]], [[1, "Name"]]];
  const typed = [{ "Full name": "Avery Okafor", Email: "a@example.com" }, { full_name: "Avery Okafor", Name: "Avery Okafor" }];
  const saved = typed;
  const s = formScores({ answers, forms, cards, typed, saved, locked: [["Received", "Received"], ["F-1", ""]] });
  assert.equal(s.fieldMatch, 3 / 4);
  assert.equal(s.exactRate, 1);
  assert.equal(s.reuseRecall, 1);
  assert.equal(s.mergePrecision, 1);
  assert.equal(s.untouched, 0.5);
  assert.equal(fieldKey("Full.Name"), fieldKey("full_name"));
  // A field the panel left alone keeps its value: untouched counts locked fields still equal.
  assert.equal(formScores({ answers, forms, cards, typed, saved, locked: [["F-1", "F-1"], ["", "Avery Okafor"]] }).untouched, 0.5);
});

test("cue, transcript and redaction scores", () => {
  const ref = [{ ms: 1000, text: "welcome back" }, { ms: 3000, text: "sand the edges" }];
  const s = cueScores(ref, [{ ms: 1000, text: "welcome back" }, { ms: 2000, text: "welcome back" }, { ms: 3100, text: "sand the  edges" }]);
  assert.deepEqual([s.matched, s.exactRate, s.extra, s.startMaeMs], [2, 0.5, 1, 50]);
  // The right words at the wrong time (a rolling copy 2 s late) are not the cue.
  const late = cueScores(ref, [{ ms: 3000, text: "welcome back" }, { ms: 3100, text: "sand the edges" }]);
  assert.deepEqual([late.matched, late.textMatchRate, late.startMaeMs], [1, 1, 100]);
  const t = transcriptScores(ref, captionTranscript(ref.map((c) => ({ ...c }))));
  assert.deepEqual([t.wer, t.stampErrorS], [0, 0]);
  assert.equal(fmtPad(3725), "62:05");
  assert.equal(transcriptScores(ref, "[1:00:01] welcome back\n[00:03] sand the edges").stampErrorS, 3600 / 2);
  const words = [{ box: [10, 10, 40, 10], span: 0 }, { box: [60, 10, 40, 10], span: 0 }, { box: [10, 40, 40, 10], span: null }];
  assert.deepEqual(redactScores(words, [[5, 5, 100, 20]]), { spans: 1, hidden: 1, spanRecall: 1, coveredWords: 2, wordPrecision: 1, masks: 1 });
  assert.equal(redactScores(words, [[5, 5, 50, 50]]).spanRecall, 0);
});

test("document references are seeded, fictional and in bounds", () => {
  assert.deepEqual(scanPages(101, { pages: 2, paragraphs: 3 }), scanPages(101, { pages: 2, paragraphs: 3 }));
  for (const [seed, opts] of [[111, { screens: 4, errors: 1, distractors: false }], [113, { screens: 5, errors: 2, distractors: true }]]) {
    const screens = ticketScreens(seed, opts);
    assert.equal(screens.length, opts.screens);
    assert.equal(screens.filter((s) => s.error).length, opts.errors);
    assert.ok(screens.every((s) => /@example\.(com|org|net)$/.test(s.private[0]) && s.private.slice(1).every((p) => /^\(555\) /.test(p))));
    assert.ok(!screens[0].error, "the first screen is where the person starts");
  }
  for (const bid of estimateBids(123, { bids: 4, items: 8, reworded: 0.6 }))
    assert.ok(bid.lines.every((l) => ESTIMATE_ITEMS.includes(l.item) && (l.status === "absent") === !l.text));
  assert.equal(new Set(handwritingLines(131, 6)).size, 6);
  for (const set of Object.values(FORM_SETS)) for (const fields of set) assert.equal(new Set(fields.map(([, n]) => n)).size, fields.length);
  const answers = formAnswers(143, { accents: true });
  for (const set of Object.values(FORM_SETS)) for (const [key] of set.flat()) assert.ok(answers[key], key);
  assert.ok(FORM_LOCKED.every(([n]) => !Object.values(FORM_SETS).flat(2).includes(n)));
  // Every answer is in the Latin-1 range Helvetica can write, apart from the curly apostrophe.
  assert.ok(Object.values(answers).every((v) => [...v].every((c) => c.charCodeAt(0) < 256 || c === "’")));
  const cues = captionCues(173, { cues: 24, start: 3590, entities: true, overlap: true });
  assert.ok(cues.some((c, i) => i && c.ms < cues[i - 1].end), "the hard tier overlaps");
  assert.ok(cues[0].ms < 3600000 && cues.at(-1).ms > 3600000, "the hard tier crosses an hour");
  for (const [seed, opts] of [[151, { columns: 1, figures: 2, scale: 0.8 }], [153, { columns: 2, figures: 6, scale: 0.7 }]]) {
    const { items } = chartLayout(seed, opts);
    assert.ok(items.length >= opts.figures - 1);
    for (const { box: [x, y, w, h] } of items) assert.ok(x >= 0 && y >= 150 && x + w <= PAGE.width && y + h <= PAGE.height - 80);
    for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) assert.equal(boxIoU(items[i].box, items[j].box), 0);
  }
  const doc = redactDocument(163, { labeled: true, bare: true, split: true });
  for (const s of doc.spans) assert.ok(doc.lines[s.line].includes(s.text), s.text);
  assert.ok(doc.spans.length >= 10);
});

test("the panel's private-text rule finds the labeled details and misses the planted hard ones", () => {
  // Offline view of what Redact can find: each line as one OCR line with one word box per word.
  const masked = (doc) => {
    const lines = doc.lines.map((text, i) => ({ text, bbox: { x0: 0, y0: i * 30, x1: 500, y1: i * 30 + 20 }, words: [] }));
    const boxes = autoMasks(lines);
    return doc.spans.filter((s) => boxes.some((b) => b[1] === lines[s.line].bbox.y0 - 5)).map((s) => s.text);
  };
  const easy = redactDocument(161, { labeled: true, bare: false, split: false });
  assert.equal(masked(easy).length, easy.spans.length);
  const hard = redactDocument(163, { labeled: true, bare: true, split: true });
  const found = masked(hard);
  // The labeled half of the hard letter is found; the bench measures the rest.
  assert.ok(found.length >= 5 && found.length <= hard.spans.length, String(found.length));
  assert.deepEqual(padded({ x0: 10, y0: 20, x1: 30, y1: 40 }), [5, 15, 30, 30]);
});

test("figure crops keep the panel's labels, threshold, padding and overlap rule", () => {
  const rows = [1, 0.9, 100, 100, 500, 400, 8, 0.8, 600, 100, 1000, 300, 2, 0.95, 0, 0, 1200, 80, 18, 0.3, 0, 500, 300, 700,
    1, 0.7, 110, 110, 480, 390];
  const crops = figureCrops(rows, 1224, 1584);
  assert.deepEqual(crops.map((c) => c.kind), ["Figure", "Table"]);
  assert.deepEqual(crops[0].box, [80, 80, 440, 340]);
  assert.deepEqual(figureCrops([1, 0.9, 1200, 1500, 1224, 1584], 1224, 1584)[0].box, [1180, 1480, 44, 104]);
});

test("the YouTube task scores the app's parsers offline and meets its gates", async () => {
  const names = youtubeCases().map((c) => c.name);
  assert.deepEqual(names.filter((n) => n.startsWith("easy")), ["easy-json3-web", "easy-json3-cli", "easy-vtt", "easy-srt", "easy-transcript"]);
  const row = { task: "youtube", id: SHIPPED.youtube, ...(await youtubeRun({ fixtureHashes: {} })) };
  const records = benchScores(row, { git });
  records.forEach(validateScore);
  const failing = records.filter((r) => r.verdict === "fail").map((r) => r.metric);
  assert.deepEqual(failing, []);
  assert.ok(records.filter((r) => r.threshold).length >= 6);
  // Easy tracks come back exactly in every format.
  for (const s of row.scores.filter((s) => s.name.startsWith("easy"))) assert.deepEqual([s.exactRate, s.wer, s.startMaeMs], [1, 0, 0], s.name);
});

test("the document metrics are registered with gates, and their panels share the bench's modules", () => {
  for (const task of TASKS) {
    assert.ok(!PENDING.includes(task), task + " is still pending");
    assert.deepEqual(TOOL_METRICS[task].tasks, [task]);
    assert.ok(Object.keys(TOOL_METRICS[task].thresholds[task]).length >= 2, task + " has gates");
    assert.ok(SHIPPED[task], task);
  }
  assert.ok(!TOOL_METRICS.redact.same, "Redact has its own task");
  const uses = {
    "src/tools/workflow-images.js": ["./searchable-pdf.js", "./form-fill.js"],
    "src/tools/workflow-text.js": ["./estimate-compare.js", "./ticket-report.js"],
    "src/tools/visual.js": ["./figure-crops.js"],
    "src/tools/documents.js": ["./redact-masks.js"],
    "src/tools/transcribe.js": ["./caption-transcript.js"],
  };
  for (const [file, mods] of Object.entries(uses)) for (const mod of mods) assert.ok(read(file).includes('from "' + mod + '"'), file + " imports " + mod);
  const bench = read("scripts/bench/tasks/docs.mjs"), run = read("scripts/bench/run.mjs");
  for (const mod of ["searchable-pdf", "ticket-report", "estimate-compare", "form-fill", "figure-crops", "redact-masks"]) {
    assert.ok(bench.includes('from "/' + mod + '.js"'), "bench imports " + mod);
    assert.ok(run.includes('"' + mod + '.js"'), "run.mjs serves " + mod);
  }
  // The models run in the app's own worker programs, and YouTube in the app's own parsers.
  assert.match(run, /workflowScript\("handwriting", modelFiles\)/);
  assert.match(run, /visualWorker\.toString\(\)[\s\S]*sources\.charts/);
  const yt = read("scripts/bench/tasks/youtube.mjs");
  for (const mod of ["src/worker/youtube.js", "packages/tooldrawer/src/tools/youtube.mjs", "src/tools/pasted-captions.js", "src/tools/caption-transcript.js"])
    assert.ok(yt.includes(mod), "YouTube task uses " + mod);
  // The panel's handwriting worker, OCR settings and pinned libraries.
  assert.match(read("src/tools/inference.js"), /return new Blob\(\[workflowScript\(type, models\)\]/);
  for (const pin of ["pdf-lib@1.17.1/dist/pdf-lib.esm.min.js", "pdfjs-dist@5.4.624/"]) assert.ok(bench.includes(pin) && read("src/tools/" + (pin.startsWith("pdf-lib") ? "workflow-kit.js" : "local-vision.js")).includes(pin), pin);
});

// Each panel step and its bench copy call the shared functions with the same inputs, write no
// threshold inline and keep no local copy of a shared name; the OCR panels and the bench read
// text with the same Tesseract settings from ocr-settings.js.
const DOC_SHARED = ["searchablePdf", "ticketReport", "errorLines", "estimateItems", "itemList", "compareLines", "fieldKey",
  "signedForm", "fillableFields", "fillForm", "figureCrops", "autoMasks", "paintMasked", "padded", "OCR", "ocrMirror",
  "ocrOutput"];
test("each document panel step calls the shared code the benchmark scores", () => {
  const images = code("src/tools/workflow-images.js"), text = code("src/tools/workflow-text.js"), visual = code("src/tools/visual.js");
  const documents = code("src/tools/documents.js"), vision = code("src/tools/local-vision.js");
  const bench = code("scripts/bench/tasks/docs.mjs"), models = code("scripts/bench/models.mjs");
  for (const [src, where] of [[images, "workflow-images.js"], [text, "workflow-text.js"], [visual, "visual.js"], [documents, "documents.js"],
    [vision, "local-vision.js"], [bench, "tasks/docs.mjs"], [models, "models.mjs"]])
    for (const name of DOC_SHARED) assert.ok(!declares(src, name), `${where} defines its own ${name}; import the shared one`);
  for (const [src, where] of [[images, "workflow-images.js"], [text, "workflow-text.js"], [visual, "visual.js"], [documents, "documents.js"],
    [vision, "local-vision.js"], [bench, "tasks/docs.mjs"], [models, "models.mjs"]])
    assertImported(src, DOC_SHARED, where);
  // Grab's alpha matte is also called mask in visual.js, so the private-text mask is checked where it is used.
  for (const [src, where] of [[text, "workflow-text.js"], [documents, "documents.js"], [bench, "tasks/docs.mjs"]])
    assert.ok(!declares(src, "mask"), where + " defines its own mask; import the shared one");

  // Searchable PDF: the OCR'd pages go through the shared writer.
  assertCalls(body(images, "searchable"), "searchablePdf", "lib, ready, job.signal", "Searchable PDF");
  assertCalls(body(bench, "searchableAdapter"), "searchablePdf", "lib, ready", "bench searchableAdapter()");

  // Support Ticket: each section masked as the editor starts, then the shared report.
  const assemble = body(text, "assemble");
  assertCalls(assemble, "mask", "p.text", "Support Ticket sections");
  assertCalls(assemble, "ticketReport", "chosen.map((p) => p.area.value)", "Support Ticket report");
  const ticket = body(bench, "ticketAdapter");
  assertCalls(ticket, "mask", "(await read(await toPng(c))).trim()", "bench ticketAdapter()");
  assertCalls(ticket, "ticketReport", "sections", "bench ticketAdapter()");

  // Compare Estimates: the suggested list, read back from the editor, then the comparison.
  const estimates = body(text, "estimates");
  assertCalls(estimates, "estimateItems", "pages", "Compare Estimates");
  assertCalls(estimates, "itemList", "terms.value", "Compare Estimates");
  assertCalls(estimates, "compareLines", "pages, items", "Compare Estimates");
  const bids = body(bench, "bidsAdapter");
  assertCalls(bids, "estimateItems", "pages", "bench bidsAdapter()");
  assertCalls(bids, "itemList", 'items.join("\\n")', "bench bidsAdapter()");
  assertCalls(bids, "compareLines", "pages, names", "bench bidsAdapter()");
  assert.ok(!/ESTIMATE_ITEMS/.test(bids), "the bench compares the panel's own list, not the reference items");

  // Fill Forms: signed check, the fillable fields grouped by fieldKey, then fillForm.
  const forms = body(images, "forms"), formsBench = body(bench, "formsAdapter");
  for (const [src, where] of [[forms, "Fill Forms"], [formsBench, "bench formsAdapter()"]]) {
    assertCalls(src, "signedForm", "lib, form", where);
    assertCalls(src, "fillableFields", "lib, form", where);
    assertCalls(src, "fieldKey", "name", where);
    assertCalls(src, "fillForm", /^lib, /, where);
    assert.ok(!/isReadOnly|isPassword|getName\(\)\)?\.match|test\(\w+\.getName/.test(src), where + " filters fields itself");
  }

  // Charts: the model's rows through figureCrops at the page size.
  assertCalls(body(visual, "charts"), "figureCrops", "await infer(c), c.width, c.height", "Charts");
  assertCalls(body(bench, "chartsAdapter"), "figureCrops", "await run(await createImageBitmap(c)), c.width, c.height", "bench chartsAdapter()");

  // Redact: the suggested masks from the OCR lines, painted by the shared painter.
  assertCalls(body(documents, "documentTool"), "autoMasks", "lines", "Redact masks");
  assertCalls(body(documents, "redact"), "paintMasked", "g, p.canvas, p.boxes", "Redact export");
  const redact = body(bench, "redactAdapter");
  assertCalls(redact, "autoMasks", "lines", "bench redactAdapter()");
  assertCalls(redact, "paintMasked", "out, page, boxes", "bench redactAdapter()");

  // OCR: the same runtime, language file, engine, parameters and output for panel and bench.
  const load = body(vision, "loadOCR"), ocr = body(models, "ocr");
  for (const [src, where] of [[load, "loadOCR()"], [ocr, "bench ocr()"]]) {
    assertCalls(src, "import", "cdn + OCR.runtime", where);
    assert.match(src, /createWorker\(OCR\.lang, OCR\.oem, \{/, where + " starts Tesseract with the shared language and engine");
    assertCalls(src, "ocrMirror", /sha256|hash/, where);
    assert.match(src, /setParameters\(OCR\.params\)/, where + " sets the shared parameters");
    // The telemetry label names the runtime version; the file it loads comes from OCR.runtime.
    assert.ok(!/tesseract\.js@[^"]*\/dist|preserve_interword|models\.tooldrawer\.app/.test(src), where + " writes an OCR setting inline");
  }
  assert.match(vision, /recognize\(input, \{\}, ocrOutput\(blocks\)\)/);
  assert.match(ocr, /recognize\(input, \{\}, ocrOutput\(false\)\)/);
  assert.match(ocr, /recognize\(input, \{\}, ocrOutput\(true\)\)/);
});

test("the shared document settings keep the values the gates were measured with", () => {
  assert.deepEqual(OCR, { runtime: "tesseract.js@6.0.1/dist/tesseract.esm.min.js", lang: "eng", oem: 1, params: { preserve_interword_spaces: "1" } });
  assert.equal(ocrMirror("ab"), "https://models.tooldrawer.app/v1/ab");
  assert.deepEqual(ocrOutput(true), { text: true, blocks: true });
  assert.deepEqual(itemList(" a \n\n b\n"), ["a", "b"]);
  assert.equal(fieldKey("Full.Name"), fieldKey("full_name"));
  assert.equal(CUE_START_MS, 500);
});

test("document task rows become valid score records", () => {
  const rows = [
    { task: "searchable-pdf", id: "tesseract-pdf", scores: [{ name: "clean", seed: 101, cer: 0.01, pagesOk: 1, wordHitRate: 0.97, meanIoU: 0.8 }] },
    { task: "support-ticket", id: "tesseract-ticket", scores: [{ name: "light", seed: 111, fieldF1: 1, stepRecall: 1, orderAccuracy: 1, errorPrecision: 1, errorRecall: 1, maskRecall: 1 }] },
    { task: "redact", id: "tesseract-redact", scores: [{ name: "labeled", seed: 161, spanRecall: 1, wordPrecision: 0.6, legible: 0, exportClean: 1 }] },
    { task: "charts", id: "doclayout", scores: [{ name: "one-column", seed: 151, f1: 1, precision: 1, recall: 1, meanIoU: 0.8 }] },
  ];
  for (const row of rows) {
    const records = benchScores(row, { git });
    records.forEach(validateScore);
    assert.ok(records.every((r) => r.check === "bench." + row.task && r.tool === row.task));
    assert.ok(records.some((r) => r.seed === row.scores[0].seed));
  }
});
