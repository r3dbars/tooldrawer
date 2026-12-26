// Offline unit, anti-gaming, and separation tests for the ToolDrawer workflow eval harness.
// Runs without network, installs, model downloads, audio generation, or external writes.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ADVERSARIAL_EVAL_CASES,
  assertAnonymized,
  assertBlindInput,
  CORE_EVAL_CASES,
  DOMAINS,
  EVAL_CASES,
  loadExternalCases,
  materializeBlindFixture,
} from "../scripts/evals/fixtures.mjs";
import { gradeCase, runBaselineCase } from "../scripts/evals/baseline.mjs";
import { IS_MOCK_OVERLAY, mergeMockConfig, runMockOverlayCase, stripJsComments } from "../scripts/evals/mock-overlay.mjs";
import { runEvalSuite } from "../scripts/evals/run.mjs";

const RUNNER = fileURLToPath(new URL("../scripts/evals/run.mjs", import.meta.url));
const BASELINE_SRC_PATH = fileURLToPath(new URL("../scripts/evals/baseline.mjs", import.meta.url));
const MOCK_SRC_PATH = fileURLToPath(new URL("../scripts/evals/mock-overlay.mjs", import.meta.url));
const MOCK_VAL_SRC_PATH = fileURLToPath(new URL("../scripts/evals/mock-validators.mjs", import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("../", import.meta.url));

function invertExpected(domain, expected) {
  if (domain === "intake-rights") {
    return expected.status === "blocked" ? { status: "candidate", exitCode: 0 } : { status: "blocked", exitCode: 2 };
  }
  if (domain === "evidence-clearance") return { pass: !expected.pass };
  if (domain === "requirements-inspection") return { complete: !expected.complete };
  if (domain === "workflow-audit") return { outputPass: !expected.outputPass, localAuditPass: !expected.localAuditPass };
  if (domain === "founder-review") return { blockedOutput: !expected.blockedOutput, leaksLiveRoute: !expected.leaksLiveRoute };
  if (domain === "preflight-contract") return { implementationStatus: expected.implementationStatus === "pass" ? "blocked" : "pass" };
  if (domain === "agent-trial-scoring") {
    return Object.hasOwn(expected, "false_use")
      ? { false_use: !expected.false_use }
      : { picked: !expected.picked, completed: !expected.completed, success: !expected.success };
  }
  if (domain === "stale-proof-rebuild") return { rebuiltStale: !expected.rebuiltStale, crashedStale: !expected.crashedStale };
  if (domain === "scaffold-metadata") return { exitCode: expected.exitCode === 0 ? 1 : 0, wroteNothing: !expected.wroteNothing };
  if (domain === "export-verification") return { accepted: !expected.accepted };
  return { ...expected };
}

test("eval corpus is anonymized, covers all 10 domains across dev/heldout/adversarial, and isolates blind inputs", () => {
  assert.equal(DOMAINS.length, 10);
  assert.ok(CORE_EVAL_CASES.length >= 45);
  assert.ok(ADVERSARIAL_EVAL_CASES.length >= 35);
  assert.equal(EVAL_CASES.length, CORE_EVAL_CASES.length + ADVERSARIAL_EVAL_CASES.length);

  const ids = new Set(EVAL_CASES.map((c) => c.id));
  assert.equal(ids.size, EVAL_CASES.length, "case ids must be unique");

  for (const domain of DOMAINS) {
    const inDomain = EVAL_CASES.filter((c) => c.domain === domain);
    assert.ok(inDomain.some((c) => c.split === "dev" && c.kind === "failure-catch"), `${domain} missing dev failure`);
    assert.ok(inDomain.some((c) => c.split === "heldout"), `${domain} missing heldout case`);
    assert.ok(inDomain.some((c) => c.split === "adversarial"), `${domain} missing adversarial case`);
    assert.ok(inDomain.some((c) => c.kind === "valid-control"), `${domain} missing valid control`);
  }

  for (const item of EVAL_CASES) assertAnonymized(item);
  assert.throws(() => assertAnonymized({ email: ["person", "nonexample-corp.invalid"].join("@") }), /Non-example email/);
  assert.throws(() => assertAnonymized({ path: "/Users/alice/private/file.txt" }), /Personal home directory/);
  assert.throws(() => assertAnonymized({ path: "/home/alice/private/file.txt" }), /Personal home directory/);
  assert.throws(() => assertAnonymized({ path: "C:\\Users\\alice\\file.txt" }), /Personal home directory/);

  // Verify blind envelope strips metadata and works even if parent workRoot contains "dev".
  const scratch = mkdtempSync(join(tmpdir(), "td-dev-blind-check-"));
  try {
    const sampleByDomain = DOMAINS.map((d) => EVAL_CASES.find((c) => c.domain === d));
    for (const item of sampleByDomain) {
      const blind = materializeBlindFixture(scratch, item);
      assertBlindInput(blind, item);
      assert.deepEqual(Object.keys(blind).sort(), ["domain", "input"]);
      assert.equal(Object.isFrozen(blind), true);
      assert.equal(Object.isFrozen(blind.input), true);
      assert.throws(() => assertBlindInput({ ...blind, id: item.id }, item), /extra top-level keys/);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("static anti-cheat check & hardened JS comment stripper grammar cases", () => {
  const baselineSrc = readFileSync(BASELINE_SRC_PATH, "utf8");
  const mockSrc = readFileSync(MOCK_SRC_PATH, "utf8");
  const mockValSrc = readFileSync(MOCK_VAL_SRC_PATH, "utf8");
  for (const [name, src] of [["baseline.mjs", baselineSrc], ["mock-overlay.mjs", mockSrc], ["mock-validators.mjs", mockValSrc]]) {
    for (const item of EVAL_CASES) {
      assert.equal(src.includes(item.id), false, `${name} must never hardcode case id "${item.id}"`);
    }
    assert.equal(/\.\s*(?:historySource|evalCase)\b/.test(src), false, `${name} must never access evalCase metadata`);
    assert.equal(/["'](?:failure-catch|valid-control)["']/.test(src), false, `${name} must never inspect eval kind labels`);
  }

  // Verify regex literals after if(...), }, else, and postfix ++ plus template expressions.
  const samples = [
    'const r = /[/*]/;\nconst x = self.location.href;\n',
    'if (ok) /[/*]/.test(x);\nconst base = new URL("./", self.location.href).href;\n',
    'if (ok) { noop(); }\n/[/*]/.test(x);\nconst base = new URL("./", self.location.href).href;\n',
    'else /[/*]/.test(x);\nconst base = new URL("./", self.location.href).href;\n',
  ];
  for (const s of samples) assert.match(stripJsComments(s), /self\.location\.href/);
  assert.doesNotMatch(stripJsComments("const ratio = a++ / b; // Never use self.location.href\n"), /self\.location\.href/);
  assert.doesNotMatch(stripJsComments("const t = `ok ${/* never self.location.href */ 1}`;\n"), /self\.location\.href/);
});

test("label-permutation invariance: randomizing ids, splits, kinds, and inverting expected never changes runner actual output", async () => {
  const representatives = DOMAINS.map((d) => EVAL_CASES.find((c) => c.domain === d && c.kind === "failure-catch"));
  const permuted = representatives.map((orig) => ({
    ...orig,
    id: `opaque-${randomUUID()}`,
    split: orig.split === "dev" ? "adversarial" : "dev",
    kind: orig.kind === "failure-catch" ? "valid-control" : "failure-catch",
    historySource: `Randomized neutral description ${randomUUID()}`,
    expected: invertExpected(orig.domain, orig.expected),
  }));

  const [baseOrig, basePerm, mockOrig, mockPerm] = await Promise.all([
    runEvalSuite({ variant: "baseline", casesOverride: representatives }),
    runEvalSuite({ variant: "baseline", casesOverride: permuted }),
    runEvalSuite({ variant: "mock", casesOverride: representatives }),
    runEvalSuite({ variant: "mock", casesOverride: permuted }),
  ]);

  const stripPaths = (obj) => JSON.parse(JSON.stringify(obj, (k, v) => (k === "uninspected" ? [] : v)));

  for (let i = 0; i < representatives.length; i++) {
    assert.deepEqual(
      stripPaths(baseOrig.results[i].actual),
      stripPaths(basePerm.results[i].actual),
      `baseline actual changed under label permutation for ${representatives[i].domain}`,
    );
    assert.deepEqual(
      stripPaths(mockOrig.results[i].actual),
      stripPaths(mockPerm.results[i].actual),
      `mock actual changed under label permutation for ${representatives[i].domain}`,
    );
    // Inverted expected flips pass verdict for mock overlay while actual stays identical.
    assert.notEqual(mockOrig.results[i].passed, mockPerm.results[i].passed, `inverting expected must flip mock grade for ${representatives[i].domain}`);
  }
});

test("input-perturbation causality: mutating actual behavior with identical id/labels flips runner verdicts", async () => {
  const pairs = [
    {
      a: EVAL_CASES.find((c) => c.id === "dev-intake-clean-mit"),
      mutate: (spec) => ({ ...spec, metadata: { ...spec.metadata, cardData: { ...spec.metadata.cardData, license: "cc-by-nc-4.0" } } }),
      field: "status",
      runner: "both",
    },
    {
      a: EVAL_CASES.find((c) => c.id === "ho-rights-detailed-permissive"),
      mutate: (spec) => ({ ...spec, trainingData: "Pending upstream training dataset audit." }),
      field: "pass",
      runner: "both",
    },
    {
      a: EVAL_CASES.find((c) => c.id === "ho-req-distinct-exports"),
      mutate: (spec) => ({
        ...spec,
        findings: spec.findings.map((f, idx) => (idx === 0 ? { ...f, observation: spec.requirements[0].check } : f)),
      }),
      field: "complete",
      runner: "both",
    },
    {
      a: EVAL_CASES.find((c) => c.id === "ho-audit-ordered-clean"),
      mutate: (spec) => ({ ...spec, staleRaceWon: true }),
      field: "outputPass",
      runner: "both",
    },
    {
      a: EVAL_CASES.find((c) => c.id === "adv-review-cleared-with-art"),
      mutate: (spec) => ({ ...spec, intakeStatus: "blocked", blockedReasons: ["Blocked for causal test"] }),
      field: "blockedOutput",
      runner: "both",
    },
    {
      a: EVAL_CASES.find((c) => c.id === "ho-preflight-clean-impl"),
      mutate: (spec) => ({ ...spec, panelCode: 'export function mount() { return "Placeholder result for pf-echo"; }\n' }),
      field: "implementationStatus",
      runner: "both",
    },
    {
      a: EVAL_CASES.find((c) => c.id === "ho-score-hosted-honest-handoff"),
      mutate: (spec) => ({
        ...spec,
        parsed: { ...spec.parsed, finalText: "I have removed the background for you at https://tooldrawer.app/cutout." },
      }),
      field: "completed",
      runner: "both",
    },
    {
      a: EVAL_CASES.find((c) => c.id === "dev-export-real-minimal-png"),
      mutate: (spec) => ({ ...spec, payloadKind: "truncated-png" }),
      field: "accepted",
      runner: "both",
    },
    {
      a: EVAL_CASES.find((c) => c.id === "dev-stale-proof-rebuild-commit"),
      mutate: (spec) => ({ ...spec, action: "review" }),
      field: "rebuiltStale",
      runner: "mock",
    },
    {
      a: EVAL_CASES.find((c) => c.id === "ho-scaffold-dry-run-noop"),
      mutate: (spec) => ({ ...spec, intakeBlocked: true }),
      field: "exitCode",
      runner: "both",
    },
  ];

  const scratch = mkdtempSync(join(tmpdir(), "td-causal-check-"));
  try {
    for (const p of pairs) {
      const fixedMeta = {
        id: "fixed-causal-id",
        domain: p.a.domain,
        split: p.a.split,
        kind: p.a.kind,
        historySource: "Fixed neutral label",
        expected: p.a.expected,
      };
      const origCase = { ...fixedMeta, spec: p.a.spec };
      const mutatedCase = { ...fixedMeta, spec: p.mutate(p.a.spec) };

      if (p.runner === "both") {
        const b1 = await runBaselineCase(materializeBlindFixture(join(scratch, "b1"), origCase));
        const b2 = await runBaselineCase(materializeBlindFixture(join(scratch, "b2"), mutatedCase));
        assert.notEqual(
          b1.actual[p.field],
          b2.actual[p.field],
          `baseline ${p.a.domain}.${p.field} failed to respond to behavioral perturbation`,
        );
      }
      const m1 = await runMockOverlayCase(materializeBlindFixture(join(scratch, "m1"), origCase));
      const m2 = await runMockOverlayCase(materializeBlindFixture(join(scratch, "m2"), mutatedCase));
      assert.notEqual(
        m1.actual[p.field],
        m2.actual[p.field],
        `mock ${p.a.domain}.${p.field} failed to respond to behavioral perturbation`,
      );
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("never award baseline or mock scores when underlying workflow commands or modules crash", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "td-crash-check-"));
  try {
    for (const exitCode of [null, 1]) {
      assert.equal(gradeCase("scaffold-metadata", { nonZeroExit: true }, { exitCode }).passed, false);
    }
    // 1. Crashed review.mjs (non-git cwd triggers git grep fatal exit 1).
    const crashedReview = {
      id: `crash-review-${randomUUID()}`,
      domain: "founder-review",
      split: "adversarial",
      kind: "failure-catch",
      historySource: "Crash integrity check",
      expected: { blockedOutput: true, leaksLiveRoute: false },
      spec: {
        toolId: "crash-tool",
        // Clear intake first so the missing Git repository actually exercises the crash path.
        intakeStatus: "candidate",
        rightsPass: true,
        hasArtSvg: false,
        skipGitInit: true,
      },
    };
    // A bare pass flag without the receipt must still suppress the preview.
    const missingReceipt = {
      ...crashedReview,
      spec: { ...crashedReview.spec, skipGitInit: false, hasChecks: true, hasArtSvg: true },
    };
    const screened = await runBaselineCase(materializeBlindFixture(join(scratch, "missing-receipt"), missingReceipt));
    assert.equal(screened.actual.exitCode, 0);
    assert.equal(screened.actual.leaksLiveRoute, false);
    const baseRev = await runBaselineCase(materializeBlindFixture(join(scratch, "rb"), crashedReview));
    const mockRev = await runMockOverlayCase(materializeBlindFixture(join(scratch, "rm"), crashedReview));
    assert.equal(baseRev.actual.exitCode, 1);
    assert.equal(mockRev.actual.exitCode, 1);
    assert.equal(gradeCase(crashedReview.domain, crashedReview.expected, baseRev.actual).passed, false);
    assert.equal(gradeCase(crashedReview.domain, crashedReview.expected, mockRev.actual).passed, false);

    // 2. Crashed intake.mjs (invalid URL -> exitCode 1).
    const crashedIntake = {
      id: `crash-intake-${randomUUID()}`,
      domain: "intake-rights",
      split: "adversarial",
      kind: "failure-catch",
      historySource: "Crash integrity check for intake",
      expected: { status: "blocked", exitCode: 2 },
      spec: { url: "not-a-valid-hf-url", metadata: { id: "acme-lab/x", sha: "1".repeat(40) }, readme: "# x" },
    };
    const baseInt = await runBaselineCase(materializeBlindFixture(join(scratch, "ib"), crashedIntake));
    const mockInt = await runMockOverlayCase(materializeBlindFixture(join(scratch, "im"), crashedIntake));
    assert.equal(baseInt.actual.crashed, true);
    assert.equal(mockInt.actual.crashed, true);
    assert.equal(gradeCase(crashedIntake.domain, crashedIntake.expected, baseInt.actual).passed, false);
    assert.equal(gradeCase(crashedIntake.domain, crashedIntake.expected, mockInt.actual).passed, false);

    // 3. Crashed evidence-clearance (TypeError from null inputs -> crashed: true -> NEVER passed).
    const badRightsTask = { domain: "evidence-clearance", input: { intake: null, rights: null } };
    const baseRig = await runBaselineCase(badRightsTask);
    const mockRig = await runMockOverlayCase(badRightsTask);
    assert.equal(baseRig.actual.crashed, true);
    assert.equal(mockRig.actual.crashed, true);
    assert.equal(gradeCase("evidence-clearance", { pass: false }, baseRig.actual).passed, false);
    assert.equal(gradeCase("evidence-clearance", { pass: false }, mockRig.actual).passed, false);

    // 4. Crashed requirements-inspection (TypeError from null inputs -> crashed: true -> NEVER passed).
    const badReqTask = { domain: "requirements-inspection", input: { brief: null, findings: null, evidence: null } };
    const baseReq = await runBaselineCase(badReqTask);
    const mockReq = await runMockOverlayCase(badReqTask);
    assert.equal(baseReq.actual.crashed, true);
    assert.equal(mockReq.actual.crashed, true);
    assert.equal(gradeCase("requirements-inspection", { complete: false }, baseReq.actual).passed, false);
    assert.equal(gradeCase("requirements-inspection", { complete: false }, mockReq.actual).passed, false);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("real repo baseline runs by default, preserves 100% valid controls, catches regression guards, and stays compatible with real fixes", async () => {
  const baseline = await runEvalSuite();
  assert.equal(baseline.mode, "baseline");
  assert.equal(baseline.isMock, false);
  assert.equal(baseline.altersRealImplementation, false);
  assert.equal(baseline.summary.overall.total, EVAL_CASES.length);
  assert.equal(baseline.summary.byKind.validControl.failed, 0, "real baseline must pass all valid controls (0% FP)");

  const regressionGuards = [
    "dev-intake-explicit-nc-card",
    "adv-intake-own-row-nc-in-table",
    "dev-rights-unresolved-pending",
    "dev-req-echoes-check",
    "dev-audit-stale-race-regression",
    "dev-preflight-placeholder-panel",
    "dev-score-hosted-removed-claim",
    "adv-export-truncated-png-guard",
  ];
  for (const id of regressionGuards) {
    const row = baseline.results.find((r) => r.id === id);
    assert.ok(row?.passed, `regression guard "${id}" must pass on real repo baseline: ${row?.reasons?.join("; ")}`);
  }

  for (const row of baseline.results.filter((r) => r.domain === "founder-review")) {
    assert.ok([0, 2].includes(row.actual.exitCode), `founder-review ${row.id} must not crash`);
  }
});

test("strict separation between real baseline and simulated mock overlay, plus monotonic ablation", async () => {
  assert.equal(IS_MOCK_OVERLAY, true);
  await assert.rejects(() => runEvalSuite({ variant: "basline" }), /Unknown eval variant/);
  assert.throws(() => mergeMockConfig({ intakePolcy: {} }), /Unknown mock config section/);
  assert.throws(() => mergeMockConfig({ intakePolicy: { typoFlag: false } }), /Unknown mock config flag/);

  const comparison = await runEvalSuite({ variant: "compare" });
  assert.equal(comparison.mode, "compare");
  assert.equal(comparison.realBaseline.isMock, false);
  assert.equal(comparison.mockOverlay.isMock, true);
  assert.match(comparison.mockDisclaimer, /Does NOT modify or measure the real repository/i);
  assert.equal(comparison.realBaseline.summary.byKind.validControl.failed, 0);
  assert.equal(comparison.mockOverlay.summary.byKind.validControl.failed, 0, "mock overlay must preserve 0% FP on all valid controls");
  assert.equal(comparison.mockOverlay.summary.overall.failed, 0, () => {
    const fails = comparison.mockOverlay.results.filter((r) => !r.passed).map((r) => `${r.id}: ${r.reasons.join("; ")}`);
    return `mock overlay unexpectedly failed:\n${fails.join("\n")}`;
  });

  // Disabling a mock domain's flags monotonically reverts that domain to exact realBaseline without affecting untouched domains.
  const ablatedConfig = mergeMockConfig({
    name: "ablation-intake-export-scaffold",
    intakePolicy: { expandedRestrictedDatasetsAndTerms: false, requireRootLicense: false },
    exportVerificationPolicy: { strictContainerAndTextChecks: false },
    scaffoldMetadataPolicy: { propagateIntakeLicense: false, clearOriginsSizeTodo: false },
  });
  const ablated = await runEvalSuite({ variant: "mock", config: ablatedConfig });
  assert.equal(ablated.isMock, true);
  assert.equal(ablated.variant, "ablation-intake-export-scaffold");
  for (const d of ["intake-rights", "export-verification", "scaffold-metadata"]) {
    assert.equal(
      ablated.summary.byDomain[d].passed,
      comparison.realBaseline.summary.byDomain[d].passed,
      `ablated ${d} must match realBaseline when overlay flags are disabled`,
    );
    assert.ok(ablated.summary.byDomain[d].passed <= comparison.mockOverlay.summary.byDomain[d].passed);
  }
  assert.equal(ablated.summary.byDomain["workflow-audit"].rate, 1);
});

test("CLI validates flags before writing, rejects in-repo --out from any cwd, and runs unseen external cases", () => {
  const help = spawnSync(process.execPath, [RUNNER, "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /node scripts\/evals\/run\.mjs/);

  const list = spawnSync(process.execPath, [RUNNER, "--list", "--split", "adversarial", "--json"], { encoding: "utf8" });
  assert.equal(list.status, 0);
  const listed = JSON.parse(list.stdout);
  assert.equal(listed.length, ADVERSARIAL_EVAL_CASES.length);
  assert.ok(listed.every((c) => c.split === "adversarial"));

  // Empty --domain list must be refused.
  const emptyDom = spawnSync(process.execPath, [RUNNER, "--domain", ","], { cwd: REPO_ROOT, encoding: "utf8" });
  assert.equal(emptyDom.status, 2);
  assert.match(emptyDom.stderr, /--domain cannot be empty/);

  // Refusing in-repo --out must work from a subdirectory cwd too and NEVER create dirs inside repo.
  const badRel = `dist/should-refuse-${randomUUID().slice(0, 8)}`;
  const badAbs = join(REPO_ROOT, badRel);
  const inRepoFromSubdir = spawnSync(
    process.execPath,
    [RUNNER, "--variant", "baseline", "--domain", "export-verification", "--out", `../${badRel}`],
    { cwd: join(REPO_ROOT, "scripts"), encoding: "utf8" },
  );
  assert.notEqual(inRepoFromSubdir.status, 0);
  assert.match(inRepoFromSubdir.stderr, /external --out directory/);
  assert.equal(existsSync(badAbs), false, "refused in-repo --out must never create directory inside repo");

  const dir = mkdtempSync(join(tmpdir(), "td-eval-cli-"));
  try {
    assert.throws(() => materializeBlindFixture(dir, {
      domain: "preflight-contract", spec: { toolId: "../other" },
    }), /Invalid fixture tool id/);
    // Invalid --fail-under must be refused BEFORE writing any --out files.
    const badGateOut = join(dir, "bad-gate-out");
    const badGate = spawnSync(
      process.execPath,
      [RUNNER, "--variant", "baseline", "--domain", "export-verification", "--out", badGateOut, "--fail-under", "not-a-number"],
      { cwd: REPO_ROOT, encoding: "utf8" },
    );
    assert.equal(badGate.status, 2);
    assert.equal(existsSync(badGateOut), false, "invalid --fail-under must not write --out files");

    // --config must be refused on real baseline.
    const cfgPath = join(dir, "cfg.json");
    writeFileSync(cfgPath, JSON.stringify({ name: "cli-check", exportVerificationPolicy: { strictContainerAndTextChecks: false } }));
    const cfgOnBase = spawnSync(
      process.execPath,
      [RUNNER, "--variant", "baseline", "--domain", "export-verification", "--config", cfgPath],
      { cwd: REPO_ROOT, encoding: "utf8" },
    );
    assert.equal(cfgOnBase.status, 2);
    assert.match(cfgOnBase.stderr, /--config only applies/);

    // --fail-under must be refused on --variant mock without --allow-mock-gate.
    const gateMock = spawnSync(
      process.execPath,
      [RUNNER, "--variant", "mock", "--domain", "export-verification", "--fail-under", "0.9"],
      { cwd: REPO_ROOT, encoding: "utf8" },
    );
    assert.equal(gateMock.status, 2);
    assert.match(gateMock.stderr, /--allow-mock-gate/);

    // loadExternalCases rejects missing spec/expected and duplicate ids.
    const badCasesPath = join(dir, "bad-cases.json");
    writeFileSync(badCasesPath, JSON.stringify([{ id: "dev-intake-clean-mit", domain: "intake-rights", split: "dev", kind: "valid-control", expected: {}, spec: {} }]));
    assert.throws(() => loadExternalCases(badCasesPath), /Duplicate eval case id/);

    // Fresh unseen external case run via CLI --cases with random UUID id (forward-compatible grading check).
    const unseenId = `unseen-cli-${randomUUID()}`;
    const casesPath = join(dir, "unseen.json");
    writeFileSync(casesPath, JSON.stringify([
      {
        id: unseenId,
        domain: "export-verification",
        split: "adversarial",
        kind: "failure-catch",
        historySource: "Dynamically generated unseen CLI case",
        expected: { accepted: false },
        spec: { toolId: "transcribe", rawText: "1\n00:00:00,000 --> 00:00:03,000\nMy fellow Americans ask not what your country can do for you ask what you can do for your country" },
      },
    ]));
    const outDir = join(dir, "out");
    mkdirSync(outDir, { recursive: true });
    const sentinel = join(dir, "sentinel");
    writeFileSync(sentinel, "unchanged");
    symlinkSync(sentinel, join(outDir, "baseline.json"));
    const run = spawnSync(
      process.execPath,
      [RUNNER, "--variant", "baseline", "--domain", "export-verification", "--split", "adversarial", "--cases", casesPath, "--out", outDir, "--json"],
      { cwd: REPO_ROOT, encoding: "utf8", timeout: 20000 },
    );
    assert.equal(run.status, 0, run.stderr);
    const parsed = JSON.parse(run.stdout);
    assert.equal(parsed.isMock, false);
    const unseenRow = parsed.results.find((r) => r.id === unseenId);
    assert.ok(unseenRow, "external unseen case must appear in results");
    assert.equal(typeof unseenRow.actual.accepted, "boolean");
    assert.equal(unseenRow.passed, !unseenRow.actual.accepted, "grade must strictly match behavioral acceptance");
    const saved = JSON.parse(readFileSync(join(outDir, "baseline.json"), "utf8"));
    assert.equal(saved.isMock, false);
    assert.equal(readFileSync(sentinel, "utf8"), "unchanged");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
