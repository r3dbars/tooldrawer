#!/usr/bin/env node
// On-demand multi-source discovery CLI for Hugging Face, GitHub and papers.
// Writes all artifacts strictly outside the Git checkout. Never downloads weights or schedules jobs.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { isMain } from "../../../../scripts/args.mjs";
import { loadRepoInventory } from "./inventory.mjs";
import { harvestSources, QUERY_PACKS } from "./sources.mjs";
import { buildQueue, captureDay, dailyContext, existingDay, readExclusions, readHistory } from "./daily.mjs";
import { evaluateSample } from "./evaluate.mjs";
import { renderDiscoveryReport, renderNewToolBrief, slugForCandidate } from "./brief.mjs";

const REPO_ROOT = resolve(fileURLToPath(new URL("../../../..", import.meta.url)));

const USAGE = `Usage: node .agents/skills/discover-models/scripts/discover.mjs (--out <external-dir> | --daily <private-root> | --stdout | --json) [options]

On-demand discovery across Hugging Face, GitHub and papers (HF Daily Papers + arXiv).
Metadata only: never downloads model weights, runs remote code or schedules jobs.

Options:
  --daily <dir>        Run once into a fresh UTC day under this private root, deduplicating earlier days
  --exclude <file>     Prior owner/model IDs or job:category entries, one per line (daily only)
  --out <dir>          Fresh, empty directory outside Git for a single search or replay
  --focus <pack>       Query pack: ${Object.keys(QUERY_PACKS).join(", ")} (daily with --daily, otherwise all)
  --query <text>       Custom search phrase across HF, GitHub and arXiv
  --fixture <file>     Replay a saved raw-sample.json offline with zero network requests
  --top <n>            Number of top candidates to surface with full new-tool briefs (default: 3)
  --hf-limit <n>       Max HF models to inspect with ?blobs=true (default: 18)
  --gh-limit <n>       Max GitHub repos to inspect for release assets (default: 10)
  --paper-limit <n>    Target paper count across HF Daily Papers + arXiv (default: 16)
  --stdout             Print Markdown report (omit --out and --daily for stdout only)
  --json               Print evaluated JSON summary to stdout
  --help               Show this help text`;

// Check the nearest existing parent before making any directories. A linked
// checkout has a .git file, a normal one a directory. Both must stay clean.
function externalDirectory(path) {
  const target = resolve(path);
  let parent = target;
  while (!existsSync(parent)) parent = dirname(parent);
  const actual = realpathSync(parent);
  for (let dir = actual; ; dir = dirname(dir)) {
    if (dir === REPO_ROOT || existsSync(join(dir, ".git"))) throw Error("Output directory must stay outside the Git checkout.");
    if (dir === dirname(dir)) break;
  }
  const out = resolve(actual, relative(parent, target));
  mkdirSync(out, { recursive: true, mode: 0o700 });
  return out;
}

function writeResults(out, rawSample, evaluated, queue, report, briefs) {
  const write = (file, text) => writeFileSync(join(out, file), text, { flag: "wx", mode: 0o600 });
  const json = (file, value) => write(file, JSON.stringify(value, null, 2) + "\n");
  mkdirSync(join(out, "briefs"), { mode: 0o700 });
  json("raw-sample.json", rawSample);
  json("candidates.json", evaluated);
  for (const [idx, file] of briefs.entries()) write(file, renderNewToolBrief(evaluated.top[idx], { rank: idx + 1 }));
  write("report.md", report);
  if (queue) json("queue.json", queue);
}

export async function runDiscovery(opts = {}) {
  for (const name of ["fixture", "out", "daily", "exclude", "focus", "query"]) {
    if (opts[name] != null && !opts[name].trim()) throw Error("Empty --" + name + " argument.");
  }
  if (opts.out && opts.daily) throw Error("Use either --daily or --out.");
  if (opts.exclude && !opts.daily) throw Error("--exclude requires --daily.");
  if (opts.focus && !Object.hasOwn(QUERY_PACKS, opts.focus)) throw Error("Unknown --focus.");
  const fixture = opts.fixture ? JSON.parse(readFileSync(opts.fixture, "utf8")) : null;
  if (opts.fixture && (!fixture || ![fixture.hfModels, fixture.githubRepos, fixture.papers].some(Array.isArray))) {
    throw Error("Expected a raw discovery snapshot.");
  }
  if (opts.daily && fixture?.daily) throw Error("Replay a saved daily snapshot with --fixture and a fresh --out.");
  const started = fixture?.capturedAt ?? new Date().toISOString();
  const day = opts.daily ? captureDay(fixture ? fixture.capturedAt : started) : null;
  const excluded = readExclusions(opts.exclude);
  const root = opts.daily ? externalDirectory(opts.daily) : null;
  const history = root ? readHistory(root, day) : new Map();
  const outDir = root ? join(root, day) : opts.out ? externalDirectory(opts.out) : null;
  if (opts.out && readdirSync(outDir).length) throw Error("Choose a fresh, empty output directory.");
  const inventory = await loadRepoInventory(opts.repoRoot ?? REPO_ROOT);
  const rawSample = fixture ?? await harvestSources({
    focus: opts.focus ?? (root ? "daily" : "all"),
    customQuery: opts.query ?? null,
    hfDetailLimit: opts.hfLimit ?? 18,
    ghDetailLimit: opts.ghLimit ?? 10,
    paperLimit: opts.paperLimit ?? 16,
    fetchImpl: opts.fetchImpl ?? fetch,
    history, excluded, capturedAt: started,
  });
  const topN = opts.top ?? rawSample.daily?.topN ?? 3;
  const evaluated = evaluateSample(rawSample, inventory, { topN });
  if (root) {
    if (!evaluated.stats.unifiedCount && evaluated.warnings.length) throw Error("No metadata collected. Retry this day after the source errors clear.");
    rawSample.daily = dailyContext(evaluated, history, excluded, topN, inventory);
  }
  if (rawSample.daily) rawSample.daily.topN = topN;
  const queue = rawSample.daily ? buildQueue(evaluated, rawSample.daily, topN, inventory) : null;
  const briefs = outDir ? evaluated.top.map((c, i) => `briefs/${i + 1}-${slugForCandidate(c)}.md`) : [];
  const briefFiles = briefs.map(file => join(outDir, file));
  const report = renderDiscoveryReport(evaluated, { briefFiles: briefs, queue });
  if (outDir) {
    // An interrupted run cannot leave half a day in the next run's history.
    const staging = root ? mkdtempSync(join(root, ".capture-")) : outDir;
    try {
      writeResults(staging, rawSample, evaluated, queue, report, briefs);
      if (root) renameSync(staging, outDir);
    } catch (error) {
      if (root) {
        rmSync(staging, { recursive: true, force: true });
        if (existsSync(outDir)) throw existingDay();
      }
      throw error;
    }
  }
  return { outDir, briefFiles, report, evaluated, rawSample, queue };
}

async function main() {
  const { values } = parseArgs({
    options: {
      out: { type: "string" },
      daily: { type: "string" },
      exclude: { type: "string" },
      focus: { type: "string" },
      query: { type: "string" },
      fixture: { type: "string" },
      top: { type: "string" },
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
  if (!values.out && !values.daily && !values.stdout && !values.json) {
    console.error("Error: specify --daily, --out, --stdout or --json.\n\n" + USAGE);
    process.exit(2);
  }

  const parsePositiveInt = (raw, name) => {
    const n = /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isSafeInteger(n) || n < 1 || n > 100) throw new Error(`Invalid --${name}: ${raw}`);
    return n;
  };

  const res = await runDiscovery({
    out: values.out,
    daily: values.daily,
    exclude: values.exclude,
    focus: values.focus,
    query: values.query,
    fixture: values.fixture,
    top: values.top == null ? undefined : parsePositiveInt(values.top, "top"),
    hfLimit: parsePositiveInt(values["hf-limit"], "hf-limit"),
    ghLimit: parsePositiveInt(values["gh-limit"], "gh-limit"),
    paperLimit: parsePositiveInt(values["paper-limit"], "paper-limit"),
  });

  if (values.json) {
    const changed = c => !res.queue || ["new", "updated"].includes(c.discovery.change);
    console.log(JSON.stringify({
      outDir: res.outDir,
      briefFiles: res.briefFiles,
      stats: res.evaluated.stats,
      daily: res.evaluated.daily,
      queueFile: res.queue && res.outDir ? join(res.outDir, "queue.json") : undefined,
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
        rights: c.license.rights,
        totalBytes: c.bytes.totalBytes,
        format: c.bytes.format,
        feasibility: c.feasibility.tier,
        overlap: c.overlap.status,
        links: c.links,
      })),
      held: res.evaluated.shortlist.filter(c => c.verdict === "review" && changed(c)).map(c => ({ id: c.id, reasons: c.decision.reasons })),
      rejected: res.evaluated.rejected.filter(changed).map(c => ({ id: c.id, reasons: c.rejectReasons })),
      rejectedCount: res.evaluated.rejected.length,
    }, null, 2));
  } else if (values.stdout) {
    console.log(res.report);
  } else {
    console.log(`Discovery complete → ${res.outDir}`);
    console.log(`- Unified candidates: ${res.evaluated.stats.unifiedCount} (${res.evaluated.stats.acceptedCount} candidates, ${res.evaluated.stats.reviewCount} held, ${res.evaluated.stats.rejectedCount} rejected)`);
    if (res.queue) console.log(`- ${res.queue.items.length} jobs for review in ${join(res.outDir, "queue.json")}`);
    if (res.evaluated.warnings.length) console.log(`- ${res.evaluated.warnings.length} source warnings. See the report for gaps.`);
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
