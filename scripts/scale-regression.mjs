#!/usr/bin/env node
// Permanent offline scaling regression runner for ToolDrawer across current, 25, 50, and 100 tools.
// Runs in isolated temporary clones with deterministic cleanup; never mutates the user checkout and
// never adds fake tools to product code. Exits 1 on any strict threshold failure unless --report-only
// is explicitly passed.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { guardArgs, isMain, refuse } from "./args.mjs";
import { DEFAULT_SCALES } from "../tests/fixtures/scale-catalog.mjs";
import { DOMAINS, evaluateGeneratorProbe, evaluateScaleMetrics } from "./scale-regression/contracts.mjs";
import { materializeScale, readLiveCatalogIds } from "./scale-regression/materialize.mjs";
import { measureScaleSubprocess, runGeneratorSweep } from "./scale-regression/measure.mjs";
import { checkoutStatus, createIsolatedRoot, removeIsolatedRoot, REPO_ROOT } from "./scale-regression/workspace.mjs";

const USAGE = `Usage: npm run test:scale [-- options]
       node scripts/scale-regression.mjs [options]

Options:
  --scales <list>    Comma-separated scales: current,25,50,100 (default: current,25,50,100)
  --mode <name>      fast (no Chrome, default) or full (headless Chrome with ?td_probe=audit)
  --only <list>      Comma-separated domains: navigation,generator,search,mcp,bundles
  --qa-port <port>   Local port for --mode full browser checks (default: QA_PORT or 9135)
  --out <path>       Write full JSON report to this file
  --json             Print full JSON report to stdout
  --report-only      Report all strict PASS/FAIL checks and exit 0 (never relaxes thresholds)
  --help             Print this help and exit`;

export function parseScaleArgs(argv) {
  const opts = {
    scales: [...DEFAULT_SCALES],
    mode: "fast",
    domains: [...DOMAINS],
    qaPort: Number(process.env.QA_PORT || 9135),
    out: null,
    json: false,
    reportOnly: false,
  };
  const take = (flag, val) => {
    if (!val || val.startsWith("--")) refuse(`${flag} needs a value.`, USAGE);
    return val;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") opts.json = true;
    else if (a === "--report-only") opts.reportOnly = true;
    else if (a === "--scales" || a.startsWith("--scales=")) {
      const raw = a.includes("=") ? a.slice(9) : take("--scales", argv[++i]);
      opts.scales = raw.split(",").map((s) => s.trim()).filter(Boolean).map((s) => {
        if (s === "current") return "current";
        const n = Number(s);
        if (!Number.isInteger(n) || n < 1 || n > 100) refuse(`Invalid scale '${s}'. Use current or an integer 1..100.`, USAGE);
        return n;
      });
      if (!opts.scales.length) refuse("--scales needs at least one scale.", USAGE);
    } else if (a === "--mode" || a.startsWith("--mode=")) {
      const val = a.includes("=") ? a.slice(7) : take("--mode", argv[++i]);
      if (val !== "fast" && val !== "full") refuse(`Unknown --mode '${val}'. Use fast or full.`, USAGE);
      opts.mode = val;
    } else if (a === "--only" || a.startsWith("--only=")) {
      const raw = a.includes("=") ? a.slice(7) : take("--only", argv[++i]);
      const list = raw.split(",").map((s) => s.trim()).filter(Boolean);
      const bad = list.filter((d) => !DOMAINS.includes(d));
      if (bad.length) refuse(`Unknown domain(s) in --only: ${bad.join(", ")}. Valid: ${DOMAINS.join(", ")}.`, USAGE);
      if (!list.length) refuse("--only needs at least one domain.", USAGE);
      opts.domains = list;
    } else if (a === "--qa-port" || a.startsWith("--qa-port=")) {
      const raw = a.includes("=") ? a.slice(10) : take("--qa-port", argv[++i]);
      const port = Number(raw);
      if (!Number.isInteger(port) || port < 0 || port > 65535) refuse(`Invalid --qa-port '${raw}'.`, USAGE);
      opts.qaPort = port;
    } else if (a === "--out" || a.startsWith("--out=")) {
      opts.out = a.includes("=") ? a.slice(6) : take("--out", argv[++i]);
    } else {
      refuse(`Unknown option '${a}'.`, USAGE);
    }
  }
  return opts;
}

function readGitCommit(repoRoot) {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "unknown";
  }
}

export async function runScaleRegression(opts = {}, { repoRoot = REPO_ROOT, log = console.log } = {}) {
  const started = performance.now();
  const scales = opts.scales ?? [...DEFAULT_SCALES];
  const mode = opts.mode ?? "fast";
  const domains = opts.domains ?? [...DOMAINS];
  const qaPort = opts.qaPort ?? Number(process.env.QA_PORT || 9135);
  const runBrowser = mode === "full";
  const wantGenerator = domains.includes("generator");
  const scaleDomains = domains.filter((d) => d !== "generator");
  const baseIds = readLiveCatalogIds(repoRoot);
  const statusBefore = checkoutStatus(repoRoot);

  const scaleResults = [];
  if (scaleDomains.length > 0) {
    // Fast read-only path when measuring only `current` and the UI build already exists.
    const onlyCurrentBuilt = scales.length === 1 && scales[0] === "current"
      && existsSync(join(repoRoot, "src/worker/html.generated.js"));

    if (onlyCurrentBuilt) {
      const measured = measureScaleSubprocess(repoRoot, { scale: "current", baseIds, runBrowser, qaPort });
      const evaluation = evaluateScaleMetrics(measured, { domains: scaleDomains });
      scaleResults.push({ scale: "current", catalogTotal: measured.catalogTotal, measured, evaluation });
    } else {
      const tempRoot = createIsolatedRoot("td-scale-run-");
      const workDir = join(tempRoot, "checkout");
      try {
        for (const scale of scales) {
          if (!opts.json) log(`[scale:${scale}] materializing isolated workspace...`);
          const mat = materializeScale(workDir, scale, { repoRoot, buildSearchModel: true, buildUi: true });
          const measured = measureScaleSubprocess(workDir, {
            scale,
            baseIds: mat.liveIds,
            timings: mat.timings,
            runBrowser,
            qaPort,
          });
          const evaluation = evaluateScaleMetrics(measured, { domains: scaleDomains });
          scaleResults.push({ scale, catalogTotal: measured.catalogTotal, measured, evaluation });
        }
      } finally {
        removeIsolatedRoot(tempRoot);
      }
    }
  }

  let generator = null;
  if (wantGenerator) {
    if (!opts.json) log("[generator] running unmodified scripts/new-tool.mjs probes in isolated clone...");
    const probe = await runGeneratorSweep({ repoRoot });
    const evaluation = evaluateGeneratorProbe(probe);
    generator = { probe, evaluation };
  }

  const statusAfter = checkoutStatus(repoRoot);
  const checkoutUnchanged = statusBefore === statusAfter;
  if (!checkoutUnchanged) {
    throw new Error("Source checkout changed during isolated scaling regression run.");
  }

  const allChecks = [
    ...scaleResults.flatMap((s) => s.evaluation.checks.map((c) => ({ scale: s.scale, ...c }))),
    ...(generator ? generator.evaluation.checks.map((c) => ({ scale: "generator", ...c })) : []),
  ];
  const failed = allChecks.filter((c) => !c.pass);
  const knownFailures = failed.filter((c) => c.knownGap);
  const unexpectedFailures = failed.filter((c) => !c.knownGap);

  return {
    commit: readGitCommit(repoRoot),
    measuredAt: new Date().toISOString(),
    durationMs: Math.round(performance.now() - started),
    mode,
    qaPort: runBrowser ? qaPort : null,
    domains,
    scales,
    checkoutUnchanged,
    summary: {
      ok: failed.length === 0,
      totalChecks: allChecks.length,
      passedChecks: allChecks.length - failed.length,
      failedChecks: failed.length,
      knownFailures: knownFailures.length,
      unexpectedFailures: unexpectedFailures.length,
    },
    scaleResults,
    generator,
  };
}

function formatSummary(report) {
  const lines = [];
  lines.push(`ToolDrawer scaling regression (${report.commit}, mode=${report.mode}, ${report.durationMs} ms)`);
  for (const s of report.scaleResults) {
    const e = s.evaluation;
    const tag = e.ok ? "PASS" : "FAIL";
    lines.push(`  [${tag}] scale=${s.scale} (N=${s.catalogTotal}): ${e.passed}/${e.total} passed`
      + (e.failed ? `, ${e.failed} failed (${e.knownFailures} known, ${e.unexpectedFailures} unexpected)` : ""));
    for (const c of e.checks.filter((x) => !x.pass)) {
      const kind = c.knownGap ? "KNOWN" : "NEW  ";
      lines.push(`    - [${kind}] ${c.domain}.${c.id}: actual=${JSON.stringify(c.actual)} expected=${JSON.stringify(c.expected)}`
        + (c.detail ? ` (${c.detail})` : ""));
    }
  }
  if (report.generator) {
    const e = report.generator.evaluation;
    const tag = e.ok ? "PASS" : "FAIL";
    lines.push(`  [${tag}] generator: ${e.passed}/${e.total} passed`
      + (e.failed ? `, ${e.failed} failed (${e.knownFailures} known, ${e.unexpectedFailures} unexpected)` : ""));
    for (const c of e.checks.filter((x) => !x.pass)) {
      const kind = c.knownGap ? "KNOWN" : "NEW  ";
      lines.push(`    - [${kind}] generator.${c.id}: actual=${JSON.stringify(c.actual)} expected=${JSON.stringify(c.expected)}`
        + (c.detail ? ` (${c.detail})` : ""));
    }
  }
  const s = report.summary;
  lines.push(`Summary: ${s.passedChecks}/${s.totalChecks} passed, ${s.failedChecks} failed `
    + `(${s.knownFailures} known baseline gaps, ${s.unexpectedFailures} unexpected regressions). Checkout unchanged: ${report.checkoutUnchanged}.`);
  return lines.join("\n");
}

if (isMain(import.meta)) {
  guardArgs(["test:scale", "test:scale:full"], USAGE);
  const opts = parseScaleArgs(process.argv.slice(2));
  try {
    const report = await runScaleRegression(opts, { log: opts.json ? console.error : console.log });
    if (opts.out) {
      mkdirSync(dirname(opts.out), { recursive: true });
      writeFileSync(opts.out, JSON.stringify(report, null, 2) + "\n");
    }
    if (opts.json) console.log(JSON.stringify(report, null, 2));
    else console.log(formatSummary(report));
    if (!report.summary.ok && !opts.reportOnly) process.exitCode = 1;
  } catch (error) {
    console.error(error?.stack || String(error));
    process.exitCode = 2;
  }
}
