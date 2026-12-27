#!/usr/bin/env node
// On-demand multi-source discovery CLI for Hugging Face, GitHub and papers.
// Writes all artifacts strictly outside the Git checkout. Never downloads weights or schedules jobs.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { isMain } from "../../../../scripts/args.mjs";
import { loadRepoInventory } from "./inventory.mjs";
import { harvestSources, QUERY_PACKS } from "./sources.mjs";
import { evaluateSample } from "./evaluate.mjs";
import { renderDiscoveryReport, renderNewToolBrief, slugForCandidate } from "./brief.mjs";

const REPO_ROOT = resolve(fileURLToPath(new URL("../../../..", import.meta.url)));

const USAGE = `Usage: node .agents/skills/discover-models/scripts/discover.mjs --out <external-dir> [options]

On-demand discovery across Hugging Face, GitHub and papers (HF Daily Papers + arXiv).
Metadata only: never downloads model weights, runs remote code or schedules jobs.

Options:
  --out <dir>          External output directory outside the Git repo (required unless --stdout)
  --focus <pack>       Query pack: ${Object.keys(QUERY_PACKS).join(", ")} (default: all)
  --query <text>       Custom search phrase across HF, GitHub and arXiv
  --fixture <file>     Replay a saved raw-sample.json offline with zero network requests
  --top <n>            Number of top candidates to surface with full new-tool briefs (default: 3)
  --hf-limit <n>       Max HF models to inspect with ?blobs=true (default: 18)
  --gh-limit <n>       Max GitHub repos to inspect for release assets (default: 10)
  --paper-limit <n>    Target paper count across HF Daily Papers + arXiv (default: 16)
  --stdout             Print Markdown report to stdout without writing files
  --json               Print evaluated JSON summary to stdout
  --help               Show this help text`;

function assertExternalDir(outDir) {
  mkdirSync(outDir, { recursive: true });
  const realOut = realpathSync(outDir);
  const realRepo = realpathSync(REPO_ROOT);
  if (realOut === realRepo || realOut.startsWith(realRepo + sep)) {
    throw new Error(`Output directory must stay outside the Git checkout: ${realOut}`);
  }
  return realOut;
}

export async function runDiscovery(opts = {}) {
  const inventory = await loadRepoInventory(opts.repoRoot ?? REPO_ROOT);
  const rawSample = opts.fixture
    ? JSON.parse(readFileSync(opts.fixture, "utf8"))
    : await harvestSources({
        focus: opts.focus ?? "all",
        customQuery: opts.query ?? null,
        hfDetailLimit: opts.hfLimit ?? 18,
        ghDetailLimit: opts.ghLimit ?? 10,
        paperLimit: opts.paperLimit ?? 16,
        fetchImpl: opts.fetchImpl ?? fetch,
      });

  const evaluated = evaluateSample(rawSample, inventory, { topN: opts.top ?? 3 });

  let outDir = null;
  const briefFiles = [];
  if (opts.out) {
    outDir = assertExternalDir(opts.out);
    const briefsDir = join(outDir, "briefs");
    mkdirSync(briefsDir, { recursive: true });
    writeFileSync(join(outDir, "raw-sample.json"), JSON.stringify(rawSample, null, 2) + "\n");
    writeFileSync(join(outDir, "candidates.json"), JSON.stringify(evaluated, null, 2) + "\n");
    evaluated.top.forEach((cand, idx) => {
      const file = join(briefsDir, `${idx + 1}-${slugForCandidate(cand)}.md`);
      writeFileSync(file, renderNewToolBrief(cand, { rank: idx + 1 }));
      briefFiles.push(file);
    });
    const report = renderDiscoveryReport(evaluated, { briefFiles });
    writeFileSync(join(outDir, "report.md"), report);
    return { outDir, briefFiles, report, evaluated, rawSample };
  }

  const report = renderDiscoveryReport(evaluated, { briefFiles });
  return { outDir: null, briefFiles, report, evaluated, rawSample };
}

async function main() {
  const { values } = parseArgs({
    options: {
      out: { type: "string" },
      focus: { type: "string", default: "all" },
      query: { type: "string" },
      fixture: { type: "string" },
      top: { type: "string", default: "3" },
      "hf-limit": { type: "string", default: "18" },
      "gh-limit": { type: "string", default: "10" },
      "paper-limit": { type: "string", default: "16" },
      stdout: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });

  if (values.help) {
    console.log(USAGE);
    process.exit(0);
  }
  if (!values.out && !values.stdout && !values.json) {
    console.error("Error: specify --out <external-dir> (or --stdout / --json).\n\n" + USAGE);
    process.exit(2);
  }

  const parsePositiveInt = (raw, name) => {
    const n = Number.parseInt(raw, 10);
    if (!Number.isSafeInteger(n) || n < 1 || n > 100) throw new Error(`Invalid --${name}: ${raw}`);
    return n;
  };

  const res = await runDiscovery({
    out: values.out,
    focus: values.focus,
    query: values.query,
    fixture: values.fixture,
    top: parsePositiveInt(values.top, "top"),
    hfLimit: parsePositiveInt(values["hf-limit"], "hf-limit"),
    ghLimit: parsePositiveInt(values["gh-limit"], "gh-limit"),
    paperLimit: parsePositiveInt(values["paper-limit"], "paper-limit"),
  });

  if (values.json) {
    console.log(JSON.stringify({
      outDir: res.outDir,
      briefFiles: res.briefFiles,
      stats: res.evaluated.stats,
      warnings: res.evaluated.warnings,
      top: res.evaluated.top.map(c => ({
        id: c.id,
        jobCategory: c.jobCategory,
        job: c.job,
        check: c.jobSpec.check,
        revision: c.revision,
        decision: c.decision,
        codeLicense: c.license.codeLabel,
        score: c.score,
        license: c.license.label,
        licenseStatus: c.license.status,
        totalBytes: c.bytes.totalBytes,
        format: c.bytes.format,
        feasibility: c.feasibility.tier,
        overlap: c.overlap.status,
        links: c.links,
      })),
      held: res.evaluated.shortlist.filter(c => c.verdict === "review").map(c => ({ id: c.id, reasons: c.decision.reasons })),
      rejected: res.evaluated.rejected.map(c => ({ id: c.id, reasons: c.rejectReasons })),
      rejectedCount: res.evaluated.rejected.length,
    }, null, 2));
  } else if (values.stdout) {
    console.log(res.report);
  } else {
    console.log(`Discovery complete → ${res.outDir}`);
    console.log(`- Unified candidates: ${res.evaluated.stats.unifiedCount} (${res.evaluated.stats.acceptedCount} candidates, ${res.evaluated.stats.reviewCount} held, ${res.evaluated.stats.rejectedCount} rejected)`);
    console.log(`- Report: ${join(res.outDir, "report.md")}`);
    for (const file of res.briefFiles) console.log(`- Brief: ${file}`);
  }
}

if (isMain(import.meta)) {
  main().catch(err => {
    console.error(err.message || err);
    process.exit(1);
  });
}
