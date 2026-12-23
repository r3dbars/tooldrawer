// The metric bar for every tool in the registry (scripts/bench/metric-bar.mjs): each tool meets
// every point, or is listed in KNOWN_GAPS with exactly the points it misses.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { TOOL_REGISTRY } from "../src/tools/registry.js";
import { TOOL_METRICS, PENDING } from "../scripts/bench/tool-metrics.mjs";
import { storedRounding, POINTS, KNOWN_GAPS, SHARED, INFO_REASONS, audit, auditTool, benchGroups, binaryFiles, docText, freshCheck, measuredTiers,
  seeded, sharedProblems, unmappedThresholds, DOC } from "../scripts/bench/metric-bar.mjs";
import { benchScores } from "../scripts/bench/scores.mjs";

const read = (f) => readFileSync(new URL("../" + f, import.meta.url), "utf8");
const rows = audit();

test("every live tool meets the metric bar or is listed with exactly the points it misses", () => {
  assert.equal(rows.length, TOOL_REGISTRY.length);
  const wrong = [];
  for (const r of rows) {
    const missed = Object.keys(POINTS).filter((p) => r.fails[p]);
    const listed = KNOWN_GAPS[r.id]?.points ?? [];
    if (missed.join() !== listed.join())
      wrong.push(`${r.id}: misses [${missed}] but KNOWN_GAPS lists [${listed}]` +
        missed.filter((p) => !listed.includes(p)).map((p) => `\n    ${p}: ${r.fails[p].join("; ")}`).join(""));
  }
  assert.deepEqual(wrong, [], "Meet the bar, or take a point off KNOWN_GAPS once it is met:\n  " + wrong.join("\n  "));
});

test("the gap list names live tools with a reason, and only pending tools sit in PENDING", () => {
  const ids = TOOL_REGISTRY.map((t) => t.id);
  for (const [id, gap] of Object.entries(KNOWN_GAPS)) {
    assert.ok(ids.includes(id), "KNOWN_GAPS names a tool that is gone: " + id);
    assert.ok(gap.why?.length > 20, id + ": say why it misses the bar");
    assert.ok(gap.points.length && gap.points.every((p) => p in POINTS), id + ": unknown point");
  }
  // PENDING is empty apart from tools another open change is measuring.
  assert.deepEqual(PENDING.filter((id) => !/PR #\d+/.test(KNOWN_GAPS[id]?.why ?? "")), []);
  // A `same:` entry is allowed only with a task of its own.
  const pointers = Object.entries(TOOL_METRICS).filter(([, e]) => e.same && !e.tasks?.length).map(([id]) => id);
  assert.deepEqual(pointers.filter((id) => !KNOWN_GAPS[id]?.points.includes("listed")), []);
  for (const id of Object.keys(INFO_REASONS)) assert.ok(TOOL_METRICS[id]?.info, id + ": INFO_REASONS for an entry without info");
});

test("nothing binary is committed under scripts/bench", () => {
  assert.deepEqual(binaryFiles(), []);
});

test("the generated audit in the docs is up to date", () => {
  const text = read(DOC);
  assert.equal(docText(text, rows), text, "Run node scripts/bench/metric-bar.mjs --write");
});

// Shared-module proof for the earlier tools whose panels and bench already shared code but had no
// test naming the module. SHARED cites this file for them.
test("voice-mix is the panel's own code in the bench", () => {
  // voice-mix.js: Clean Up Audio keeps some of the original under a voice, in the panel and the bench.
  // The panel runs the mix a few frames at a time. keepVoice runs it at once, to the same samples (tests/voice-mix.test.mjs).
  assert.match(read("src/tools/sound.js"), /import \{ voiceMix \} from "\.\/voice-mix\.js"/);
  assert.match(read("src/tools/voice-mix.js"), /function keepVoice\([^)]*\) \{\s*const mix = voiceMix\(/);
  assert.match(read("scripts/bench/models.mjs"), /import \{ keepVoice \} from "\/voice-mix\.js"/);
  assert.match(read("scripts/bench/models.mjs"), /keepVoice\(output, input, voice, 480\)/);
  const run = read("scripts/bench/run.mjs");
  assert.ok(run.includes('"voice-mix.js"'), "run.mjs serves voice-mix.js");
});

test("tiers come from measured cases, and the hard one is where the tool scores worse", () => {
  const e = (check, metric, median, better = "higher", n = 5) => ({ check, tool: "x", metric, median, better, n, unit: "ratio" });
  const table = (list) => ({ entries: Object.fromEntries(list.map((x, i) => [i, x])) });
  const entry = { tasks: ["x", "x-hard"] };
  const t = measuredTiers("x", entry, table([e("bench.x", "f1.easy", 1), e("bench.x", "f1.hard", 0.6), e("bench.x", "first_ms", 9, "lower"),
    e("bench.x-hard", "wer", 0.4, "lower"), e("bench.x", "f1.unseen", 0.1, "higher", 4)]));
  assert.deepEqual(t.tiers, ["x-hard", "x:easy", "x:hard"]);
  assert.deepEqual(t.hard, ["x:hard"]);
  // Two tiers that score the same leave no room to move.
  assert.deepEqual(measuredTiers("x", entry, table([e("bench.x", "f1.a", 1), e("bench.x", "f1.b", 1)])).hard, []);
});

test("the audit catches unmapped gates, missing seeds, unshared modules and new gaps", () => {
  assert.deepEqual(unmappedThresholds({ thresholds: { "cutout-hard": { "boundary_f.hair": { op: ">=", value: 0.9 } } } }), []);
  assert.match(unmappedThresholds({ thresholds: { "cutout-hard": { "boundary_g.hair": { op: ">=", value: 0.9 } } } })[0], /does not produce/);
  assert.match(unmappedThresholds({ thresholds: { "cutout-hard": { "boundary_f.hair": { op: "<=", value: 0.9 } } } })[0], /better is higher/);
  assert.equal(seeded("scripts/bench/references.mjs"), true);
  assert.equal(seeded("tests/dev-3/cutout.json"), false);
  assert.equal(seeded("scripts/bench/missing.mjs"), false);
  assert.deepEqual(sharedProblems(SHARED.upscale[0]), []);
  const wrong = sharedProblems({ module: "src/tools/photo-detail.js", panel: "src/tools/voice.js", test: "tests/delivery.test.mjs" });
  assert.deepEqual(wrong, ["src/tools/voice.js does not import photo-detail.js", "tests/delivery.test.mjs does not name photo-detail.js"]);
  assert.deepEqual(benchGroups('const groups = {\n  voice: ["kokoro"],\n  "clean-contacts": ["rules", "x"],\n};'),
    { voice: ["kokoro"], "clean-contacts": ["rules", "x"] });
  // A tool with no entry misses every point.
  assert.deepEqual(Object.keys(auditTool("no-such-tool").fails), Object.keys(POINTS));
});

test("fresh records are checked against gates, seeds and the stored noise", () => {
  const git = { commit: "abcdef0", dirty: false };
  const row = { task: "upscale", id: "espcn", firstMs: 1, medianMs: 1, coldBytes: 1,
    scores: [{ name: "text", seed: 51, gainDb: 1.16, psnr: 25.4 }, { name: "shapes", gainDb: 0.5, psnr: 29.0 }] };
  const records = benchScores(row, { git });
  const key = (m) => ["bench.upscale", "upscale", m, records[0].env.host ?? records[0].env.os].join("|");
  const entry = (median, sigma) => ({ unit: "db", better: "higher", n: 5, median, sigma, rel_sigma: sigma / median });
  const table = { v: 1, min_repeats: 5, entries: { [key("psnr_gain_db.text")]: entry(1.16, 0), [key("psnr_gain_db.shapes")]: entry(1.18, 0) } };
  const [r] = freshCheck(records, table);
  assert.equal(r.completed, true);
  assert.deepEqual(r.failed, ["psnr_gain_db.shapes fail"]);
  assert.ok(r.unseeded.includes("psnr_gain_db.shapes") && !r.unseeded.includes("psnr_gain_db.text"));
  assert.equal(r.compared, 2);
  assert.deepEqual(r.outside, ["psnr_gain_db.shapes 0.5 (stored 1.18)"]);
});

test("fresh values match exact stored keys at the table's 6-digit precision", () => {
  const git = { commit: "abcdef0", dirty: false };
  // Full-precision values as the bench writes them; noise.json keeps 6 significant digits.
  const row = { task: "cutout-hard", id: "ormbg", firstMs: 1, medianMs: 1, coldBytes: 1,
    scores: [{ name: "hair", seed: 1, iou: 0.98400912345, alphaMAE: 0.0123456, boundaryF: 1 / 3, falseHoles: 0 }] };
  const records = benchScores(row, { git });
  const host = records[0].env.host ?? records[0].env.os;
  const key = (m) => ["bench.cutout-hard", "cutout", m, host].join("|");
  const exact = (median) => ({ unit: "ratio", better: "higher", n: 5, median, sigma: 0, rel_sigma: 0, exact: true });
  const entries = { [key("iou.hair")]: exact(0.984009), [key("alpha_mae.hair")]: exact(0.0123456),
    [key("boundary_f.hair")]: exact(0.333333), [key("false_holes.hair")]: exact(0) };
  const [r] = freshCheck(records, { v: 1, min_repeats: 5, entries });
  assert.equal(r.compared, 4);
  assert.deepEqual(r.outside, []);
  // A real move in the 5th digit is still caught.
  const moved = freshCheck(records, { v: 1, min_repeats: 5, entries: { ...entries, [key("iou.hair")]: exact(0.98402) } })[0];
  assert.deepEqual(moved.outside, ["iou.hair 0.98400912345 (stored 0.98402)"]);
  // Half a unit of the 6th significant digit: 13952500 is stored to the hundred, 0.984009 to 1e-6.
  assert.ok(Math.abs(storedRounding(13952500) - 50) < 1e-9);
  assert.ok(Math.abs(storedRounding(0.984009) - 5e-7) < 1e-11);
});
