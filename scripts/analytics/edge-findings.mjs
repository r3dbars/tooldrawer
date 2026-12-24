// Shared pieces for the readers of edge datasets (sentry-issues, cf-mcp): read a pulled export
// with its meta record, compare event counts per day across two windows, and run a reader CLI.
// Offline: reads only the files telemetry:pull wrote. Findings hold fixed labels and numbers only.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createHash } from "node:crypto";
import { TOOLS_CATALOG } from "../../src/worker/catalog.js";
import { validateFinding, COHORT_KEYS, LABEL, VERSION } from "../loop/contracts.mjs";
import { Z, MIN_COUNT, rankFindings, findingsFile, takeFindingFlags, failing } from "./findings.mjs";

const DAY = 86400000;
const TOOL_PATH = new Map(TOOLS_CATALOG.filter(t => typeof t.path === "string").map(t => [t.id, t.path]));
const round = x => Math.round(x * 10000) / 10000 || 0;

export const toolPath = tool => TOOL_PATH.get(tool) ?? null;
export const label = v => (typeof v === "string" && LABEL.test(v) ? v : null);

// Fixed reasons only: a JSON error quotes the text it stopped at, and that text is the export.
export function readJson(file) {
  let text;
  try { text = readFileSync(file, "utf8"); } catch (e) { throw Error(`Cannot read ${file} (${e.code}). Pull it with npm run telemetry:pull.`); }
  try { return JSON.parse(text); } catch { throw Error(file + " is not valid JSON. Pull it again with npm run telemetry:pull."); }
}

// The data file and its meta record. A reader refuses an incomplete pull, so it never judges a
// partial window. Rows come back as objects keyed by column.
export function readPulled(file, { metaFile = file.replace(/\.json$/, "") + ".meta.json" } = {}) {
  let meta;
  try { meta = JSON.parse(readFileSync(metaFile, "utf8")); } catch { throw Error("No meta record next to the export. Pull it with npm run telemetry:pull."); }
  if (meta?.complete !== true) throw Error("The pull did not complete; nothing to judge.");
  const w = meta.window || {};
  for (const k of ["from", "to", "baseline_from", "baseline_to"])
    if (typeof w[k] !== "string" || Number.isNaN(Date.parse(w[k]))) throw Error("The meta record has no " + k + " time.");
  const data = readJson(file);
  if (!Array.isArray(data?.columns) || !Array.isArray(data?.results)) throw Error("Expected {columns, results}.");
  const rows = data.results.filter(r => Array.isArray(r) && r.length === data.columns.length)
    .map(r => Object.fromEntries(data.columns.map((c, i) => [c, r[i]])));
  return { rows, skipped: data.results.length - rows.length, window: w,
    days: (Date.parse(w.to) - Date.parse(w.from)) / DAY, baseline_days: (Date.parse(w.baseline_to) - Date.parse(w.baseline_from)) / DAY };
}

// Approximate Poisson bounds (Wilson and Hilferty), two-sided 99% like the other comparisons.
export function poissonBounds(k) {
  const lower = k <= 0 ? 0 : k * (1 - 1 / (9 * k) - Z / (3 * Math.sqrt(k))) ** 3;
  const upper = (k + 1) * (1 - 1 / (9 * (k + 1)) + Z / (3 * Math.sqrt(k + 1))) ** 3;
  return [Math.max(0, lower), upper];
}

// Events per day in each window and a conservative interval on the change (current minus baseline).
export function countChange(c, days, b, baseDays) {
  const [cl, cu] = poissonBounds(c), [bl, bu] = poissonBounds(b);
  return { current: c / days, baseline: b / baseDays, lower: cl / days - bu / baseDays, upper: cu / days - bl / baseDays };
}

// Stable id from metric and cohort, as in findings.mjs.
export function edgeId(metric, cohort) {
  const keys = Object.keys(cohort).sort();
  const canon = JSON.stringify([metric, keys.map(k => [k, cohort[k]])]);
  return metric.replace(/[^a-z0-9_.:-]/g, "-").slice(0, 48) + "-" + createHash("sha256").update(canon).digest("hex").slice(0, 12);
}

// Build one finding; drops a cohort value that is not a label and anything that fails validation.
export function makeFinding(ctx, { id, source, metric, cohort: fields, current, baseline, lower = null, upper = null, n, severity, direction, repro }) {
  const cohort = {};
  for (const k of COHORT_KEYS) if (label(fields[k])) cohort[k] = fields[k];
  const f = {
    v: VERSION, id: id ?? edgeId(metric, cohort), source, metric, cohort,
    current: current == null ? null : round(current), baseline: baseline == null ? null : round(baseline),
    lower: lower == null ? null : round(lower), upper: upper == null ? null : round(upper),
    n: Math.max(0, Math.round(n)), severity, direction, window: { from: ctx.window.from, to: ctx.window.to },
  };
  const r = {};
  for (const [k, v] of Object.entries(repro || {})) if (v) r[k] = v;
  if (Object.keys(r).length) f.repro = r;
  try { validateFinding(f); } catch { ctx.invalid++; return null; }
  if (ctx.ids.has(f.id)) return null;
  ctx.ids.add(f.id);
  ctx.out.push(f);
  return f;
}

export { MIN_COUNT };

// <reader> <export.json> [--findings-out file] [--fail-on level] [--json]. Prints counts and findings,
// never rows. Exits 1 when --fail-on finds a regression at or above that level, 2 on bad input.
export function readerCli(argv, { usage, read }) {
  const args = [...argv];
  let flags;
  try { flags = takeFindingFlags(args); } catch (e) { console.error(e.message + "\n" + usage); return 2; }
  const json = args.includes("--json");
  const files = args.filter(a => a !== "--json");
  if (files.length !== 1 || files[0].startsWith("--")) { console.error(usage); return 2; }
  let result;
  try { result = read(readPulled(files[0])); } catch (e) { console.error(e.message); return 2; }
  const list = rankFindings(result.findings);
  if (flags.out) {
    mkdirSync(dirname(flags.out), { recursive: true });
    writeFileSync(flags.out, JSON.stringify(findingsFile(list, { window: result.window, baseline_window: result.baseline_window }), null, 2) + "\n");
  }
  if (json) console.log(JSON.stringify({ ...result.summary, findings: list }, null, 2));
  else {
    console.log(Object.entries(result.summary).map(([k, v]) => `${k}: ${v}`).join("\n"));
    for (const f of list) console.log(`${f.direction.padEnd(10)} ${f.severity.padEnd(6)} ${f.metric} ${JSON.stringify(f.cohort)} ${f.baseline} -> ${f.current} (n ${f.n})`);
  }
  return flags.failOn && failing(list, flags.failOn).length ? 1 : 0;
}
