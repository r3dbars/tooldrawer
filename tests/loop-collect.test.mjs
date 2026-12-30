import { test } from "node:test";
import { benchCheckpoint, benchScores } from "../scripts/bench/scores.mjs";
import { missingRequired } from "../scripts/loop/release-scores.mjs";
import { loopTemp } from "./loop-temp.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fromDiscovery, fromBench, fromMcpPerf, fromFleetHost, fromFleetSummary, fromLocalPackage, fromVoiceReceipt,
  fromVoiceGate, discoveryPrefix, store, main } from "../scripts/loop/collect.mjs";
import { validateScore, readScores } from "../scripts/loop/contracts.mjs";

const git = { commit: "abcdef1", dirty: false };
const SHA = "0123456789abcdef0123456789abcdef01234567";
const MODES_LIST = ["quick", "sweep", "bench"];
const find = (rs, metric, tool) => rs.find(r => r.metric === metric && (tool === undefined || r.tool === tool));
const noText = (rs, ...words) => { const s = JSON.stringify(rs); for (const w of words) assert.ok(!s.includes(w), "leaked " + w); };

test("discovery: combined rates carry the gate thresholds, per tool rates are info", () => {
  const rs = fromDiscovery({ folder: "queries", tools: [{ id: "voice", top1: 9, top3: 10, total: 10 }], combined: { top1: 88, top3: 96, total: 100 } }, { git, at: "2026-12-18T00:00:00Z" });
  rs.forEach(validateScore);
  assert.equal(find(rs, "top1_rate", null).verdict, "fail");
  assert.deepEqual(find(rs, "top1_rate", null).threshold, { op: ">=", value: 0.9 });
  assert.equal(find(rs, "top3_rate", null).verdict, "pass");
  assert.equal(find(rs, "top1_rate", "voice").value, 0.9);
  assert.equal(find(rs, "top1_rate", "voice").verdict, "info");
  const holdout = fromDiscovery({ folder: "holdout", tools: [{ id: "voice", top1: 1, top3: 1, total: 1 }], combined: { top1: 1, top3: 1, total: 1 } }, { git });
  assert.ok(find(holdout, "holdout_top3_rate", null));
  assert.throws(() => fromDiscovery({ folder: "queries", tools: [], combined: {} }, { git }), /Malformed/);
  assert.throws(() => fromDiscovery({ folder: "queries", tools: [{ id: "voice", top1: 5, top3: 4, total: 10 }], combined: { top1: 0, top3: 0, total: 1 } }, { git }), /top1 <= top3/);
  assert.throws(() => fromDiscovery({ folder: "queries", tools: [{ id: "voice", top1: 0, top3: 0, total: 0 }], combined: { top1: 0, top3: 0, total: 1 } }, { git }), /no queries/);
});

const benchReport = () => ({
  utc: "2026-12-18T10:00:00.000Z", head: SHA, dirty: false,
  results: [
    { task: "transcribe", id: "moonshine", coldBytes: 1000, firstMs: 900, medianMs: 300, deltaMiB: 40,
      scores: [{ name: "clean", text: "the quick brown fox", edits: 1, count: 10, rate: 0.1 }, { name: "10dB", text: "a private sentence", edits: 3, count: 10, rate: 0.3 }] },
    { task: "voice", id: "kokoro", coldBytes: 2000, firstMs: 1500, medianMs: 600, deltaMiB: null,
      scores: [{ name: "sentence-0", wer: { edits: 0, count: 8, rate: 0 } }] },
    { task: "cutout", id: "ormbg", coldBytes: 3000, firstMs: 100, medianMs: 50, deltaMiB: 10,
      scores: [{ name: "plain", iou: 0.9, alphaMAE: 0.02 }, { name: "striped", iou: 0.8, alphaMAE: 0.04 }] },
    { task: "cleanup", id: "rnnoise", coldBytes: 10, firstMs: 10, medianMs: 5, deltaMiB: 1, scores: [{ name: "10dB", alignedGainDb: 6.5 }] },
    { task: "transcribe", id: "whisper", error: "180s deadline https://example.com/?token=x" },
  ],
});

test("collecting a benchmark after a checkout change cannot restore clean scores", () => {
  const dir = loopTemp("bench-checkpoint-"), file = join(dir, "results.json");
  const report = benchReport();
  const next = "b".repeat(40);
  let head = SHA;
  const git = command => command === "rev-parse" ? head : "";
  const save = () => {
    const state = benchCheckpoint(report, git);
    writeFileSync(file, JSON.stringify(report));
    return state;
  };
  const hasScore = commit => !missingRequired(commit, {
    metrics: { transcribe: { tasks: ["transcribe"] } }, load: id => readScores({ dir, commit: id }),
  }).some(c => c.id === "bench.transcribe");
  assert.deepEqual(benchCheckpoint(report, git), { commit: SHA, dirty: false });
  head = next; // The bundle started on the previous checkout.
  assert.deepEqual(save(), { commit: SHA, dirty: true });
  head = SHA; // A later row cannot make the earlier measurements clean again.
  assert.deepEqual(save(), { commit: SHA, dirty: true });
  assert.equal(main(["bench", file, "--dir", dir], { log() {} }), 0);
  assert.ok(readScores({ dir, commit: SHA }).length);
  assert.equal(hasScore(SHA), false);
  assert.equal(hasScore(next), false);
});

test("bench: old reports use the bench's own score names, never text", () => {
  const rs = fromBench(benchReport());
  rs.forEach(validateScore);
  assert.ok(rs.every(r => r.commit === SHA && r.at === "2026-12-18T10:00:00.000Z"));
  const at = (check, metric) => rs.find(r => r.check === check && r.metric === metric);
  // Shipped adapters write check bench.<task>; a candidate gets its own check (bench.<task>.<adapter>).
  assert.equal(at("bench.transcribe", "wer.10db").value, 0.3);
  assert.equal(at("bench.transcribe", "wer.10db").better, "lower");
  assert.equal(at("bench.transcribe", "wer.10db").tool, "transcribe");
  assert.equal(at("bench.voice", "roundtrip_wer").value, 0);
  assert.ok(Math.abs(at("bench.cutout", "iou").value - 0.85) < 1e-9);
  assert.equal(at("bench.cutout", "alpha_mae").better, "lower");
  assert.equal(at("bench.cleanup", "aligned_gain_db.10db").unit, "db");
  assert.equal(at("bench.transcribe.whisper", "completed").verdict, "fail");
  assert.equal(at("bench.transcribe", "completed").verdict, "pass");
  // The same rows a fresh bench run would append.
  assert.deepEqual(rs.map(r => r.check + "|" + r.metric), benchReport().results.flatMap(row =>
    benchScores(row, { git: { commit: SHA, dirty: false }, at: "2026-12-18T10:00:00.000Z" })).map(r => r.check + "|" + r.metric));
  noText(rs, "quick brown", "private sentence", "deadline", "example.com");
});

test("bench: missing or malformed input is an error, a missing value is never a pass", () => {
  assert.throws(() => fromBench({ head: SHA, dirty: false, utc: "2026-12-18T10:00:00Z", results: [] }), /no results/);
  const r = benchReport();
  delete r.results[0].scores[0].rate;
  assert.equal(fromBench(r).find(x => x.check === "bench.transcribe" && x.metric === "wer.clean").verdict, "fail", "a finished run that lost a gated value fails it");
  const t = benchReport();
  t.results[0].task = "Dance Party";
  assert.throws(() => fromBench(t), /unknown task/);
  const u = benchReport();
  delete u.results[0].scores;
  assert.throws(() => fromBench(u), /missing scores/);
  assert.throws(() => fromBench({ ...benchReport(), head: "nogit" }), /git sha/);
  assert.throws(() => fromBench({ ...benchReport(), utc: undefined }), /ISO time/);
});

const mcpReport = () => ({
  schema: 1,
  meta: { sha: "abcdef1234", dirty: false, date: "2026-12-18T11:00:00.000Z", config: { rates: [1, 4] } },
  moduleInit: { medianMs: 120.5, minMs: 110 },
  server: {
    "/mcp": {
      "tools/list": { medianMs: 0.5, p95Ms: 0.9, bytes: { raw: 9000, gzip: 2000, brotli: 1800 }, coldMs: 3.2 },
      "tools/call:read_aloud:args": { medianMs: 0.4, p95Ms: 0.6, bytes: { raw: 500, gzip: 300, brotli: 250 }, coldMs: null },
      "tools/call:find_tool:q=read my draft aloud": { medianMs: 0.7, p95Ms: 0.8, bytes: { raw: 700, gzip: 400, brotli: 350 }, coldMs: 2 },
    },
    "/mcp/claude": { "initialize": { medianMs: 0.2, p95Ms: 0.3, bytes: { raw: 100, gzip: 90, brotli: 80 }, coldMs: 1 } },
  },
  app: {
    "app|default": { htmlBytes: 1, "1x": { fcpMs: 50, readyMs: 80, longTaskMs: 0 }, "4x": { fcpMs: 150, readyMs: 300, longTaskMs: 60 } },
    "app|read_aloud": { htmlBytes: 1, "1x": { fcpMs: 60, readyMs: null, longTaskMs: 0, notReady: 3 }, "4x": { fcpMs: 160, readyMs: 320, longTaskMs: 70 } },
  },
  voice: { cold: { firstAudioMs: 2000, synthesisDoneMs: 4000, voiceReadyMs: 1500, audioSec: 3, error: null }, warm: { firstAudioMs: 300, synthesisDoneMs: null, voiceReadyMs: null, error: "Voice failed for Jane" } },
});

test("mcp-perf: server, app boot and voice timings; queries pooled, not labelled", () => {
  const rs = fromMcpPerf(mcpReport());
  rs.forEach(validateScore);
  assert.equal(rs[0].commit, "abcdef1234");
  assert.equal(fromMcpPerf(mcpReport(), { commit: SHA })[0].commit, SHA);
  assert.equal(find(rs, "module_init.median_ms").value, 120.5);
  assert.equal(find(rs, "server.mcp.tools_list.gzip_bytes").value, 2000);
  assert.equal(find(rs, "server.mcp-claude.initialize.p95_ms").value, 0.3);
  assert.equal(find(rs, "server.mcp.call_args.median_ms", "read_aloud").value, 0.4);
  assert.equal(find(rs, "server.mcp.call_args.cold_ms", "read_aloud").verdict, "skip");
  assert.equal(find(rs, "server.mcp.tools_call.max_median_ms").value, 0.7);
  assert.equal(find(rs, "server.mcp.call_query.median_ms", "find_tool").value, 0.7);
  assert.equal(find(rs, "server.mcp.call_query.median_cold_ms", "find_tool").value, 2);
  assert.equal(find(rs, "server.mcp.call_query.median_cold_ms", "find_tool").n, 1);
  assert.equal(find(rs, "app.app.1x.ready_ms", "read_aloud").verdict, "skip");
  assert.equal(find(rs, "app.app.1x.not_ready").verdict, "fail");
  assert.equal(find(rs, "app.app.4x.not_ready").verdict, "pass");
  assert.equal(find(rs, "app.app.4x.median_ready_ms").value, 320);
  assert.equal(find(rs, "voice.cold.first_audio_ms").value, 2000);
  assert.equal(find(rs, "voice.warm.error").verdict, "fail");
  noText(rs, "draft", "Jane", "q=");
  assert.ok(rs.every(r => r.metric.length <= 64));
});

test("mcp-perf: malformed report is an error", () => {
  assert.throws(() => fromMcpPerf({ schema: 2, meta: {} }), /schema 1/);
  const r = mcpReport();
  delete r.server["/mcp"]["tools/list"].medianMs;
  assert.throws(() => fromMcpPerf(r), /finite number/);
  assert.throws(() => fromMcpPerf({ schema: 1, meta: { sha: "abcdef1", dirty: false, date: "2026-12-18T00:00:00Z" } }), /no measured sections/);
  const noRates = mcpReport();
  delete noRates.meta.config;
  assert.throws(() => fromMcpPerf(noRates), /rates/);
});

const fleetJob = { id: "20261218T120000123Z-1a2b3c4d", suite: "quick", seed: 7, repeat: 2, commit: SHA, dirty: false };
const passedHost = {
  status: "passed", started: "2026-12-18T12:00:01Z", finished: "2026-12-18T12:05:00Z",
  hardware: { os: "linux", arch: "x64", node: "v22.3.0", cpu: "Example CPU" },
  runs: [
    { status: "passed", total: 40, passed: 40, failed: [], missing: [], seed: 7, durationMs: 60000 },
    { status: "failed", total: 40, passed: 39, failed: [{ file: "a.spec.mjs", title: "Jane's secret test" }], missing: [], seed: 8, durationMs: 61000 },
  ],
};

test("fleet: pass counts per host and seed, with the host's own environment", () => {
  const rs = fromFleetSummary({ job: fleetJob, results: [{ target: "Build-Box", ...passedHost }, { target: "pi5", status: "blocked", reason: "SSH refused" }] });
  rs.forEach(validateScore);
  const box = rs.filter(r => r.env.host === "build-box");
  assert.ok(box.every(r => r.env.os === "linux" && r.env.arch === "x64" && r.env.node === "22.3.0" && r.source === "fleet"));
  assert.ok(box.every(r => r.check === "fleet.quick" && r.run_id === "20261218t120000123z-1a2b3c4d" && r.at === "2026-12-18T12:05:00.000Z"));
  const passed = box.filter(r => r.metric === "passed");
  assert.deepEqual(passed.map(r => [r.seed, r.value, r.verdict]), [[7, 40, "pass"], [8, 39, "fail"]]);
  assert.equal(box.find(r => r.metric === "failed" && r.seed === 8).value, 1);
  const pi = rs.filter(r => r.env.host === "pi5");
  assert.equal(pi.length, 1);
  assert.equal(pi[0].metric, "host_passed");
  assert.equal(pi[0].verdict, "fail");
  assert.equal(pi[0].at, "2026-12-18T12:00:00.123Z");
  noText(rs, "Jane", "secret", "SSH refused", "Example CPU");
});

test("fleet: malformed receipts are errors", () => {
  assert.throws(() => fromFleetSummary({ job: fleetJob, results: [] }), /nonempty/);
  assert.throws(() => fromFleetHost(fleetJob, "box", { status: "weird" }), /unknown status/);
  assert.throws(() => fromFleetHost(fleetJob, "box", { ...passedHost, runs: [] }), /passed with no runs/);
  assert.throws(() => fromFleetHost(fleetJob, "box", { ...passedHost, runs: [{ total: 1, passed: 1, failed: [], missing: [] }] }), /seed/);
  assert.throws(() => fromFleetHost({ ...fleetJob, commit: "x" }, "box", passedHost), /git sha/);
});

const pkgReport = () => ({
  startedAt: "2026-12-18T09:00:00Z", finishedAt: "2026-12-18T09:10:00Z", result: "fail",
  environment: { platform: "win32", arch: "x64", node: "v24.1.0" },
  perf: [
    { key: "cli.version", value: 300, budget: 750, ok: true },
    { key: "speak.rtf", value: 4.5, budget: 4, ok: false },
    { key: "cache.prepare.warm:speak", value: 1000, budget: 3000, ok: true },
    { key: "npm.install", value: 20000, budget: null, ok: true },
  ],
  checks: [{ status: "pass" }, { status: "pass" }, { status: "fail", error: "Jane's file" }, { status: "skip" }],
});

test("local-package: per tool ms and RTF against budgets, check counts", () => {
  const rs = fromLocalPackage(pkgReport(), { git });
  rs.forEach(validateScore);
  assert.ok(rs.every(r => r.env.os === "win32" && r.env.node === "24.1.0" && r.at === "2026-12-18T09:10:00.000Z"));
  assert.deepEqual([find(rs, "cli.version").verdict, find(rs, "cli.version").tool, find(rs, "cli.version").unit], ["pass", null, "ms"]);
  assert.deepEqual([find(rs, "speak.rtf").verdict, find(rs, "speak.rtf").tool, find(rs, "speak.rtf").unit], ["fail", "speak", "x"]);
  assert.equal(find(rs, "cache.prepare.warm:speak").tool, "speak");
  assert.equal(find(rs, "npm.install").verdict, "info");
  assert.equal(find(rs, "checks_failed").value, 1);
  assert.equal(find(rs, "checks_failed").verdict, "fail");
  assert.equal(find(rs, "checks_passed").value, 2);
  noText(rs, "Jane");
  assert.throws(() => fromLocalPackage({ ...pkgReport(), result: undefined }, { git }), /unfinished/);
  assert.throws(() => fromLocalPackage({ ...pkgReport(), perf: [{ key: "x", value: "fast" }] }, { git }), /finite number/);
  assert.throws(() => fromLocalPackage({ ...pkgReport(), checks: [] }, { git }), /no failing check/);
});

const stat = v => ({ n: 0, p50: v, p90: v, p95: v, p99: v, max: v, p99_is_max: true });
const navStat = v => ({ ...stat(v), n: 100, p99_is_max: false });
const playStats = (n, v) => ({ ms: { ...stat(v), n }, generation: { ...stat(v), n }, compute: { ...stat(v), n } });
const voiceReceipt = mode => ({
  mode, commit: SHA, dirty: false, started: "2026-12-18T08:00:00.000Z", local: true, cached_weights_configured: true,
  passed: mode === "bench" ? 1 : 30, required: mode === "bench" ? 1 : mode === "quick" ? 8 : 21,
  signed_in_chatgpt: "unchecked", posthog_delivery: "unchecked", sentry_delivery: "unchecked",
  ...(mode === "bench" && { latency: { unit: "ms", method: "nearest rank",
    navigation: Object.fromEntries(["ttfb", "dom", "load", "fcp", "ready", "interactive"].map(k => [k, navStat(100)])),
    warm: playStats(20, 400), not_warm: playStats(1, 900) } }),
});

test("voice receipts: passed against required, bench latency p50 and p95 per phase", () => {
  const quick = fromVoiceReceipt(voiceReceipt("quick"));
  quick.forEach(validateScore);
  assert.deepEqual([quick.length, quick[0].metric, quick[0].verdict, quick[0].threshold.value], [1, "quick.passed", "pass", 8]);
  const bench = fromVoiceReceipt(voiceReceipt("bench"));
  bench.forEach(validateScore);
  assert.equal(find(bench, "bench.navigation.ready.p95_ms").value, 100);
  assert.equal(find(bench, "bench.warm.play.p50_ms").n, 20);
  assert.equal(find(bench, "bench.not_warm.compute.p95_ms").value, 900);
  assert.throws(() => fromVoiceReceipt({ ...voiceReceipt("quick"), commit: "abc" }), /full commit/);
  assert.throws(() => fromVoiceReceipt({ ...voiceReceipt("bench"), latency: undefined }), /latency/);
  assert.throws(() => fromVoiceReceipt({ ...voiceReceipt("sweep"), passed: "lots" }), /whole count/);
});

test("voice gate verdict becomes ok and problem count", () => {
  const ok = fromVoiceGate({ ok: true, problems: [] }, { git });
  assert.deepEqual(ok.map(r => r.verdict), ["pass", "pass"]);
  const bad = fromVoiceGate({ ok: false, problems: ["dist/qa/voice-quick.json: was made at abc"] }, { git });
  assert.deepEqual(bad.map(r => [r.metric, r.value, r.verdict]), [["ok", 0, "fail"], ["problems", 1, "fail"]]);
  noText(bad, "dist/qa");
  assert.throws(() => fromVoiceGate({}, { git }), /Malformed/);
});

test("store groups by commit and skips records already stored", () => {
  const dir = mkdtempSync(join(tmpdir(), "collect-"));
  const rs = [...fromBench(benchReport()), ...fromLocalPackage(pkgReport(), { git })];
  const first = store(rs, { dir });
  assert.deepEqual(first.map(w => w.commit).sort(), [SHA, "abcdef1"].sort());
  assert.ok(first.every(w => w.skipped === 0 && w.added > 0));
  const again = store(rs, { dir });
  assert.ok(again.every(w => w.added === 0));
  assert.equal(readScores({ commit: SHA, dir }).length, rs.filter(r => r.commit === SHA).length);
});

test("CLI: writes from files, and a missing or malformed file fails", () => {
  const dir = mkdtempSync(join(tmpdir(), "collect-cli-"));
  const fleet = join(dir, "fleet-run");
  mkdirSync(join(fleet, "hosts", "local"), { recursive: true });
  writeFileSync(join(fleet, "qa-run.json"), JSON.stringify(fleetJob));
  writeFileSync(join(fleet, "hosts", "local", "report.json"), JSON.stringify(passedHost));
  const bench = join(dir, "results.json");
  writeFileSync(bench, JSON.stringify(benchReport()));
  const logs = [], errors = [];
  const io = { log: s => logs.push(s), error: s => errors.push(s) };
  const scores = join(dir, "scores");
  assert.equal(main(["fleet", fleet, "--dir", scores], io), 0, errors.join("\n"));
  assert.equal(main(["bench", bench, "--dir", scores], io), 0, errors.join("\n"));
  const stored = readFileSync(join(scores, SHA + ".jsonl"), "utf8").trim().split("\n").map(l => JSON.parse(l));
  assert.ok(stored.some(r => r.check === "fleet.quick") && stored.some(r => r.check === "bench.transcribe"));
  assert.equal(main(["bench", join(dir, "nope.json"), "--dir", scores], io), 1);
  assert.match(errors.at(-1), /Cannot read/);
  writeFileSync(join(dir, "broken.json"), "{");
  assert.equal(main(["mcp-perf", join(dir, "broken.json"), "--dir", scores], io), 1);
  assert.match(errors.at(-1), /not valid JSON/);
  // One good and one bad file: the good one is stored, the bad one fails the command by name.
  const mixed = join(dir, "mixed");
  assert.equal(main(["bench", bench, join(dir, "broken.json"), "--dir", mixed], io), 1);
  assert.match(errors.at(-1), /broken\.json: .*not valid JSON/);
  assert.ok(readScores({ commit: SHA, dir: mixed }).length > 0);
  // A full voice set also records the gate's verdict at HEAD (these receipts are for another commit, so it fails).
  const receipts = MODES_LIST.map(m => { const f = join(dir, `voice-${m}.json`); writeFileSync(f, JSON.stringify(voiceReceipt(m))); return f; });
  logs.length = 0;
  assert.equal(main(["voice", ...receipts, "--dry-run", "--json"], io), 0, errors.join("\n"));
  const voice = JSON.parse(logs[0]).records;
  assert.equal(voice.filter(r => r.check === "voice-qa" && r.metric.endsWith(".passed")).length, 3);
  assert.equal(voice.find(r => r.check === "voice-gate" && r.metric === "ok").verdict, "fail");
  assert.equal(main(["nonsense", bench], io), 1);
  assert.equal(main([], io), 2);
  logs.length = 0;
  assert.equal(main(["bench", bench, "--dry-run", "--json", "--dir", join(dir, "none")], io), 0);
  assert.ok(JSON.parse(logs[0]).records.length > 0);
});

test("a discovery set keeps the metric names its stored scores have", () => {
  assert.deepEqual(["queries", "holdout", "holdout-v2", "adversarial-dev", "dev-2", "dev-10"].map(discoveryPrefix),
    ["", "holdout_", "holdout_v2_", "adversarial_dev_", "dev2_", "dev10_"]);
});
