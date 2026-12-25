// Run reproducible offline ToolDrawer workflow evals against the real repository baseline (with optional strictly separated mock-overlay comparison).
// Usage: node scripts/evals/run.mjs [--variant baseline|mock|compare] [--split all|dev|heldout|adversarial] [--domain list] [--config file.json] [--cases file.json] [--out external-dir] [--fail-under 0.9] [--allow-mock-gate] [--list] [--json]
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain, readArgs, refuse } from "../args.mjs";
import {
  assertAnonymized,
  assertBlindInput,
  DOMAINS,
  EVAL_CASES,
  EVAL_SUITE_VERSION,
  loadExternalCases,
  materializeBlindFixture,
} from "./fixtures.mjs";
import { gradeCase, runBaselineCase } from "./baseline.mjs";
import {
  DEFAULT_MOCK_CONFIG,
  IS_MOCK_OVERLAY,
  mergeMockConfig,
  MOCK_DISCLAIMER,
  runMockOverlayCase,
} from "./mock-overlay.mjs";

const REPO_ROOT_PATH = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const VALID_VARIANTS = new Set(["baseline", "mock", "compare"]);
const VALID_SPLITS = new Set(["all", "dev", "heldout", "adversarial"]);
const rate = (n, d) => (d ? Number((n / d).toFixed(4)) : null);

function summarizeResults(results) {
  const bucket = (items) => {
    const passed = items.filter((r) => r.passed).length;
    return { total: items.length, passed, failed: items.length - passed, rate: rate(passed, items.length) };
  };
  const bySplit = {
    dev: bucket(results.filter((r) => r.split === "dev")),
    heldout: bucket(results.filter((r) => r.split === "heldout")),
    adversarial: bucket(results.filter((r) => r.split === "adversarial")),
  };
  const byKind = {
    failureCatch: bucket(results.filter((r) => r.kind === "failure-catch")),
    validControl: bucket(results.filter((r) => r.kind === "valid-control")),
  };
  const byDomain = Object.fromEntries(
    DOMAINS
      .map((d) => [d, results.filter((r) => r.domain === d)])
      .filter(([, items]) => items.length > 0)
      .map(([d, items]) => [d, bucket(items)]),
  );
  return { overall: bucket(results), bySplit, byKind, byDomain };
}

export async function runEvalSuite({
  variant = "baseline",
  split = "all",
  domains = null,
  config = DEFAULT_MOCK_CONFIG,
  extraCases = [],
  casesOverride = null,
} = {}) {
  if (!VALID_VARIANTS.has(variant)) {
    throw new Error(`Unknown eval variant "${variant}". Use baseline, mock, or compare.`);
  }
  if (!VALID_SPLITS.has(split)) {
    throw new Error(`Unknown eval split "${split}". Use all, dev, heldout, or adversarial.`);
  }
  const allCases = casesOverride ? [...casesOverride] : [...EVAL_CASES, ...extraCases];
  for (const item of allCases) assertAnonymized(item);

  const selected = allCases.filter((item) => {
    if (split !== "all" && item.split !== split) return false;
    if (domains && !domains.includes(item.domain)) return false;
    return true;
  });

  const workRoot = mkdtempSync(join(tmpdir(), "td-workflow-eval-"));
  try {
    const runMode = async (mode) => {
      const results = [];
      for (const evalCase of selected) {
        const blindTask = materializeBlindFixture(join(workRoot, mode), evalCase);
        assertBlindInput(blindTask, evalCase);
        const out = mode === "baseline"
          ? await runBaselineCase(blindTask)
          : await runMockOverlayCase(blindTask, config);
        const verdict = gradeCase(evalCase.domain, evalCase.expected, out.actual);
        results.push({
          id: evalCase.id,
          domain: evalCase.domain,
          split: evalCase.split,
          kind: evalCase.kind,
          historySource: evalCase.historySource,
          passed: verdict.passed,
          reasons: verdict.reasons,
          expected: evalCase.expected,
          actual: out.actual,
          executionKind: mode === "baseline" ? "real-repo-code" : (out.executionKind ?? "mock-overlay"),
        });
      }
      return {
        suiteVersion: EVAL_SUITE_VERSION,
        isMock: mode !== "baseline",
        altersRealImplementation: false,
        ...(mode !== "baseline" ? { disclaimer: MOCK_DISCLAIMER, config } : {}),
        variant: mode === "baseline" ? "real-repo-baseline" : config.name,
        mode,
        summary: summarizeResults(results),
        results,
      };
    };

    if (variant === "baseline") return await runMode("baseline");
    if (variant === "mock") return await runMode("mock");

    const realBaseline = await runMode("baseline");
    const mockOverlay = await runMode("mock");
    const bucketDelta = (a, b) => (a?.total && b?.total ? Number(((b.rate ?? 0) - (a.rate ?? 0)).toFixed(4)) : null);
    const delta = {
      overall: bucketDelta(realBaseline.summary.overall, mockOverlay.summary.overall),
      dev: bucketDelta(realBaseline.summary.bySplit.dev, mockOverlay.summary.bySplit.dev),
      heldout: bucketDelta(realBaseline.summary.bySplit.heldout, mockOverlay.summary.bySplit.heldout),
      adversarial: bucketDelta(realBaseline.summary.bySplit.adversarial, mockOverlay.summary.bySplit.adversarial),
      failureCatch: bucketDelta(realBaseline.summary.byKind.failureCatch, mockOverlay.summary.byKind.failureCatch),
      validControl: bucketDelta(realBaseline.summary.byKind.validControl, mockOverlay.summary.byKind.validControl),
    };
    const simulatedFlips = mockOverlay.results
      .map((sim, idx) => ({
        id: sim.id,
        domain: sim.domain,
        split: sim.split,
        realBaselinePassed: realBaseline.results[idx].passed,
        mockOverlayPassed: sim.passed,
      }))
      .filter((row) => row.realBaselinePassed !== row.mockOverlayPassed);

    return {
      suiteVersion: EVAL_SUITE_VERSION,
      mode: "compare",
      mockDisclaimer: MOCK_DISCLAIMER,
      isMockOverlayIncluded: IS_MOCK_OVERLAY,
      realBaseline,
      mockOverlay,
      simulatedDelta: delta,
      simulatedFlips,
    };
  } finally {
    rmSync(workRoot, { recursive: true, force: true });
  }
}

function pct(bucket) {
  if (!bucket || !bucket.total) return "n/a";
  return `${bucket.passed}/${bucket.total} (${(bucket.rate * 100).toFixed(1)}%)`;
}

function formatSingleReport(output) {
  const s = output.summary;
  const header = output.isMock
    ? `ToolDrawer Workflow Evals v${output.suiteVersion} — SIMULATED MOCK OVERLAY (${output.variant})`
    : `ToolDrawer Workflow Evals v${output.suiteVersion} — REAL REPO BASELINE`;
  const lines = [header];
  if (output.isMock) lines.push(`  WARNING: ${output.disclaimer}`);
  lines.push(
    `  Overall:           ${pct(s.overall)}`,
    `  Dev split:         ${pct(s.bySplit.dev)}`,
    `  Held-out split:    ${pct(s.bySplit.heldout)}`,
    `  Adversarial split: ${pct(s.bySplit.adversarial)}`,
    `  Failure catch:     ${pct(s.byKind.failureCatch)}`,
    `  Valid controls:    ${pct(s.byKind.validControl)}`,
    "",
    "By domain:",
    ...Object.entries(s.byDomain).map(([d, b]) => `  - ${d.padEnd(25)} ${pct(b)}`),
  );
  const failures = output.results.filter((r) => !r.passed);
  if (failures.length) {
    lines.push("", `Failures (${failures.length}):`);
    for (const f of failures) {
      lines.push(`  [FAIL] ${f.id} (${f.split}/${f.domain}): ${f.reasons.join("; ")}`);
    }
  }
  return lines.join("\n");
}

export function formatReport(output) {
  if (output.mode !== "compare") return formatSingleReport(output);

  const b = output.realBaseline.summary;
  const m = output.mockOverlay.summary;
  const pp = (v) => (v == null ? "n/a" : `${v >= 0 ? "+" : ""}${(v * 100).toFixed(1)} pp`);
  const lines = [
    `ToolDrawer Workflow Evals v${output.suiteVersion} — Real Repo Baseline (separate from Simulated Mock Overlay)`,
    "",
    `NOTE: ${output.mockDisclaimer}`,
    "",
    "### Real Repo Baseline (Actual Unmodified Checkout Code)",
    formatSingleReport(output.realBaseline),
    "",
    `### Separate Simulated Mock Overlay (${output.mockOverlay.variant} — NOT Real Repo Score)`,
    "| Slice | Real Repo Baseline | Simulated Mock Overlay | Simulated Delta |",
    "| --- | --- | --- | --- |",
    `| Overall | ${pct(b.overall)} | ${pct(m.overall)} | ${pp(output.simulatedDelta.overall)} |`,
    `| Dev split | ${pct(b.bySplit.dev)} | ${pct(m.bySplit.dev)} | ${pp(output.simulatedDelta.dev)} |`,
    `| Held-out split | ${pct(b.bySplit.heldout)} | ${pct(m.bySplit.heldout)} | ${pp(output.simulatedDelta.heldout)} |`,
    `| Adversarial split | ${pct(b.bySplit.adversarial)} | ${pct(m.bySplit.adversarial)} | ${pp(output.simulatedDelta.adversarial)} |`,
    `| Failure-catch cases | ${pct(b.byKind.failureCatch)} | ${pct(m.byKind.failureCatch)} | ${pp(output.simulatedDelta.failureCatch)} |`,
    `| Valid controls (0% FP target) | ${pct(b.byKind.validControl)} | ${pct(m.byKind.validControl)} | ${pp(output.simulatedDelta.validControl)} |`,
    "",
    "| Domain | Real Repo Baseline | Simulated Mock Overlay |",
    "| --- | --- | --- |",
    ...Object.keys(b.byDomain).map((d) => `| ${d} | ${pct(b.byDomain[d])} | ${pct(m.byDomain[d])} |`),
  ];
  return lines.join("\n");
}

function nearestExistingRealpath(targetPath) {
  let cursor = resolve(targetPath);
  const tail = [];
  while (!existsSync(cursor)) {
    const parent = dirname(cursor);
    if (parent === cursor) break;
    tail.unshift(cursor.slice(parent.length).replace(/^[/\\]+/, ""));
    cursor = parent;
  }
  return join(realpathSync(cursor), ...tail);
}

function validateExternalOutPath(outDir) {
  const resolvedOut = nearestExistingRealpath(outDir);
  const realRepo = realpathSync(REPO_ROOT_PATH);
  if (resolvedOut === realRepo || resolvedOut.startsWith(realRepo + sep)) {
    throw new Error("Refusing to write private eval output inside the repository checkout; choose an external --out directory.");
  }
  return resolvedOut;
}

export function assertExternalOut(outDir) {
  const resolvedOut = validateExternalOutPath(outDir);
  mkdirSync(resolvedOut, { recursive: true });
  return realpathSync(resolvedOut);
}

async function main() {
  const values = readArgs(null, import.meta, {
    variant: { type: "string", default: "baseline" },
    split: { type: "string", default: "all" },
    domain: { type: "string" },
    config: { type: "string" },
    cases: { type: "string" },
    out: { type: "string" },
    "fail-under": { type: "string" },
    "allow-mock-gate": { type: "boolean", default: false },
    list: { type: "boolean", default: false },
    json: { type: "boolean", default: false },
  });

  if (!VALID_VARIANTS.has(values.variant)) {
    refuse(`Unknown --variant '${values.variant}'. Use baseline, mock or compare.`, import.meta);
  }
  if (!VALID_SPLITS.has(values.split)) {
    refuse(`Unknown --split '${values.split}'. Use all, dev, heldout or adversarial.`, import.meta);
  }
  if (values.config && values.variant === "baseline") {
    refuse("--config only applies to --variant mock or compare; real baseline cannot be altered by mock config.", import.meta);
  }
  if (values["fail-under"] !== undefined && values.variant === "mock" && !values["allow-mock-gate"]) {
    refuse("Refusing --fail-under on --variant mock without --allow-mock-gate; gate on real --variant baseline instead.", import.meta);
  }
  let threshold = null;
  if (values["fail-under"] !== undefined) {
    threshold = Number(values["fail-under"]);
    if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
      refuse("--fail-under must be a number between 0 and 1.", import.meta);
    }
  }

  let domains = null;
  if (values.domain !== undefined) {
    domains = values.domain.split(",").map((s) => s.trim()).filter(Boolean);
    if (!domains.length) {
      refuse(`--domain cannot be empty. Valid: ${DOMAINS.join(", ")}`, import.meta);
    }
    if (domains.some((d) => !DOMAINS.includes(d))) {
      refuse(`Unknown domain in --domain. Valid: ${DOMAINS.join(", ")}`, import.meta);
    }
  }

  // Validate --out path before running any work or writing any files.
  if (values.out) validateExternalOutPath(values.out);

  const extraCases = values.cases ? loadExternalCases(values.cases) : [];
  if (values.list) {
    const listed = [...EVAL_CASES, ...extraCases]
      .filter((c) => (values.split === "all" || c.split === values.split) && (!domains || domains.includes(c.domain)))
      .map(({ id, domain, split, kind, historySource }) => ({ id, domain, split, kind, historySource }));
    if (values.json) console.log(JSON.stringify(listed, null, 2));
    else for (const c of listed) console.log(`${c.split.padEnd(12)} ${c.domain.padEnd(24)} ${c.kind.padEnd(14)} ${c.id}`);
    return;
  }

  const config = values.config
    ? mergeMockConfig(JSON.parse(readFileSync(resolve(values.config), "utf8")))
    : DEFAULT_MOCK_CONFIG;

  const output = await runEvalSuite({
    variant: values.variant,
    split: values.split,
    domains,
    config,
    extraCases,
  });

  if (values.out) {
    const outDir = assertExternalOut(values.out);
    // Replace each report atomically without following an existing file link.
    const staging = mkdtempSync(join(outDir, ".eval-"));
    try {
      const stem = values.variant;
      writeFileSync(join(staging, stem + ".json"), JSON.stringify(output, null, 2) + "\n");
      writeFileSync(join(staging, stem + ".md"), formatReport(output) + "\n");
      for (const file of [stem + ".json", stem + ".md"]) {
        renameSync(join(staging, file), join(outDir, file));
      }
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  }

  if (values.json) console.log(JSON.stringify(output, null, 2));
  else console.log(formatReport(output));

  if (threshold !== null) {
    // Always gate on REAL repo baseline in compare mode; never silently pass on mock overlay scores.
    const measured = output.mode === "compare"
      ? output.realBaseline.summary.overall.rate
      : output.summary.overall.rate;
    if ((measured ?? 0) < threshold) process.exitCode = 1;
  }
}

if (isMain(import.meta)) await main();
