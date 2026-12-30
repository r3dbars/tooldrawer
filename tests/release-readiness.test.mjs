// Tests for scripts/proof/release-readiness.mjs: exact-commit score & proof readiness,
// negative self-tests for wrong SHA and stale green, accurate skipped-check reporting,
// stub rejection, and OS-enforced read-only execution (no score writes).
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { score } from "../scripts/loop/contracts.mjs";
import {
  assessReleaseReadiness,
  COMPANION_OUTPUT_AUDIT,
  formatHuman,
  liveCatalogStatus,
  main,
  readProofStore,
  toolReadiness,
} from "../scripts/proof/release-readiness.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SCRIPT = join(ROOT, "scripts/proof/release-readiness.mjs");

test("public release guides point to the hold and read-only status before describing release checks", () => {
  for (const [file, heading] of [["agent-loop.md", "## Release gate"], ["proofs.md", "### What a release status covers"]]) {
    const first = readFileSync(join(ROOT, "docs", file), "utf8").split(heading + "\n\n")[1].split("\n\n")[0];
    assert.match(first, /distribution\.md#publishing-hold/, file);
    assert.match(first, /check mode/, file);
    assert.match(first, /`npm run release:status`/, file);
  }
});

const BASE = "b".repeat(40);
const HEAD = "c".repeat(40);
const OTHER = "a".repeat(40);
const NOW = "2026-12-24T12:00:00.000Z";
const FRESH_AT = "2026-12-23T12:00:00.000Z"; // 1 day old
const STALE_AT = "2026-12-15T12:00:00.000Z"; // 9 days old (> 7d)
const MID_AT = "2026-12-21T06:00:00.000Z"; // 3.25 days old (> 2d, < 7d)

const METRICS = {
  voice: { tasks: ["voice"], reference: "scripts/bench/voice.json" },
  transcribe: { tasks: ["transcribe"], reference: "scripts/bench/transcribe.json" },
};
const PROOFS = [
  { id: "field-regression", title: "Planted field regression", needs: [] },
  { id: "panel-outcome", title: "Panel outcome", needs: ["slot"] },
];

const rec = (commit, check, metric, value, extra = {}) =>
  score({
    check,
    metric,
    value,
    unit: extra.unit ?? "ratio",
    better: extra.better ?? "higher",
    tool: extra.tool ?? null,
    threshold: extra.threshold,
    n: extra.n,
    run_id: extra.run_id,
    git: { commit, dirty: Boolean(extra.dirty) },
    at: extra.at ?? FRESH_AT,
    missing: extra.missing ?? "skip",
  });

function fullScores(commit, { at = FRESH_AT, dirty = false, wer = 0.02, mismatched = 0, pkgSkipped = 0, pkgPassed = 40 } = {}) {
  return [
    rec(commit, "check", "passed", 15, { unit: "count", n: 15, threshold: { op: ">=", value: 15 }, at, dirty }),
    rec(commit, "check", "failed", 0, { unit: "count", better: "lower", n: 15, threshold: { op: "<=", value: 0 }, at, dirty }),
    rec(commit, "check", "skipped", 0, { unit: "count", better: "lower", n: 15, at, dirty }),
    rec(commit, "discovery", "top1_rate", 0.98, { threshold: { op: ">=", value: 0.9 }, at, dirty }),
    rec(commit, "discovery", "holdout_top1_rate", 0.95, { at, dirty }),
    rec(commit, "local-package", "checks_passed", pkgPassed, { unit: "count", at, dirty }),
    rec(commit, "local-package", "checks_failed", 0, { unit: "count", better: "lower", threshold: { op: "<=", value: 0 }, at, dirty }),
    rec(commit, "local-package", "checks_skipped", pkgSkipped, { unit: "count", better: "lower", at, dirty }),
    rec(commit, "qa-required", "passed", 10, { unit: "count", n: 10, threshold: { op: ">=", value: 10 }, at, dirty }),
    rec(commit, "qa-required", "failed", 0, { unit: "count", better: "lower", n: 10, threshold: { op: "<=", value: 0 }, at, dirty }),
    rec(commit, "parity", "pairs_matched", 120 - mismatched, { unit: "count", threshold: { op: ">=", value: 120 }, at, dirty }),
    rec(commit, "parity", "pairs_mismatched", mismatched, { unit: "count", better: "lower", threshold: { op: "<=", value: 0 }, at, dirty }),
    rec(commit, "parity", "pairs_failed", 0, { unit: "count", better: "lower", threshold: { op: "<=", value: 0 }, at, dirty }),
    rec(commit, "parity.cutout", "web:panel.match", 1, { unit: "bool", tool: "cutout", threshold: { op: "==", value: 1 }, at, dirty }),
    rec(commit, "bench.voice", "roundtrip_wer", wer, { better: "lower", tool: "voice", at, dirty }),
    rec(commit, "bench.transcribe", "wer.clean", 0.01, { better: "lower", tool: "transcribe", at, dirty }),
  ];
}

function proofReport(commit, rows, {
  stamp = "2026-12-23T120000Z",
  at = FRESH_AT,
  dirty = false,
  host = "local",
  mode = "proof",
  skipped = [],
} = {}) {
  return {
    v: 1,
    stamp,
    started_at: at,
    finished_at: at,
    commit,
    dirty,
    host,
    mode,
    skipped,
    verdict: rows.every(r => r.verdict === "pass") ? "pass" : "fail",
    proofs: rows,
  };
}

const okProof = (id, { mutations = [] } = {}) => ({
  id,
  title: id,
  needs: [],
  verdict: "pass",
  checks: [{ name: "real-output", pass: true, expected: "1", observed: "1" }],
  evidence: {},
  ms: 120,
  error: null,
  mutations,
});

function fakeGit({ head = HEAD, tags = { "live-20261218-bbbbbbb": BASE }, refs = {} } = {}) {
  const map = { HEAD: head, ...refs };
  for (const [tag, sha] of Object.entries(tags)) map[tag] = sha;
  return (...args) => {
    if (args[0] === "rev-parse" && args[1] === "HEAD") return head;
    if (args[0] === "rev-parse" && args[1] === "--verify") {
      const want = args[3].replace(/\^\{commit\}$/, "");
      if (map[want]) return map[want];
      if (/^[0-9a-f]{40}$/.test(want)) return want;
      throw Error("unknown ref " + want);
    }
    if (args[0] === "tag") return Object.keys(tags).join("\n");
    if (args[0] === "rev-list" && args[1] === "-n") return tags[args[3]];
    if (args[0] === "merge-base") return BASE;
    throw Error("unexpected git " + args.join(" "));
  };
}

function assess({
  byCommit = {},
  reports = [],
  head = HEAD,
  git,
  now = NOW,
  maxAgeDays = 7,
  requireMutations = false,
  proofs = PROOFS,
  liveTools = Object.keys(METRICS),
  metrics = METRICS,
  pending = [],
  fileExists = () => true,
  proofsDir,
  fromDisk = false,
} = {}) {
  return assessReleaseReadiness({
    commit: head,
    now,
    maxAgeDays,
    requireMutations,
    git: git ?? fakeGit({ head }),
    load: c => byCommit[c] ?? [],
    ...(fromDisk ? {} : { reports }),
    proofs,
    metrics,
    pending,
    liveTools,
    fileExists,
    noise: null,
    ...(proofsDir && { proofsDir }),
  });
}

test("all-green exact commit passes and formats concise human, JSON and combined summaries", async () => {
  const byCommit = { [BASE]: fullScores(BASE, { at: STALE_AT }), [HEAD]: fullScores(HEAD) };
  const reports = [proofReport(HEAD, [okProof("field-regression"), okProof("panel-outcome")])];

  const report = await assess({ byCommit, reports });
  assert.equal(report.ready, true);
  assert.equal(report.verdict, "ready");
  assert.equal(report.commit, HEAD);
  assert.deepEqual(report.counts, { total: 11, passed: 11, failed: 0, missing: 0, stale: 0, skipped: 0 });
  assert.equal(report.score_gate.ok, true);
  assert.equal(report.scope.read_only, true);
  assert.equal(report.scope.writes_scores, false);
  assert.equal(report.scope.companion_parity_content_audit, COMPANION_OUTPUT_AUDIT);
  assert.equal(report.catalog.ok, true);
  assert.deepEqual(report.catalog.live, ["voice", "transcribe"]);
  assert.equal(report.tools.length, 2);
  assert.ok(report.tools.every(t => t.status === "passed" && t.blocking.length === 0));

  const human = formatHuman(report);
  assert.match(human, /Release readiness: READY/);
  assert.match(human, /11 passed, 0 failed, 0 missing, 0 stale, 0 skipped/);
  assert.match(human, /Catalog: 2 live tools/);
  assert.match(human, /\| voice \| passed \|/);
  assert.match(human, /scripts\/proof\/output-audit\.mjs/);

  const lines = [];
  const codeJson = await main(["--json"], {
    out: s => lines.push(s),
    err: s => { throw Error("unexpected stderr: " + s); },
    options: { git: fakeGit(), load: c => byCommit[c] ?? [], reports, proofs: PROOFS, metrics: METRICS, liveTools: Object.keys(METRICS), fileExists: () => true, noise: null, now: NOW },
  });
  assert.equal(codeJson, 0);
  const parsed = JSON.parse(lines.join("\n"));
  assert.equal(parsed.ready, true);
  assert.equal(parsed.counts.passed, 11);
  assert.equal(parsed.catalog.ok, true);
  assert.equal(parsed.tools.length, 2);

  const bothOut = [];
  const codeBoth = await main(["--both"], {
    out: s => bothOut.push(s),
    err: s => { throw Error("unexpected stderr: " + s); },
    options: { git: fakeGit(), load: c => byCommit[c] ?? [], reports, proofs: PROOFS, metrics: METRICS, liveTools: Object.keys(METRICS), fileExists: () => true, noise: null, now: NOW },
  });
  assert.equal(codeBoth, 0);
  const joined = bothOut.join("\n");
  assert.match(joined, /Release readiness: READY/);
  const jsonPart = joined.slice(joined.indexOf("\n{") + 1);
  assert.equal(JSON.parse(jsonPart).ready, true);
});

test("negative self-test: wrong SHA scores and proof reports never pass the target commit", async () => {
  // OTHER has 100% fresh green scores and proofs; HEAD has none.
  const byCommit = { [BASE]: fullScores(BASE), [OTHER]: fullScores(OTHER) };
  const reports = [proofReport(OTHER, [okProof("field-regression"), okProof("panel-outcome")])];

  const report = await assess({ byCommit, reports, head: HEAD });
  assert.equal(report.ready, false);
  assert.equal(report.counts.passed, 1, "only baseline exists; zero candidate checks may pass");
  assert.equal(report.counts.missing, 10);
  assert.equal(report.rejected.other_commit_proof_reports, 1);

  const pRow = report.checks.find(c => c.id === "proof:field-regression");
  assert.equal(pRow.status, "missing");
  assert.equal(pRow.other_commit.commit, OTHER);
  assert.match(pRow.detail, new RegExp(OTHER.slice(0, 7)));

  // Sneaky wrong-SHA records returned when loading HEAD must also be rejected.
  const tampered = await assess({
    byCommit: { [BASE]: fullScores(BASE), [HEAD]: fullScores(OTHER) },
    reports: [proofReport(OTHER, [okProof("field-regression"), okProof("panel-outcome")])],
    head: HEAD,
  });
  assert.equal(tampered.ready, false);
  assert.equal(tampered.counts.passed, 1);
  assert.equal(tampered.counts.missing, 10);
  assert.equal(tampered.rejected.wrong_commit_scores, fullScores(OTHER).length);

  // Dirty-tree scores and dirty proof reports at exact HEAD are also rejected.
  const dirtyOnly = await assess({
    byCommit: { [BASE]: fullScores(BASE), [HEAD]: fullScores(HEAD, { dirty: true }) },
    reports: [proofReport(HEAD, [okProof("field-regression"), okProof("panel-outcome")], { dirty: true })],
    head: HEAD,
  });
  assert.equal(dirtyOnly.ready, false);
  assert.equal(dirtyOnly.counts.missing, 10);
  assert.equal(dirtyOnly.rejected.dirty_scores, fullScores(HEAD).length);
  assert.equal(dirtyOnly.rejected.dirty_proof_reports, 1);
  assert.equal(dirtyOnly.checks.find(c => c.id === "score:check").dirty_only, true);
  assert.equal(dirtyOnly.checks.find(c => c.id === "proof:field-regression").dirty_only, true);
});

test("negative self-test: stale green scores and proofs fail readiness as stale, never passed", async () => {
  const byCommit = { [BASE]: fullScores(BASE, { at: STALE_AT }), [HEAD]: fullScores(HEAD, { at: STALE_AT }) };
  const reports = [proofReport(HEAD, [okProof("field-regression"), okProof("panel-outcome")], { at: STALE_AT, stamp: "2026-12-15T120000Z" })];

  const report = await assess({ byCommit, reports, maxAgeDays: 7 });
  assert.equal(report.ready, false);
  assert.equal(report.score_gate.ok, true, "scoreGate itself saw no regression");
  assert.equal(report.counts.passed, 1, "only baseline is non-candidate; all 10 stale-green checks must be stale");
  assert.equal(report.counts.stale, 10);
  assert.equal(report.counts.failed, 0);
  assert.match(formatHuman(report), /10 stale/);

  // Custom --max-age-days 2 catches 3.25-day-old green checks.
  const tight = await assess({
    byCommit: { [BASE]: fullScores(BASE, { at: STALE_AT }), [HEAD]: fullScores(HEAD, { at: MID_AT }) },
    reports: [proofReport(HEAD, [okProof("field-regression"), okProof("panel-outcome")], { at: MID_AT })],
    maxAgeDays: 2,
  });
  assert.equal(tight.ready, false);
  assert.equal(tight.counts.stale, 10);

  // One stale proof alongside fresh scores still blocks readiness.
  const oneStale = await assess({
    byCommit: { [BASE]: fullScores(BASE), [HEAD]: fullScores(HEAD, { at: FRESH_AT }) },
    reports: [
      proofReport(HEAD, [okProof("field-regression")], { at: STALE_AT, stamp: "2026-12-15T120000Z" }),
      proofReport(HEAD, [okProof("panel-outcome")], { at: FRESH_AT, stamp: "2026-12-23T120000Z" }),
    ],
  });
  assert.equal(oneStale.ready, false);
  assert.equal(oneStale.counts.stale, 1);
  assert.equal(oneStale.checks.find(c => c.id === "proof:field-regression").status, "stale");
  assert.equal(oneStale.checks.find(c => c.id === "proof:panel-outcome").status, "passed");

  // Stale pass superseded by a fresh pass becomes passed; stale fail stays failed.
  const superseded = await assess({
    byCommit: { [BASE]: fullScores(BASE), [HEAD]: [...fullScores(HEAD, { at: STALE_AT }), ...fullScores(HEAD, { at: FRESH_AT })] },
    reports: [
      proofReport(HEAD, [okProof("field-regression")], { at: STALE_AT, stamp: "2026-12-15T120000Z" }),
      proofReport(HEAD, [okProof("field-regression"), okProof("panel-outcome")], { at: FRESH_AT, stamp: "2026-12-23T120000Z" }),
    ],
  });
  assert.equal(superseded.ready, true);

  const staleFail = await assess({
    byCommit: { [BASE]: fullScores(BASE), [HEAD]: fullScores(HEAD, { at: FRESH_AT }) },
    reports: [
      proofReport(HEAD, [{ ...okProof("field-regression"), verdict: "fail", checks: [{ name: "a", pass: false, expected: "1", observed: "0" }] }], { at: STALE_AT, stamp: "2026-12-15T120000Z" }),
      proofReport(HEAD, [okProof("panel-outcome")], { at: FRESH_AT, stamp: "2026-12-23T120000Z" }),
    ],
  });
  assert.equal(staleFail.ready, false);
  const fRow = staleFail.checks.find(c => c.id === "proof:field-regression");
  assert.equal(fRow.status, "failed", "stale failure must remain failed, not stale");
  assert.equal(fRow.stale, true);
});

test("skipped proofs and skipped score checks are reported accurately and never counted as passes", async () => {
  const byCommit = { [BASE]: fullScores(BASE), [HEAD]: fullScores(HEAD) };
  // Partial proof run: ran field-regression, skipped panel-outcome.
  const partial = proofReport(HEAD, [okProof("field-regression")], { skipped: ["panel-outcome"], stamp: "2026-12-23T120000Z" });
  const r1 = await assess({ byCommit, reports: [partial] });
  assert.equal(r1.ready, false);
  assert.equal(r1.counts.skipped, 1);
  assert.equal(r1.counts.missing, 0);
  const skippedProof = r1.checks.find(c => c.id === "proof:panel-outcome");
  assert.equal(skippedProof.status, "skipped");
  assert.match(skippedProof.detail, /skipped in partial proof run/);

  // Later clean run of panel-outcome clears the skipped status.
  const followup = proofReport(HEAD, [okProof("panel-outcome")], { skipped: ["field-regression"], stamp: "2026-12-23T130000Z", at: "2026-12-23T13:00:00.000Z" });
  const r2 = await assess({ byCommit, reports: [partial, followup] });
  assert.equal(r2.ready, true);
  assert.equal(r2.counts.skipped, 0);

  // Score check with only verdict: "skip" records is skipped (not passed, not missing).
  const skipOnlyHead = fullScores(HEAD).filter(r => r.check !== "bench.voice");
  skipOnlyHead.push(rec(HEAD, "bench.voice", "roundtrip_wer", null, { better: "lower", tool: "voice" }));
  const r3 = await assess({ byCommit: { [BASE]: fullScores(BASE), [HEAD]: skipOnlyHead }, reports: [partial, followup] });
  assert.equal(r3.ready, false);
  assert.equal(r3.checks.find(c => c.id === "score:bench.voice").status, "skipped");

  // check run with skipped step written 1ms earlier than `passed` is caught and never passes:
  // when baseline had 0 skipped, scoreGate flags regression (failed) while still reporting skipped_steps;
  // when baseline also had 1 skipped (so scoreGate sees no regression), readiness still marks it skipped (not passed).
  const jitterHead = fullScores(HEAD).filter(r => r.check !== "check");
  jitterHead.push(
    rec(HEAD, "check", "step.worker-start.passed", null, { unit: "bool", at: "2026-12-23T12:00:00.001Z" }),
    rec(HEAD, "check", "passed", 15, { unit: "count", n: 15, threshold: { op: ">=", value: 15 }, at: "2026-12-23T12:00:00.002Z" }),
    rec(HEAD, "check", "failed", 0, { unit: "count", better: "lower", n: 15, threshold: { op: "<=", value: 0 }, at: "2026-12-23T12:00:00.002Z" }),
    rec(HEAD, "check", "skipped", 1, { unit: "count", better: "lower", n: 15, at: "2026-12-23T12:00:00.002Z" }),
  );
  const r4 = await assess({ byCommit: { [BASE]: fullScores(BASE), [HEAD]: jitterHead }, reports: [partial, followup] });
  assert.equal(r4.ready, false);
  const chkRegressed = r4.checks.find(c => c.id === "score:check");
  assert.equal(chkRegressed.status, "failed");
  assert.equal(chkRegressed.skipped_steps, 1);
  assert.deepEqual(chkRegressed.skipped_items, ["step.worker-start.passed"]);

  const baseAlsoSkipped = fullScores(BASE).map(r => (r.check === "check" && r.metric === "skipped" ? { ...r, value: 1 } : r));
  const r4b = await assess({ byCommit: { [BASE]: baseAlsoSkipped, [HEAD]: jitterHead }, reports: [partial, followup] });
  assert.equal(r4b.ready, false);
  const chkSkipped = r4b.checks.find(c => c.id === "score:check");
  assert.equal(chkSkipped.status, "skipped");
  assert.equal(chkSkipped.skipped_steps, 1);
  assert.deepEqual(chkSkipped.skipped_items, ["step.worker-start.passed"]);

  // local-package quick --skip-models run surfaces skipped_subchecks accurately; 0 passed + 17 skipped is skipped.
  const quickPkg = await assess({
    byCommit: { [BASE]: fullScores(BASE, { pkgSkipped: 15, pkgPassed: 33 }), [HEAD]: fullScores(HEAD, { pkgSkipped: 17, pkgPassed: 33 }) },
    reports: [partial, followup],
  });
  assert.equal(quickPkg.ready, false);
  assert.equal(quickPkg.checks.find(c => c.id === "score:local-package").status, "skipped");
  assert.equal(quickPkg.checks.find(c => c.id === "score:local-package").skipped_steps, 17);
  assert.equal(quickPkg.skipped_subchecks.length, 1);
  assert.match(quickPkg.skipped_subchecks[0].note, /quick run skipped 17/);
  assert.match(formatHuman(quickPkg), /Skipped sub-checks:/);

  const allSkippedPkg = await assess({
    byCommit: { [BASE]: fullScores(BASE, { pkgSkipped: 17, pkgPassed: 0 }), [HEAD]: fullScores(HEAD, { pkgSkipped: 17, pkgPassed: 0 }) },
    reports: [partial, followup],
  });
  assert.equal(allSkippedPkg.ready, false);
  assert.equal(allSkippedPkg.checks.find(c => c.id === "score:local-package").status, "skipped");
});

test("rejects regressions, parity mismatches, missing baseline, stub proofs, and uncaught mutations", async () => {
  // Benchmark regression + parity mismatch + missing another check all reported together.
  const headBad = fullScores(HEAD, { wer: 0.25, mismatched: 2 }).filter(r => r.check !== "bench.transcribe");
  const stubProof = { ...okProof("field-regression"), checks: [] }; // empty checks stub
  const uncaughtMut = okProof("panel-outcome", { mutations: [{ id: "m1", caught: false, outcome: "not_caught" }] });

  const report = await assess({
    byCommit: { [BASE]: fullScores(BASE), [HEAD]: headBad },
    reports: [proofReport(HEAD, [stubProof, uncaughtMut])],
  });
  assert.equal(report.ready, false);
  assert.equal(report.checks.find(c => c.id === "score:bench.voice").status, "failed");
  assert.equal(report.checks.find(c => c.id === "score:parity").status, "failed");
  assert.equal(report.checks.find(c => c.id === "score:bench.transcribe").status, "missing");
  assert.equal(report.checks.find(c => c.id === "proof:field-regression").status, "failed");
  assert.match(report.checks.find(c => c.id === "proof:field-regression").detail, /stub rejected/);
  assert.equal(report.checks.find(c => c.id === "proof:panel-outcome").status, "failed");

  // Missing baseline still catches candidate threshold failure.
  const noBase = await assess({
    byCommit: { [HEAD]: fullScores(HEAD, { mismatched: 1 }) },
    reports: [proofReport(HEAD, [okProof("field-regression"), okProof("panel-outcome")])],
  });
  assert.equal(noBase.ready, false);
  assert.equal(noBase.checks.find(c => c.id === "gate:baseline").status, "missing");
  assert.equal(noBase.checks.find(c => c.id === "score:parity").status, "failed");

  // --require-mutations rejects missing or stale mutation runs even when clean proof passed.
  const noMut = await assess({
    byCommit: { [BASE]: fullScores(BASE), [HEAD]: fullScores(HEAD) },
    reports: [proofReport(HEAD, [okProof("field-regression"), okProof("panel-outcome")])],
    requireMutations: true,
  });
  assert.equal(noMut.ready, false);
  assert.equal(noMut.checks.find(c => c.id === "proof:field-regression").status, "missing");
});

test("read-only execution: OS permission model blocks writes and leaves score/proof stores untouched", t => {
  const dir = mkdtempSync(join(tmpdir(), "td-readiness-ro-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const store = join(dir, "scores");
  const dist = join(dir, "dist-scores");
  const proofsDir = join(dir, "proofs");
  mkdirSync(store, { recursive: true });
  mkdirSync(dist, { recursive: true });
  mkdirSync(proofsDir, { recursive: true });

  // Write real score files for HEAD and OTHER into temp store, plus a proof report for OTHER.
  const realHead = execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim();
  const baseTag = execFileSync("git", ["tag", "--list", "live-*", "--merged", "HEAD", "--sort=-creatordate"], { cwd: ROOT, encoding: "utf8" })
    .trim().split("\n")[0];
  const baseCommit = baseTag
    ? execFileSync("git", ["rev-list", "-n", "1", baseTag], { cwd: ROOT, encoding: "utf8" }).trim()
    : BASE;

  writeFileSync(join(store, baseCommit + ".jsonl"), fullScores(baseCommit).map(r => JSON.stringify(r)).join("\n") + "\n");
  writeFileSync(join(store, OTHER + ".jsonl"), fullScores(OTHER).map(r => JSON.stringify(r)).join("\n") + "\n");
  writeFileSync(join(proofsDir, "2026-12-23T120000Z.json"), JSON.stringify(proofReport(OTHER, [okProof("field-regression")])) + "\n");

  const snap = folder => readdirSync(folder).sort().map(f => {
    const p = join(folder, f);
    return { f, size: statSync(p).size, body: readFileSync(p, "utf8") };
  });
  const before = { store: snap(store), dist: snap(dist), proofs: snap(proofsDir) };

  // Run with Node's --permission model allowing reads only (NO --allow-fs-write).
  const res = spawnSync(
    process.execPath,
    [
      "--permission",
      "--allow-fs-read=*",
      "--allow-child-process",
      SCRIPT,
      "--commit", realHead,
      "--baseline", baseCommit,
      "--store", store,
      "--dist", dist,
      "--proofs-dir", proofsDir,
      "--now", NOW,
      "--json",
    ],
    { cwd: ROOT, encoding: "utf8" },
  );

  assert.equal(res.status, 1, `expected exit 1 (not ready), stderr: ${res.stderr}`);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.commit, realHead);
  assert.equal(parsed.ready, false);
  assert.equal(parsed.scope.read_only, true);
  assert.equal(parsed.scope.writes_scores, false);
  assert.equal(parsed.rejected.other_commit_proof_reports, 1);

  // Verify zero writes occurred in store, dist, or proofsDir.
  assert.deepEqual({ store: snap(store), dist: snap(dist), proofs: snap(proofsDir) }, before);
});

test("CLI --help and bad argument handling", async () => {
  const help = spawnSync(process.execPath, [SCRIPT, "--help"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /node scripts\/proof\/release-readiness\.mjs/);

  const quiet = () => {};
  const errLines = [];
  for (const args of [["--unknown"], ["--max-age-days", "0"], ["--now", "not-a-date"], ["--json", "--both"], ["--commit", ""]]) {
    const code = await main(args, { out: quiet, err: s => errLines.push(s), options: { git: fakeGit(), load: () => [], reports: [], proofs: PROOFS, metrics: METRICS, noise: null } });
    assert.equal(code, 2, "expected exit 2 for " + args.join(" "));
  }
});

test("one fresh metric cannot refresh an old green score and future receipts cannot pass", async () => {
  const scores = fullScores(HEAD);
  scores.find(r => r.check === "qa-required" && r.metric === "failed").at = STALE_AT;
  const report = await assess({
    byCommit: { [BASE]: fullScores(BASE), [HEAD]: scores },
    reports: [proofReport(HEAD, [okProof("field-regression")], { at: "2026-12-25T12:00:00Z" })],
  });
  assert.equal(report.checks.find(c => c.id === "score:qa-required").status, "stale");
  assert.equal(report.checks.find(c => c.id === "proof:field-regression").status, "stale");
});

test("saved package receipts cover only the exact deliberate omissions in one fresh clean run", async () => {
  const { fromLocalPackage } = await import("../scripts/loop/collect.mjs");
  const pass = (phase, name) => ({ phase, name, status: "pass" });
  const skip = (phase, name) => ({ phase, name, status: "skip", reason: "--skip-models" });
  const models = ["cache prepare speak (two processes at once)", "every cached file matches its SHA-256"];
  const receipt = quick => ({
    git: { commit: HEAD, dirty: false }, result: "pass", finishedAt: quick ? FRESH_AT : MID_AT,
    environment: { platform: "darwin", arch: "arm64", node: "v24.0.0", ci: false,
      cpuModel: "test", cpus: 4, memoryGb: 16, osRelease: "27.0.0" },
    package: { name: "tooldrawer", version: "1.0.0", tarballSha256: "1".repeat(64) },
    options: { "skip-models": quick },
    perf: [{ key: "cli.help", value: 50, budget: 1000 }],
    ...(quick && { omittedModels: models }),
    checks: [pass("pack", "npm pack"), ...quick ? [
      skip("models", "model downloads"), skip("tools", "speak CLI scenario"), skip("mcp", "speak MCP scenario"),
    ] : [
      ...models.map(name => pass("models", name)), pass("tools", "speak CLI output is correct"),
      pass("mcp", "speak MCP output is correct"),
    ]],
  });
  const read = r => fromLocalPackage(JSON.parse(JSON.stringify(r)), { git: r.git ?? { commit: HEAD, dirty: false } });
  const evaluate = async (edit = () => {}, changeRows = () => {}) => {
    const q = receipt(true), f = receipt(false);
    edit(q, f);
    const quick = read(q), full = read(f);
    changeRows(quick, full);
    const base = read(receipt(true)).map(r => ({ ...r, commit: BASE }));
    const report = await assess({ byCommit: { [BASE]: base, [HEAD]: [...quick, ...full] } });
    return report.checks.find(c => c.id === "score:local-package");
  };
  const ok = await evaluate();
  assert.equal(ok.status, "passed", ok.detail);
  assert.equal(ok.covered_steps, 3);
  assert.equal(ok.skipped_steps, 0);
  for (const edit of [
    (q, f) => delete f.git,
    (q, f) => f.git.dirty = true,
    (q, f) => f.git.commit = OTHER,
    (q, f) => f.finishedAt = STALE_AT,
    (q, f) => f.package.tarballSha256 = "2".repeat(64),
    (q, f) => f.package.version = "2.0.0",
    (q, f) => f.environment.cpuModel = "other",
    (q, f) => f.checks.splice(2, 1),
    (q, f) => f.checks[3].name = "other CLI output is correct",
    (q, f) => f.checks[4] = f.checks[3],
    q => q.checks[2].reason = "missing encoder",
    q => delete q.omittedModels,
  ]) assert.equal((await evaluate(edit)).status, "skipped", String(edit));
  assert.equal((await evaluate((q, f) => f.checks[1].status = "skip")).skipped_steps, 4);
  assert.equal((await evaluate((q, f) => { f.result = "fail"; f.checks[1].status = "fail"; })).status, "failed");
  assert.equal((await evaluate(q => q.perf[0].value = 1500)).status, "failed");
  assert.equal((await evaluate(undefined, (q, f) => f.pop())).status, "skipped");
  assert.equal((await evaluate(undefined, (q, f) => f[0].env.arch = "other")).status, "skipped");
  assert.equal((await evaluate(undefined, q => q.pop())).status, "failed");
  assert.notEqual((await evaluate(undefined, (q, f) => f.push({ ...f[0], at: FRESH_AT }))).status, "passed");
  assert.equal((await evaluate(undefined, (q, f) => f.push({ ...f[0], at: "2026-12-22T12:00:00Z" }))).status, "skipped");
  assert.throws(() => fromLocalPackage(receipt(false), { git: { commit: OTHER, dirty: false } }), /commit mismatch/);
});

test("live catalog status flags missing metrics, retired ids, pending live tools and missing files", () => {
  const cat = liveCatalogStatus({
    liveTools: ["voice", "cutout", "find-moments"],
    metrics: {
      voice: { tasks: ["voice"], reference: "voice.json" },
      erase: { tasks: ["erase"], reference: "erase.json" },
    },
    pending: ["find-moments"],
    fileExists: p => String(p).endsWith("voice.json"),
  });
  assert.equal(cat.ok, false);
  assert.deepEqual(cat.missing_metrics, ["cutout"]);
  assert.deepEqual(cat.retired_metrics, ["erase"]);
  assert.deepEqual(cat.pending_live, ["find-moments"]);
  assert.deepEqual(cat.missing_references, []);
});

test("missing benchmark reference files fail catalog even when scores are green", async () => {
  const report = await assess({
    byCommit: { [BASE]: fullScores(BASE), [HEAD]: fullScores(HEAD) },
    reports: [proofReport(HEAD, [okProof("field-regression"), okProof("panel-outcome")])],
    fileExists: () => false,
  });
  assert.equal(report.ready, false);
  assert.equal(report.catalog.ok, false);
  assert.equal(report.counts.passed, 11, "score and proof rows stay green; catalog is a sidecar");
  assert.ok(report.catalog.missing_references.some(r => r.tool === "voice"));
  assert.match(formatHuman(report), /missing benchmark files/);
});

test("a live tool without TOOL_METRICS, or a retired metrics id, blocks ready", async () => {
  const missing = await assess({
    byCommit: { [BASE]: fullScores(BASE), [HEAD]: fullScores(HEAD) },
    reports: [proofReport(HEAD, [okProof("field-regression"), okProof("panel-outcome")])],
    liveTools: ["voice", "transcribe", "cutout"],
  });
  assert.equal(missing.ready, false);
  assert.deepEqual(missing.catalog.missing_metrics, ["cutout"]);
  assert.ok(missing.tools.find(t => t.id === "cutout").blocking.some(b => /TOOL_METRICS/.test(b)));
  assert.match(formatHuman(missing), /metrics missing for cutout/);

  const retired = await assess({
    byCommit: { [BASE]: fullScores(BASE), [HEAD]: fullScores(HEAD) },
    reports: [proofReport(HEAD, [okProof("field-regression"), okProof("panel-outcome")])],
    metrics: { ...METRICS, erase: { tasks: ["erase"], reference: "erase.json" } },
  });
  assert.equal(retired.ready, false);
  assert.deepEqual(retired.catalog.retired_metrics, ["erase"]);
  assert.match(formatHuman(retired), /stale TOOL_METRICS: erase/);
});

test("unreadable proof receipts fail ready instead of being skipped", async () => {
  const dir = mkdtempSync(join(tmpdir(), "td-proofs-"));
  try {
    writeFileSync(join(dir, "2026-12-23T120000Z.json"), "{");
    writeFileSync(join(dir, "2026-12-23T120001Z.json"), JSON.stringify(proofReport(HEAD, [okProof("field-regression"), okProof("panel-outcome")])));
    writeFileSync(join(dir, "notes.txt"), "not a receipt");
    const store = readProofStore(dir);
    assert.equal(store.reports.length, 1);
    assert.equal(store.unreadable.length, 1);
    assert.equal(store.unreadable[0].file, "2026-12-23T120000Z.json");

    const report = await assess({
      byCommit: { [BASE]: fullScores(BASE), [HEAD]: fullScores(HEAD) },
      fromDisk: true,
      proofsDir: dir,
    });
    assert.equal(report.ready, false);
    assert.equal(report.catalog.ok, false);
    assert.equal(report.rejected.unreadable_proof_reports, 1);
    assert.match(formatHuman(report), /unreadable proof receipts/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("toolReadiness reports the worst bench status per live tool", () => {
  const rows = toolReadiness(["voice", "cutout"], [
    { id: "score:bench.voice", status: "stale", detail: "age 9d" },
  ], { voice: { tasks: ["voice"] } });
  assert.equal(rows.find(t => t.id === "voice").status, "stale");
  assert.equal(rows.find(t => t.id === "cutout").status, "missing");
  assert.ok(rows.find(t => t.id === "cutout").blocking.some(b => /TOOL_METRICS/.test(b)));
});
