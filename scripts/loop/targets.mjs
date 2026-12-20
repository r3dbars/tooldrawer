#!/usr/bin/env node
// Hill-climb targets: for each tool, one number worth improving, the command that measures it
// cheaply and the same way every time, and where a fixer should look. An autonomous loop picks
// the target with the most headroom, gives a fixer its scope and notes, and keeps the fix only
// when `npm run score -- compare <base> <head>` passes. See docs/agent-loop.md, "Hill-climb targets".
//
//   npm run loop:targets                         list targets, ranked by the scores stored at HEAD
//   npm run loop:targets -- --measure            run every score command at HEAD, save, rank
//   npm run loop:targets -- --measure --only id,id --repeat 2 --cheap
//   options: --commit <sha> rank another commit's stored scores   --json   --no-save
//
// A target:
//   id       stable label, used by --only and in briefs
//   tool     tool id (or MCP tool name) the score belongs to, null for app-wide values
//   kind     speed | size | quality | reliability
//   check, metric, better   the score record it reads (scripts/loop/contracts.mjs)
//   goal     the value a fix aims for; headroom is the normalized distance to it
//   score    shell command that appends score records to dist/scores at HEAD
//   repro    optional command that shows the problem by itself
//   heavy    true when the command needs a heavy-job slot (Chrome, bench:models)
//   minutes  rough wall time of `score` on a quiet machine
//   scope    files a fixer should read first. Changing anything else needs a reason
//   notes    where the headroom likely is, never the fix itself
//   guard    required for quality targets: the held-out check(s) a fix must not make worse, one
//            { check, metric, tool?, better?, score, tolerance?, paths } or a list. The target's own cases
//            are the tuning set a fixer may see; a guard is built from other seeds or sentence
//            templates (scripts/bench/guards.mjs) or is a sealed query set, scored by the same code.
//            score runs only after the fixer stops; paths are never shown to it and never editable
//            (guardPaths, protectedPaths). A guard holds when its value is no worse than the base's
//            by more than tolerance (default 0, the bench and discovery values repeat exactly).
//
// Records hold fixed labels and numbers only, as everywhere in the loop.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { BETTER, LABEL, gitState } from "./contracts.mjs";
import { budgetFor, budgetTolerance, BUDGETS } from "./budgets.mjs";
import { loadScores, loopHome } from "./history.mjs";
import { DISCOVERY_SETS } from "../../tests/discovery-bench.mjs";

export const ROOT = fileURLToPath(new URL("../../", import.meta.url));
export const KINDS = ["speed", "size", "quality", "reliability"];

// Shared score commands. A command named by several targets runs once per measure.
const discovery = set => "node tests/discovery-bench.mjs --set " + set;
const PAGE_BYTES = "npm run build:ui && node scripts/loop/page-bytes.mjs --pages home,voice,transcribe,cutout";
// mcp-perf writes its own score records (scripts/loop/gate-scores.mjs).
const MCP_SERVER = "npm run build:ui && node scripts/bench/mcp-perf.mjs --only server,init --iterations 50 --cold-reps 5 " +
  "--out dist/mcp-perf/targets-server.json";
const MCP_APP = "npm run build:ui && node scripts/bench/mcp-perf.mjs --only app --runs 3 --rates 1 --out dist/mcp-perf/targets-app.json";
const bench = task => `npm run bench:models -- --run --shipped ${task}`;

// Guards. A bench guard scores the task's guard set (bench:models --guard) under check
// guard.bench.<task>, with the metric of the same name as the target's. Discovery guards are the
// sealed query sets (docs/search-measurement.md): scored, never tuned on, never in the word model.
export const GUARD_FILES = ["scripts/bench/guards.mjs"];
export const SEALED_SETS = ["holdout-v3", "adversarial-v2"];
const benchGuard = (task, metric, { tolerance = 0, better } = {}) => ({ check: "guard.bench." + task, metric, tolerance,
  ...(better && { better }), score: `npm run bench:models -- --run --guard ${task}`, paths: GUARD_FILES });
const SEALED_SCORE = SEALED_SETS.map(discovery).join(" && ");
const sealedGuards = tool => [
  ...SEALED_SETS.map(set => ({ check: "discovery", tool, metric: set.replace("-", "_") + "_top1_rate", score: SEALED_SCORE,
    paths: SEALED_SETS.map(s => `tests/${s}/`) })),
  ...SEALED_SETS.map(set => ({ check: "discovery", tool: null, metric: set.replace("-", "_") + "_top1_rate", score: SEALED_SCORE,
    paths: SEALED_SETS.map(s => `tests/${s}/`) })),
];

export const TARGETS = [
  // ---------------------------------------------------------------- quality
  {
    id: "blur-faces-recall", tool: "blur-faces", kind: "quality",
    check: "bench.blur-faces", metric: "face_recall", better: "higher", goal: 1,
    score: bench("blur-faces"), heavy: true, minutes: 2,
    // Catch a worse mask on one kind of photo even when total recall rises.
    guard: [benchGuard("blur-faces", "face_recall"), ...["one", "group", "small-tilted"].flatMap(name =>
      ["face_recall", "iou"].map(key => {
        const metric = key + "." + name;
        const budget = budgetFor({ check: "bench.blur-faces", metric });
        return benchGuard("blur-faces", metric, { tolerance: budgetTolerance(budget, 0) });
      }))],
    scope: ["src/tools/face-tiles.js", "src/tools/workflow-images.js", "scripts/bench/tool-fixtures.mjs"],
    notes: "Share of the 11 seeded faces (one, a group of four, six small tilted ones) covered by a mask. " +
      "The bench runs the app's own detectTiled, so tiling, merging, thresholds and padding in face-tiles.js move this score. " +
      "Two of the six small tilted faces (50-90 px) are still missed; a missed face is a privacy miss, so the goal is every " +
      "face. Keep repeat_ms under its 100 ms budget and face_recall.one and .group at 1.",
  },
  {
    id: "receipts-small-f1", tool: "missing-receipts", kind: "quality",
    check: "bench.missing-receipts", metric: "cell_f1.small", better: "higher", goal: 0.9,
    score: bench("missing-receipts"), guard: benchGuard("missing-receipts", "cell_f1.small"), heavy: true, minutes: 2,
    scope: ["src/tools/formats.js", "src/tools/workflow-tables.js"],
    notes: "Merchant, date and total read from four small, grainy receipts. The bench scores the app's receipt() parser on the " +
      "shipped OCR text, so the parser's tolerance for OCR slips (digits read as letters, split totals, date formats) is " +
      "what an app-code fix can move. The OCR model itself is out of scope. Keep cell_f1.clean at its 0.95 gate.",
  },
  {
    id: "spreadsheet-dense-f1", tool: "spreadsheet", kind: "quality",
    check: "bench.spreadsheet", metric: "cell_f1.dense", better: "higher", goal: 0.95,
    score: bench("spreadsheet"), guard: benchGuard("spreadsheet", "cell_f1.dense"), heavy: true, minutes: 2,
    scope: ["src/tools/formats.js", "src/tools/workflow-tables.js"],
    notes: "Cell F1 on a dense 12-row table at 15 px with stripes and grain. The bench scores the app's tableRows() on the " +
      "OCR word boxes, so column splitting and row grouping from box positions is where the headroom is (exact rows are " +
      "under half). Keep cell_f1.clean at 1.",
  },
  {
    id: "caption-word-timing", tool: "caption", kind: "quality",
    check: "bench.caption", metric: "word_mean_ms.clean", better: "lower", goal: 100,
    score: bench("caption"), guard: [benchGuard("caption", "word_mean_ms.clean"),
      benchGuard("caption", "word_match.clean", { better: "higher" })], heavy: true, minutes: 4,
    scope: ["src/tools/inference.js"],
    notes: "Mean word start/end error against synthesized words with known times (also covers Clip, Bleep and Edit Audio). " +
      "The bench runs the app's alignTokenTimes and trimPauses on Whisper's word spans, which run edge to edge and absorb " +
      "the pauses between words. Keep word_match.clean at 0.8 or more.",
  },
  {
    id: "transcribe-hard-wer", tool: "transcribe", kind: "quality",
    check: "bench.transcribe-hard", metric: "wer_hard", better: "lower", goal: 0.35,
    score: bench("transcribe-hard"), guard: benchGuard("transcribe-hard", "wer_hard"), heavy: true, minutes: 3,
    scope: ["src/tools/transcribe-chunks.js", "src/tools/moonshine-js/transcriber.js", "scripts/bench/models.mjs"],
    notes: "Pooled WER on 27-55 s clips with two voices, babble and 0 dB noise. Most of the error is repetition loops that run " +
      "to the token cap. The bench runs the app's speechCuts; anything else the app does to a chunk's text only counts once " +
      "the bench calls that same shared function (as Blur Faces does with face-tiles.js). Keep wer.clean of the transcribe task.",
  },
  {
    id: "translate-hard-chrf", tool: "translate-subtitles", kind: "quality",
    check: "bench.translate-subtitles", metric: "chrf.hard", better: "higher", goal: 85,
    score: bench("translate-subtitles"), guard: benchGuard("translate-subtitles", "chrf.hard"), heavy: true, minutes: 4,
    scope: ["src/tools/workflow-text.js", "scripts/bench/models.mjs", "scripts/bench/references/translate-es-en.json"],
    notes: "chrF on 12 hard cues: numbers, idioms and two-line cues. The bench sends each cue to the model as is; how the app " +
      "splits, joins or protects parts of a cue only counts once the bench runs that shared function. Never edit the " +
      "references. Keep chrf.everyday at 80 or more and empty_cues at 0.",
  },
  {
    id: "contacts-messy-f1", tool: "clean-contacts", kind: "quality",
    check: "bench.clean-contacts", metric: "pair_f1.messy", better: "higher", goal: 0.9,
    score: bench("clean-contacts"), guard: benchGuard("clean-contacts", "pair_f1.messy"), heavy: true, minutes: 1,
    scope: ["src/tools/contact-match.js"],
    notes: "Pair F1 of duplicate suggestions on a messy contact list: 5 of 8 suggestions right, 5 of 10 real duplicates found. " +
      "Swapped letters and reversed names are missed, one-letter look-alikes are suggested. No model: the score is the app's " +
      "duplicate() rule in contact-match.js alone. Keep pair_f1.easy at its 0.95 gate.",
  },
  {
    id: "speaker-similar-voices", tool: "speaker-turns", kind: "quality",
    check: "bench.speaker-turns", metric: "speaker_accuracy.similar-voices-10db", better: "higher", goal: 0.9,
    score: bench("speaker-turns"), guard: benchGuard("speaker-turns", "speaker_accuracy.similar-voices-10db"), heavy: true, minutes: 2,
    scope: ["src/tools/speaker-labels.js", "src/tools/workflow-audio.js"],
    notes: "Share of speech time given the right A/B label for two similar voices at 10 dB. The bench scores the panel's own " +
      "labels from speaker-labels.js, so how per-window speaker ids become A and B, and how short turns are smoothed, is " +
      "where an app-code fix can move this. Keep speaker_accuracy.two-voices at its 0.97 gate.",
  },
  {
    id: "screenshot-related-top1", tool: "find-screenshot", kind: "quality",
    check: "bench.find-screenshot", metric: "top1_related.crowded-dark", better: "higher", goal: 0.9,
    score: bench("find-screenshot"), guard: benchGuard("find-screenshot", "top1_related.crowded-dark"), heavy: true, minutes: 2,
    scope: ["src/tools/passage-search.js"],
    notes: "Share of ten related-wording searches (not the exact words) that rank the right screenshot first on crowded, dark " +
      "screenshots; 4 of 10 today (also covers Find the Source). The bench ranks with the app's rankPassages, so how passages " +
      "are cut and how word and meaning scores are combined is where the headroom is. Keep every top1_words gate.",
  },
  {
    id: "youtube-discovery", tool: "youtube", kind: "quality",
    check: "discovery", metric: "adversarial_top1_rate", better: "higher", goal: 1,
    score: discovery("adversarial"), repro: "node tests/discovery-bench.mjs --set adversarial --verbose", guard: sealedGuards("youtube"),
    heavy: false, minutes: 0.2,
    scope: ["src/worker/find-tool-search.js", "src/tools/search-terms.js", "src/worker/catalog.js", "src/tools/search-boundary.js"],
    notes: "Agent-style YouTube requests (a training set) where search puts YouTube first: 9 of 10; the miss is a misspelled " +
      "request that ranks Transcribe first. Fix how the ranker reads the job in general words, never the queries. The guards are the " +
      "sealed sets (YouTube's own and the combined holdout-v3 and adversarial-v2 rates): a rule aimed at one phrasing " +
      "shows up there as no gain or a loss.",
  },
  {
    id: "grab-discovery", tool: "grab", kind: "quality",
    check: "discovery", metric: "dev3_top1_rate", better: "higher", goal: 1,
    score: discovery("dev-3"), repro: "node tests/discovery-bench.mjs --set dev-3 --verbose", guard: sealedGuards("grab"),
    heavy: false, minutes: 0.2,
    scope: ["src/worker/find-tool-search.js", "src/tools/search-terms.js", "src/worker/catalog.js", "src/tools/search-model.generated.js"],
    notes: "Grab Anything requests in the dev-3 training set: 6 of 9 put Grab first. Two one-object requests go to Background " +
      "Remover and one to an unsupported photo-edit rule. Tell the jobs apart in general words (one thing out of a busy " +
      "photo versus the whole subject), and keep the word model current (scripts/build-search-model.mjs). The guards are the " +
      "sealed sets.",
  },
  // ---------------------------------------------------------------- size
  {
    id: "voice-page-bytes", tool: "voice", kind: "size",
    check: "page-bytes", metric: "first_load_gzip_bytes", better: "lower", goal: 90000,
    score: PAGE_BYTES, heavy: false, minutes: 0.5,
    scope: ["src/ui/standalone.js", "src/tools/voice.js", "src/worker/pages.js", "scripts/build-html.mjs"],
    notes: "Gzip bytes of /voice before the first click: HTML, tools.css, tools.js and the module preloads with their static " +
      "imports. Voice preloads more than any other page. Code that runs only after a click can move behind a dynamic import. " +
      "Keep the page working offline-first and the chunk recovery path intact.",
  },
  {
    id: "transcribe-page-bytes", tool: "transcribe", kind: "size",
    check: "page-bytes", metric: "first_load_gzip_bytes", better: "lower", goal: 85000,
    score: PAGE_BYTES, heavy: false, minutes: 0.5,
    scope: ["src/ui/standalone.js", "src/tools/transcribe.js", "src/worker/pages.js", "scripts/build-html.mjs"],
    notes: "Gzip bytes of /transcribe (and /youtube, which shares its chunks) before the first click. The transcribe preloads " +
      "add about 17 KB over a studio tool page. Code needed only after a file is chosen can load later.",
  },
  {
    id: "chat-panel-bytes", tool: null, kind: "size",
    check: "mcp-perf", metric: "server.mcp.resources_read.gzip_bytes", better: "lower", goal: 200000,
    score: MCP_SERVER, heavy: false, minutes: 0.5,
    scope: ["src/ui/embedded.js", "scripts/compact-chat.mjs", "scripts/build-html.mjs"],
    notes: "Gzip bytes of the self-contained chat panel every host downloads on first use (/mcp resources/read). " +
      "Look for code bundled into the panel that only some tools need. /mcp/claude ships a smaller variant; keep both " +
      "under the hosts' payload limits and keep every panel working in tests/qa/embedded.spec.mjs.",
  },
  // ---------------------------------------------------------------- speed
  {
    id: "find-tool-first-query", tool: "find_tool", kind: "speed",
    check: "mcp-perf", metric: "server.mcp.call_query.median_cold_ms", better: "lower", goal: 6,
    score: MCP_SERVER, heavy: false, minutes: 0.5,
    scope: ["src/worker/catalog.js", "src/worker/discovery.js", "src/tools/search-boundary.js"],
    notes: "Time of the first find_tool search in a fresh Worker process, median over five queries and five processes. " +
      "It is several times the first call of any other tool, so something is built on first search. Keep discovery " +
      "top1_rate and holdout_top1_rate unchanged.",
  },
  // ---------------------------------------------------------------- reliability
  {
    id: "chat-panels-ready", tool: null, kind: "reliability",
    check: "mcp-perf", metric: "app.app.1x.not_ready", better: "lower", goal: 0,
    score: MCP_APP, heavy: true, minutes: 3,
    scope: ["src/ui/embedded.js", "src/ui/panel-app.js", "scripts/bench/mcp-perf-app.mjs"],
    notes: "Chat panel boots, out of every tool's panel times three runs in a simulated host iframe, that never showed the " +
      "tool. A panel that does not come up is a dead end in a chat. Guard target: it should stay at zero.",
  },
  {
    id: "translate-empty-cues", tool: "translate-subtitles", kind: "reliability",
    check: "bench.translate-subtitles", metric: "empty_cues", better: "lower", goal: 0,
    score: bench("translate-subtitles"), heavy: true, minutes: 4,
    scope: ["src/tools/workflow-text.js"],
    notes: "Subtitle cues that come back empty out of 24. An empty cue is a silent hole in someone's video. Guard target: " +
      "it should stay at zero while other translation work lands.",
  },
];

// ---------------------------------------------------------------- validation

const KEYS = ["id", "tool", "kind", "check", "metric", "better", "goal", "score", "repro", "guard", "heavy", "minutes", "scope", "notes"];
const GUARD_KEYS = ["check", "tool", "metric", "better", "score", "tolerance", "paths"];

// A target's guards as a list, each with its tool (the target's unless set) and direction.
export function guardsOf(t) {
  if (t?.guard == null) return [];
  return [t.guard].flat().map(g => ({ ...g, tool: g.tool === undefined ? t.tool : g.tool, better: g.better ?? t.better, tolerance: g.tolerance ?? 0 }));
}

function validateGuard(t, g, bad) {
  if (!g || typeof g !== "object") bad("guard must be an object");
  const extra = Object.keys(g).filter(k => !GUARD_KEYS.includes(k));
  if (extra.length) bad("unknown guard keys " + extra.join(", "));
  if (!LABEL.test(g.check ?? "") || !LABEL.test(g.metric ?? "")) bad("guard check and metric must be labels");
  if (g.tool != null && !LABEL.test(g.tool)) bad("guard tool must be a label or null");
  if (g.check === t.check && g.metric === t.metric) bad("a guard cannot be the target's own score");
  if (typeof g.score !== "string" || !g.score.trim()) bad("guard score must be a command");
  if (g.score === t.score) bad("the guard must be scored by its own command, run after the fixer stops");
  if (g.tolerance != null && !(Number.isFinite(g.tolerance) && g.tolerance >= 0)) bad("guard tolerance must be a number >= 0");
  if (g.better != null && !["higher", "lower"].includes(g.better)) bad("guard better must be higher or lower");
  if (!Array.isArray(g.paths) || !g.paths.length || g.paths.some(p => typeof p !== "string" || !p)) bad("guard paths must list files");
}

export function validateTarget(t) {
  const bad = why => { throw Error(`Invalid target ${t?.id ?? "?"}: ${why}`); };
  if (!t || typeof t !== "object") bad("not an object");
  const extra = Object.keys(t).filter(k => !KEYS.includes(k));
  if (extra.length) bad("unknown keys " + extra.join(", "));
  if (!LABEL.test(t.id ?? "")) bad("id must be a label");
  if (t.tool !== null && !LABEL.test(t.tool ?? "")) bad("tool must be a label or null");
  if (!KINDS.includes(t.kind)) bad("kind must be one of " + KINDS.join(", "));
  if (!LABEL.test(t.check ?? "") || !LABEL.test(t.metric ?? "")) bad("check and metric must be labels");
  if (!BETTER.includes(t.better) || t.better === "none") bad("better must be higher or lower");
  if (!Number.isFinite(t.goal)) bad("goal must be a number");
  if (typeof t.score !== "string" || !t.score.trim()) bad("score must be a command");
  if (t.repro != null && (typeof t.repro !== "string" || !t.repro.trim())) bad("repro must be a command");
  if (typeof t.heavy !== "boolean") bad("heavy must be a boolean");
  if (!(Number.isFinite(t.minutes) && t.minutes > 0)) bad("minutes must be positive");
  if (!Array.isArray(t.scope) || !t.scope.length || t.scope.some(p => typeof p !== "string" || !p)) bad("scope must list files");
  if (typeof t.notes !== "string" || t.notes.length < 40) bad("notes must say where the headroom is");
  if (t.kind === "quality" && t.guard == null) bad("a quality target needs a guard the fixer never sees");
  if (t.guard != null) {
    const list = [t.guard].flat();
    if (!list.length) bad("guard must not be empty");
    for (const g of list) validateGuard(t, g, bad);
  }
  return t;
}

export function validateTargets(list = TARGETS) {
  const ids = new Set();
  for (const t of list) {
    validateTarget(t);
    if (ids.has(t.id)) throw Error("Duplicate target id " + t.id);
    ids.add(t.id);
  }
  return list;
}

// The npm scripts and files a command line names, so a test can check they exist.
export function commandRefs(command) {
  const scripts = [...command.matchAll(/\bnpm run ([a-z0-9:_-]+)/g)].map(m => m[1]);
  const files = [...command.matchAll(/\bnode ((?:scripts|tests)\/[^\s&|;]+\.mjs)/g)].map(m => m[1]);
  return { scripts, files };
}

// ---------------------------------------------------------------- guard and protected paths

// The measuring stick of each kind of check: the files that build, run or score its cases. A fix
// that edits them could move its own score, so the gate refuses it.
export const BENCH_MEASURE_PATHS = ["scripts/bench/run.mjs", "scripts/bench/browser.mjs", "scripts/bench/fixtures.mjs",
  "scripts/bench/tool-fixtures.mjs", "scripts/bench/references.mjs", "scripts/bench/references/", "scripts/bench/quality.mjs",
  "scripts/bench/metrics.mjs", "scripts/bench/scores.mjs", "scripts/bench/tool-metrics.mjs"];
export const DISCOVERY_MEASURE_PATHS = ["tests/discovery-bench.mjs", "scripts/loop/collect.mjs"];

// Files that hold a target's guard sets or their generator. A fixer never reads them (deny Read as
// well as Edit) and its prompt and dist/loop/base/ never include their cases or outputs.
export function guardPaths(target) {
  return [...new Set(guardsOf(target).flatMap(g => g.paths))];
}

// Every path a fix for this target may not edit: its guards, the measuring stick of its own check
// and of each guard's check, and this catalog. For loop:fix's gate paths and loop:auto's --protect.
// discoverySets: the query set folders (tests/<set>/), from tests/discovery-bench.mjs DISCOVERY_SETS.
export function protectedPaths(target, { discoverySets = Object.keys(DISCOVERY_SETS) } = {}) {
  const checks = [target.check, ...guardsOf(target).map(g => g.check)];
  const measure = checks.flatMap(c => /^(guard\.)?bench\./.test(c) ? BENCH_MEASURE_PATHS
    : c === "discovery" ? [...DISCOVERY_MEASURE_PATHS, ...discoverySets.map(s => `tests/${s}/`)] : []);
  return [...new Set([...guardPaths(target), ...measure, "scripts/loop/targets.mjs"])];
}

// Guard score commands of the chosen targets, each once. Run them only after a fixer stops.
export const guardCommands = (targets = TARGETS) => [...new Set(targets.flatMap(t => guardsOf(t).map(g => g.score)))];

// Is this score record a guard value? A fixer's dist/loop/base/ must not hold any.
export function isGuardRecord(r, targets = TARGETS) {
  if (String(r?.check ?? "").startsWith("guard.")) return true;
  return targets.some(t => guardsOf(t).some(g => g.check === r?.check && g.metric === r?.metric));
}

// ---------------------------------------------------------------- ranking

const median = xs => {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

// Accept an array of score records, a Map or an object of key -> record(s).
const flatten = scores => Array.isArray(scores) ? scores
  : scores instanceof Map ? [...scores.values()].flat() : Object.values(scores ?? {}).flat();

// The records that measure one target: same check, tool and metric. Clean records only, unless
// there are none (a fix on a dirty tree is still worth ranking).
export function targetScores(target, scores) {
  const all = flatten(scores).filter(r => r && r.check === target.check && (r.tool ?? null) === target.tool && r.metric === target.metric);
  const clean = all.filter(r => !r.dirty);
  return clean.length ? clean : all;
}

// Distance to the goal as a share of the scale: for higher-is-better, of the goal; for
// lower-is-better, of the current value (the share a fix could remove). 0 at or past the goal.
export function headroom(target, value) {
  if (!Number.isFinite(value)) return null;
  if (target.better === "higher") return Math.max(0, target.goal - value) / Math.max(Math.abs(target.goal), 1e-9);
  return Math.max(0, value - target.goal) / Math.max(Math.abs(value), 1e-9);
}

const STATUS_ORDER = { fail: 0, below_goal: 1, at_goal: 2, error: 3, unmeasured: 4 };

// One row per target, ranked: failing thresholds first, then by headroom, then unmeasured ones.
// Spread is max - min over repeats at the commit; noisy when it exceeds what `score compare`
// tolerates for that key, so a fix could not be told from noise.
export function rankTargets(scores, { targets = TARGETS, budgets = BUDGETS, errors = {} } = {}) {
  const rows = targets.map(t => {
    const recs = targetScores(t, scores);
    const values = recs.map(r => r.value).filter(Number.isFinite);
    const value = median(values);
    const threshold = recs.find(r => r.threshold)?.threshold ?? null;
    const failing = recs.some(r => r.verdict === "fail");
    const spread = values.length > 1 ? Math.max(...values) - Math.min(...values) : null;
    const budget = recs[0] ? budgetFor(recs[0], budgets) : null;
    const tolerance = budget ? budgetTolerance(budget, value) : 0;
    const h = headroom(t, value);
    const status = errors[t.id] && value == null ? "error" : value == null ? "unmeasured" : failing ? "fail" : h > 0 ? "below_goal" : "at_goal";
    return { id: t.id, tool: t.tool, kind: t.kind, check: t.check, metric: t.metric, better: t.better, unit: recs[0]?.unit ?? null,
      value, goal: t.goal, threshold, headroom: h, status, n: values.length, spread,
      noisy: spread != null && spread > tolerance, tolerance, heavy: t.heavy, minutes: t.minutes };
  });
  return rows.sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || (b.headroom ?? -1) - (a.headroom ?? -1) || a.id.localeCompare(b.id));
}

// Did one target move between two commits? `score compare` says whether anything regressed; this
// says whether the target itself improved. The noise is the larger run-to-run spread of the two
// sides (max - min over repeats), or the budget tolerance `score compare` uses when neither side
// repeats. Timings also drift between sessions by more than they spread within one (the first
// find_tool search: 0.2 and 1.5 ms spreads, 12.7 and 10.7 ms medians on the same code), so a
// timing must also beat its budget.
export function targetProgress(target, base, head, { budgets = BUDGETS } = {}) {
  const side = scores => {
    const recs = targetScores(target, scores);
    const values = recs.map(r => r.value).filter(Number.isFinite);
    return { recs, n: values.length, value: median(values), spread: values.length > 1 ? Math.max(...values) - Math.min(...values) : null };
  };
  const b = side(base), h = side(head);
  if (b.value == null || h.value == null) return { id: target.id, base: b.value, head: h.value, delta: null, noise: null, verdict: "unmeasured" };
  const delta = h.value - b.value;
  const gain = target.better === "higher" ? delta : -delta;
  const spreads = [b.spread, h.spread].filter(x => x != null);
  const budget = budgetFor(b.recs[0], budgets);
  const tolerance = budgetTolerance(budget, b.value);
  const timing = b.recs[0]?.unit === "ms";
  const noise = spreads.length ? Math.max(...spreads, timing ? tolerance : 0) : tolerance;
  const verdict = gain > noise ? "improved" : gain < -noise ? "worse" : "unchanged";
  return { id: target.id, base: b.value, head: h.value, delta, noise, verdict,
    headroom_before: headroom(target, b.value), headroom_after: headroom(target, h.value) };
}

// Did a fix hold its target's guards? Each guard compares the median of its records on each side:
// held when the head is no worse than the base by more than the guard's tolerance, regressed when
// it is, unmeasured when either side has no record (which fails the gate: a guard that did not run
// proves nothing). { held, rows: [{ check, tool, metric, base, head, delta, tolerance, verdict }] }.
export function guardVerdicts(target, base, head) {
  const rows = guardsOf(target).map(g => {
    const side = scores => median(targetScores(g, scores).map(r => r.value));
    const b = side(base), h = side(head);
    const row = { check: g.check, tool: g.tool, metric: g.metric, base: b, head: h, tolerance: g.tolerance };
    if (b == null || h == null) return { ...row, delta: null, verdict: "unmeasured" };
    const delta = h - b, loss = g.better === "higher" ? -delta : delta;
    return { ...row, delta, verdict: loss > g.tolerance + 1e-9 ? "regressed" : "held" };
  });
  return { held: rows.every(r => r.verdict === "held"), rows };
}

const fmt = v => v == null ? "-" : Math.abs(v) >= 1000 ? String(Math.round(v)) : String(+v.toFixed(3));

// One row per guard of the chosen targets: its median value at a commit, repeats and spread.
export function guardRows(scores, { targets = TARGETS } = {}) {
  return targets.flatMap(t => guardsOf(t).map(g => {
    const values = targetScores(g, scores).map(r => r.value).filter(Number.isFinite);
    return { id: t.id, check: g.check, tool: g.tool, metric: g.metric, value: median(values), n: values.length,
      spread: values.length > 1 ? Math.max(...values) - Math.min(...values) : null, tolerance: g.tolerance };
  }));
}

export function formatGuards(rows) {
  const head = ["target", "guard check", "tool", "metric", "value", "n", "spread", "tolerance"];
  const body = rows.map(r => [r.id, r.check, r.tool ?? "-", r.metric, fmt(r.value), String(r.n), r.spread == null ? "-" : fmt(r.spread),
    fmt(r.tolerance)]);
  const widths = head.map((h, i) => Math.max(h.length, ...body.map(row => row[i].length)));
  return [head, ...body].map(row => row.map((c, i) => c.padEnd(widths[i])).join("  ").trimEnd()).join("\n");
}

export function formatRanking(rows) {
  const head = ["#", "target", "tool", "kind", "value", "goal", "gate", "headroom", "status", "n", "spread"];
  const body = rows.map((r, i) => [String(i + 1), r.id, r.tool ?? "-", r.kind, fmt(r.value), fmt(r.goal),
    r.threshold ? r.threshold.op + " " + fmt(r.threshold.value) : "-", r.headroom == null ? "-" : (100 * r.headroom).toFixed(1) + "%",
    r.status, String(r.n), r.spread == null ? "-" : fmt(r.spread) + (r.noisy ? " noisy" : "")]);
  const widths = head.map((h, i) => Math.max(h.length, ...body.map(row => row[i].length)));
  return [head, ...body].map(row => row.map((c, i) => c.padEnd(widths[i])).join("  ").trimEnd()).join("\n");
}

// ---------------------------------------------------------------- heavy-job slots

const SLOTS = [1, 2, 3];
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Run fn inside a heavy-job slot. Uses scripts/loop/slots.mjs when the checkout has it, else the
// same mkdir protocol: a slot is the directory locks/slot-<n>; whoever creates it owns it.
export async function withHeavySlot(owner, fn, { home = loopHome(), pollMs = 2000, timeoutMs = 3 * 3600e3, log = console.error,
  shared = true } = {}) {
  if (shared && existsSync(join(ROOT, "scripts/loop/slots.mjs"))) {
    const slots = await import(pathToFileURL(join(ROOT, "scripts/loop/slots.mjs")).href);
    if (typeof slots.withSlot === "function") return slots.withSlot(owner, fn, { pollMs, timeoutMs });
  }
  const locks = join(home, "locks");
  mkdirSync(locks, { recursive: true });
  const start = Date.now();
  let told = false;
  for (;;) {
    for (const n of SLOTS) {
      const dir = join(locks, "slot-" + n);
      try { mkdirSync(dir); } catch { continue; }
      writeFileSync(join(dir, "owner"), `${owner} pid ${process.pid} host ${hostname()} started ${new Date().toISOString()}\n`);
      try { return await fn(n); } finally { rmSync(dir, { recursive: true, force: true }); }
    }
    if (Date.now() - start > timeoutMs) throw Error("No heavy-job slot came free in time");
    if (!told) { log(`All heavy-job slots are taken; waiting (${owner}).`); told = true; }
    await sleep(pollMs);
  }
}

// ---------------------------------------------------------------- measuring

function run(command, { env, cwd = ROOT }) {
  const t = Date.now();
  const r = spawnSync("sh", ["-c", command], { cwd, env, stdio: ["ignore", "inherit", "inherit"] });
  return { status: r.status ?? 1, seconds: Math.round((Date.now() - t) / 100) / 10 };
}

// Run each distinct score command of the chosen targets `repeat` times: cheap ones first, then the
// heavy ones one after another inside a single heavy-job slot, held for the batch so a busy machine
// is waited on once. Returns { runs: [{command, status, seconds, heavy}], errors }.
// guards: also run each target's guard commands, after its own (never where a fixer reads them).
export async function measureTargets(targets = TARGETS, { repeat = 1, guards = false, owner = "loop-targets", env = process.env,
  runner = run, slot = withHeavySlot, log = console.error } = {}) {
  const commands = new Map();
  const add = (command, heavy, id) => {
    const c = commands.get(command) ?? { command, heavy: false, ids: [] };
    c.heavy ||= heavy;
    c.ids.push(id);
    commands.set(command, c);
  };
  for (const t of targets) add(t.score, t.heavy, t.id);
  if (guards) for (const t of targets) for (const g of guardsOf(t)) add(g.score, t.heavy, t.id + ":guard");
  const all = [...commands.values()];
  const runs = [], errors = {};
  const batch = (list, i) => {
    for (const c of list) {
      log(`\n[loop:targets] ${c.heavy ? "heavy " : ""}run ${i + 1}/${repeat}: ${c.command}`);
      const result = runner(c.command, { env });
      runs.push({ command: c.command, heavy: c.heavy, ...result });
      if (result.status !== 0) for (const id of c.ids) errors[id] = (errors[id] ?? 0) + 1;
    }
  };
  const cheap = all.filter(c => !c.heavy), heavy = all.filter(c => c.heavy);
  for (let i = 0; i < repeat; i++) batch(cheap, i);
  if (heavy.length) await slot(`${owner} ${heavy.length} heavy score commands`, () => { for (let i = 0; i < repeat; i++) batch(heavy, i); });
  return { runs, errors };
}

// Remove what bench runs leave behind for this port, so a shared disk does not fill up.
export function cleanBenchOutput(port, root = ROOT) {
  for (const name of ["bench-" + port, "guard-" + port]) {
    const dir = join(root, "dist", name);
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- CLI

const USAGE = `npm run loop:targets -- [--measure] [--guards] [--only id,...] [--cheap] [--repeat N] [--commit sha] [--base sha] [--json] [--no-save]`;

export async function main(argv = process.argv.slice(2), { out = console.log, err = console.error, env = process.env } = {}) {
  let values;
  try {
    ({ values } = parseArgs({ args: argv, options: {
      measure: { type: "boolean" }, guards: { type: "boolean" }, only: { type: "string" }, cheap: { type: "boolean" }, repeat: { type: "string" },
      commit: { type: "string" }, base: { type: "string" }, json: { type: "boolean" }, "no-save": { type: "boolean" }, help: { type: "boolean" },
    } }));
  } catch (e) { err(e.message + "\n" + USAGE); return 2; }
  if (values.help) { out(USAGE); return 0; }
  validateTargets();
  let targets = TARGETS;
  if (values.only) {
    const ids = values.only.split(",").map(s => s.trim()).filter(Boolean);
    const unknown = ids.filter(id => !TARGETS.some(t => t.id === id));
    if (unknown.length) { err("Unknown target " + unknown.join(", ")); return 2; }
    targets = TARGETS.filter(t => ids.includes(t.id));
  }
  if (values.cheap) targets = targets.filter(t => !t.heavy);
  const repeat = values.repeat == null ? 1 : Number(values.repeat);
  if (!(Number.isInteger(repeat) && repeat >= 1 && repeat <= 5)) { err("--repeat must be 1 to 5"); return 2; }

  let measured = null;
  const commit = values.commit ?? gitState(ROOT).commit;
  if (values.measure) {
    if (values.commit) { err("--measure always measures HEAD; drop --commit"); return 2; }
    const port = env.QA_PORT || "9175";
    measured = await measureTargets(targets, { repeat, guards: values.guards, env: { ...env, QA_PORT: port }, log: err });
    cleanBenchOutput(port);
    if (!values["no-save"]) {
      const saved = spawnSync(process.execPath, [join(ROOT, "scripts/loop/history.mjs"), "save"], { cwd: ROOT, encoding: "utf8" });
      err((saved.stdout || saved.stderr || "").trim());
    }
  }
  let scores = [], baseScores = null;
  try {
    scores = loadScores(commit);
    if (values.base) baseScores = loadScores(values.base);
  } catch (e) { err("Cannot read stored scores: " + e.message); return 2; }
  const rows = rankTargets(scores, { targets, errors: measured?.errors });
  const progress = baseScores && targets.map(t => targetProgress(t, baseScores, scores));
  const guards = values.guards ? guardRows(scores, { targets }) : null;
  const held = values.guards && baseScores ? targets.filter(t => t.guard).map(t => ({ id: t.id, ...guardVerdicts(t, baseScores, scores) })) : null;
  if (values.json) out(JSON.stringify({ commit, rows, ...(guards && { guards }), ...(progress && { base: values.base, progress }),
    ...(held && { guard_verdicts: held }), runs: measured?.runs ?? null }, null, 2));
  else {
    out(`Hill-climb targets at ${commit.slice(0, 10)} (${targets.length} targets, ${new Set(targets.map(t => t.tool ?? "app")).size} tools)`);
    out(formatRanking(rows));
    if (progress) {
      out(`\nAgainst ${values.base}: improved means a move toward the goal larger than the run-to-run spread`);
      out(progress.map(p => `${p.verdict.padEnd(10)} ${p.id.padEnd(26)} ${fmt(p.base)} -> ${fmt(p.head)}  (noise ${fmt(p.noise)})`).join("\n"));
    }
    if (guards) out("\nGuards (never shown to a fixer; a fix must hold every one)\n" + formatGuards(guards));
    if (held) {
      out(`\nGuards against ${values.base}: held means no worse than the base by more than the guard's tolerance`);
      out(held.flatMap(h => h.rows.map(r => `${r.verdict.padEnd(10)} ${h.id.padEnd(26)} ${r.check} ${r.tool ?? "-"} ${r.metric}  ` +
        `${fmt(r.base)} -> ${fmt(r.head)}  (tolerance ${fmt(r.tolerance)})`)).join("\n"));
    }
    if (measured) out("\n" + measured.runs.map(r => `${r.status === 0 ? "ok  " : "FAIL"} ${r.seconds}s  ${r.command}`).join("\n"));
  }
  return measured && Object.keys(measured.errors).length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
