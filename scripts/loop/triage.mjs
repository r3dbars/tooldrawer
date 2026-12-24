// Triage loop: production data to a fix plan in one command.
//
//   npm run loop:triage [-- --min-severity high|medium|low] [--json] [--demo]
//   npm run loop:triage -- --mark <finding-id> fixed --commit <sha>
//   npm run loop:triage -- --mark <finding-id> wont_fix
//   npm run loop:triage -- --exports <dir> [--out <dir>] [--release-repo <git dir>]
//   npm run loop:triage -- --record <findings.json>   add findings from another source to the ledger
//   npm run loop:triage -- --cohort audit --qa-run <current-run> [--baseline-run <run>] [--source local|posthog] [--days N]
//
// Pull → find → repro → brief → remember. Each step is one of the agreed commands, run as a
// subprocess. Every source with a credential is pulled: PostHog, Sentry and Cloudflare. A source
// whose credential is missing or refused (telemetry:pull exit 2) is skipped with its reason logged.
// One that fails is named, and the others still brief. A step that is not in this checkout yet is
// reported as "unavailable", never skipped silently. The runner writes local files only: it never
// opens issues, pushes, starts agents or schedules anything. It prints the next commands and exits
// 0 when there is nothing new, 1 when it wrote a brief for a new (or reopened) regression, and 2
// when a step broke or a source failed.
//
// Briefs and the ledger hold labels and numbers only, never event rows. See docs/agent-loop.md.
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { spawnSync, execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { guardArgs, isMain } from "../args.mjs";
import { validateFinding, SEVERITIES, LABEL } from "./contracts.mjs";
import { causesFromFindings } from "../analytics/fault-signatures.mjs";
import { readLedger, ledgerPath, updateLedger, applyTransition, transition, newEntry, fieldWindowPath, writeAtomic, originOf, needsImprovement, FIELD_WINDOW_VERSION } from "./ledger.mjs";
import { validQaRun } from "../../src/telemetry/qa-run.js";
import { CAPTURE_ROOT, capturePath } from "./audit-cohort.mjs";

// The ledger lives in ledger.mjs; these stay exported here for callers that import them from triage.
export { readLedger, ledgerPath, recordFixRun, recordScoreTarget, FIX_VERDICTS, STATUSES, LEDGER_VERSION } from "./ledger.mjs";
export const EXIT = { clean: 0, new_findings: 1, broken: 2 };
const SEV_RANK = { high: 3, medium: 2, low: 1 };
// Directions that mean the problem is still there (improved and gone do not).
export const STILL_SEEN = ["new", "persistent"];
const DAY = 86400000;
// The file npm run build:ui writes that the QA flow listing imports.
export const UI_BUILD = "src/worker/html.generated.js";
// telemetry:pull exits 2 when a credential is not set or refused.
const NO_CREDENTIAL = 2;
// Which source a finding came from: the edge readers set their own; every other source is a
// section of the PostHog report.
export { originOf } from "./ledger.mjs";
// Sources beyond PostHog: the dataset to pull and the npm script that reads it into findings.
export const EDGE_SOURCES = [
  { source: "sentry", dataset: "sentry-issues", reader: "analytics:sentry" },
  { source: "cloudflare", dataset: "cf-mcp", reader: "analytics:mcp-edge" },
];
// Audit findings keep their own ledger, so synthetic traffic never moves a field finding.
export function auditLedgerPath(env = process.env) {
  return join(dirname(ledgerPath(env)), "audit-ledger.jsonl");
}

// Ledger entries copy only validated finding labels and numbers.
const findingFields = f => f ? { metric: f.metric, cohort: f.cohort, severity: f.severity,
  ...(typeof f.fault === "string" && LABEL.test(f.fault) && { fault: f.fault }),
  ...(typeof f.source === "string" && LABEL.test(f.source) && { source: f.source }) } : {};

// Mark a finding by hand: fixed (merged into dev; needs the fix commit), wont_fix or open.
export function markFinding({ ledger, id, status, commit, now = new Date() }) {
  if (!LABEL.test(id || "")) throw Error("Expected a finding id");
  const want = status === "fixed" ? "merged" : status;
  if (!["merged", "wont_fix", "open"].includes(want)) throw Error("Mark as fixed, wont_fix or open");
  if (want === "merged" && !/^[0-9a-f]{7,40}$/.test(commit || "")) throw Error("fixed needs --commit <sha>");
  const patch = { marked: now.toISOString(), ...(want === "merged" && { fix_commit: commit, merge_commit: commit,
    release: undefined, release_at: undefined, release_commit: undefined, verified: undefined }) };
  return transition(ledger, id, want, want === "merged" ? "commit:" + commit : "marked:" + want, { now, by: "manual", patch });
}

// Record findings that the weekly report cannot produce yet (a Sentry group, a cohort too small
// for the regression screen) so they can be marked like any other. Accepts {findings: [...]} or a
// list. Each must pass validateFinding. A new id starts open; a known id keeps its status and only
// updates its labels and last_seen.
export function recordFindings({ ledger, findings, now = new Date() }) {
  const list = Array.isArray(findings) ? findings : findings?.findings;
  if (!Array.isArray(list) || !list.length) throw Error("Expected a list of findings");
  list.forEach(validateFinding);
  const stamp = now.toISOString();
  return updateLedger(ledger, entries => list.map(f => {
    const prev = entries.get(f.id);
    const e = { ...(prev ?? newEntry({ id: f.id, kind: "finding", now, by: "manual", ref: "recorded" })), ...findingFields(f),
      first_seen: prev?.first_seen ?? stamp, last_seen: stamp, updated: stamp };
    entries.set(f.id, e);
    return e;
  }));
}

// ---- Releases: the earliest live-* tag that contains a commit. ----

export function gitReleaseOf(commit, cwd = process.cwd()) {
  try {
    const tags = execFileSync("git", ["tag", "--contains", commit, "--list", "live-*",
      "--format=%(creatordate:iso-strict) %(refname:short)"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
      .split("\n").filter(Boolean).map(l => { const [at, tag] = l.split(" "); return { at, tag }; })
      .filter(t => !Number.isNaN(Date.parse(t.at))).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    return tags[0] || null;
  } catch { return null; }
}

// ---- Steps: detect, then run the agreed commands as subprocesses. ----

function packageScripts(cwd) {
  try { return JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")).scripts || {}; } catch { return {}; }
}

// True when an npm script exists and its node entry file mentions `needle` (a flag or dataset).
function scriptMentions(cwd, name, needle) {
  const cmd = packageScripts(cwd)[name];
  if (!cmd) return false;
  if (!needle) return true;
  const file = cmd.match(/node\s+(\S+\.m?js)/)?.[1];
  if (!file) return false;
  try { return readFileSync(join(cwd, file), "utf8").includes(needle); } catch { return false; }
}

const tail = s => String(s || "").trim().split("\n").slice(-4).join(" | ").slice(0, 300);

export function defaultRunner({ cwd = process.cwd(), timeout = 10 * 60000 } = {}) {
  const exec = (cmd, args) => {
    const r = spawnSync(cmd, args, { cwd, encoding: "utf8", timeout, maxBuffer: 64 * 1024 * 1024 });
    return { status: r.status ?? 1, stdout: r.stdout || "", stderr: r.error ? r.error.message : r.stderr || "" };
  };
  const npm = (script, args) => exec(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "--silent", script, "--", ...args]);
  return {
    available: {
      pull: () => scriptMentions(cwd, "telemetry:pull"),
      pullDataset: ds => scriptMentions(cwd, "telemetry:pull", ds),
      find: () => scriptMentions(cwd, "analytics:report", "--findings-out"),
      repro: () => existsSync(join(cwd, "scripts/loop/repro.mjs")),
      // The repro step lists QA flows, which import the built UI; a fresh checkout has none yet.
      uiBuilt: () => existsSync(join(cwd, UI_BUILD)),
      score: () => !!packageScripts(cwd).score,
      read: source => !!packageScripts(cwd)[EDGE_SOURCES.find(e => e.source === source)?.reader],
    },
    pull: (dataset, out, extra = []) => npm("telemetry:pull", [dataset, "--out", out, ...extra]),
    find: (current, baseline, out, diagnostics = []) => npm("analytics:report",
      [current, baseline, "--findings-out", out, ...(diagnostics.length ? ["--diagnostics", ...diagnostics] : [])]),
    repro: findings => exec(process.execPath, ["scripts/loop/repro.mjs", findings, "--json"]),
    buildUi: () => npm("build:ui", []),
    read: (source, file, out) => npm(EDGE_SOURCES.find(e => e.source === source).reader, [file, "--findings-out", out]),
  };
}

// ---- Repro plans: keep only labels, paths and our own commands. ----

const SAFE = /^[A-Za-z0-9 _.:/=@,+#'"-]{1,200}$/;
// Our own QA commands (repro.mjs builds them from the flow listing): npm scripts only, no shell operators.
export const COMMAND = /^(?:QA_[A-Z_]+=\S+ )*npm run (?:(?!\$\(|\$\{)[^\n\r`;&<>]){1,400}$/;
export function sanitizePlan(plan) {
  const out = {};
  let dropped = 0;
  for (const [k, v] of Object.entries(plan || {})) {
    if (!LABEL.test(k)) { dropped++; continue; }
    if (typeof v === "number" && Number.isFinite(v) || typeof v === "boolean") out[k] = v;
    else if (typeof v === "string" && k === "command" && COMMAND.test(v)) out[k] = v;
    else if (typeof v === "string" && SAFE.test(v) && !/[?&]\w+=/.test(v)) out[k] = v;
    else if (Array.isArray(v) && v.length <= 20 && v.every(x => typeof x === "string" && SAFE.test(x))) out[k] = v;
    else if (Array.isArray(v) && v.length <= 20 && v.every(x => x && typeof x === "object" && !Array.isArray(x))) {
      const items = v.map(x => sanitizePlan(x));
      dropped += items.reduce((t, i) => t + i.dropped, 0);
      const kept = items.map(i => i.plan).filter(p => Object.keys(p).length);
      if (kept.length) out[k] = kept;
    }
    else if (v && typeof v === "object" && !Array.isArray(v)) {
      const inner = sanitizePlan(v);
      dropped += inner.dropped;
      if (Object.keys(inner.plan).length) out[k] = inner.plan;
    } else if (v != null) dropped++;
  }
  return { plan: out, dropped };
}

// repro.mjs --json may print an array or {plans|repros|results: [...]}; items name the finding by
// id, finding_id or finding.id.
// Row count of a pulled export ({columns, results} or a plain array); null when unreadable.
function rowsOf(path) {
  try { const j = JSON.parse(readFileSync(path, "utf8")); return Array.isArray(j) ? j.length : Array.isArray(j?.results) ? j.results.length : null; }
  catch { return null; }
}

export function plansById(json) {
  const list = Array.isArray(json) ? json : json?.plans || json?.repros || json?.results || [];
  const map = new Map();
  for (const p of Array.isArray(list) ? list : []) {
    const id = p?.finding_id ?? p?.id ?? (typeof p?.finding === "string" ? p.finding : p?.finding?.id);
    if (typeof id !== "string" || !LABEL.test(id)) continue;
    const { finding, finding_id, id: _, ...rest } = p;
    map.set(id, sanitizePlan(rest));
  }
  return map;
}

// ---- Causes ----

// A named cause (scripts/analytics/fault-signatures.mjs) as a brief shows it: labels and ids only.
const causeShape = c => ({ fault: c.fault, stage: c.stage, cohort: c.cohort ?? {}, sources: c.sources ?? (c.source ? [c.source] : []),
  evidence: (c.evidence ?? []).map(e => e.id).filter(Boolean), ...(c.err_code && { err_code: c.err_code }) });

/**
 * The causes from the report (analytics:report puts the diagnostics screen's and its own Sentry and
 * edge causes in the findings file) plus those the edge findings this run read name, one per fault.
 * Each finding gets the causes that explain it: its own fault (a `diag.fault.*` finding), a cause
 * whose evidence is the finding, or a cause whose cohort agrees with the finding's on every key
 * they share and shares at least one. At most three, best evidenced first.
 */
export function causesFor(findings, reported = []) {
  const by = new Map();
  for (const c of [...reported, ...causesFromFindings(findings.filter(f => f.source === "sentry" || f.source === "edge"))]) {
    if (!c?.fault || !LABEL.test(c.fault)) continue;
    const s = causeShape(c), m = by.get(s.fault);
    if (!m) { by.set(s.fault, s); continue; }
    for (const src of s.sources) if (!m.sources.includes(src)) m.sources.push(src);
    for (const id of s.evidence) if (!m.evidence.includes(id)) m.evidence.push(id);
  }
  const all = [...by.values()];
  const agrees = (a, b) => {
    const shared = Object.keys(a).filter(k => k in b);
    return shared.length > 0 && shared.every(k => a[k] === b[k]);
  };
  const out = new Map();
  for (const f of findings) {
    const own = f.fault ? by.get(f.fault) ?? causeShape({ fault: f.fault, stage: f.cohort?.stage, cohort: f.cohort, source: "posthog",
      evidence: [{ id: f.id }], err_code: f.cohort?.err_code }) : null;
    const rest = all.filter(c => c !== own && (c.evidence.includes(f.id) || agrees(c.cohort, f.cohort ?? {})))
      .sort((a, b) => b.sources.length - a.sources.length || b.evidence.length - a.evidence.length || (a.fault < b.fault ? -1 : 1));
    const list = [...(own ? [own] : []), ...rest].slice(0, 3);
    if (list.length) out.set(f.id, list);
  }
  return out;
}

function causeText(causes) {
  if (!causes?.length) return [];
  const lines = ["## Likely cause", "",
    "Named by a fault signature (`scripts/analytics/fault-signatures.mjs`). A signature points where to look; reproduce before trusting it.", ""];
  for (const c of causes) {
    const who = Object.entries(c.cohort).filter(([k]) => k !== "stage").map(([k, v]) => `${k} \`${v}\``).join(", ") || "all traffic";
    lines.push(`- Fault \`${c.fault}\` at stage \`${c.stage ?? "unknown"}\`, cohort ${who}${c.err_code ? `, error code \`${c.err_code}\`` : ""}` +
      `${c.sources.length ? ` (seen in ${c.sources.join(" and ")})` : ""}. Inject it with \`npm run faults -- --only ${c.fault}\`.`);
  }
  return [...lines, ""];
}

// ---- Audit cohort: synthetic audit traffic instead of a production pull ----

// Steps for --cohort audit. "Pull" writes each named run in the report's export shape, from one of
// two sources:
//   local    a run captured by a local audit Worker: scripts/loop/audit-cohort.mjs export
//   posthog  a run that went to production: npm run telemetry:pull -- audit-run --qa-run <id>
// source "auto" (the default) reads a run from PostHog when its receipt says it went to production
// or no capture of it exists here, and locally otherwise. Find and repro are the field steps
// unchanged. `sources` records which source each run used.
export const AUDIT_SOURCES = ["auto", "local", "posthog"];
export function auditSteps({ currentRun, baselineRun, source = "auto", days, captureRoot = CAPTURE_ROOT,
  cwd = process.cwd(), runner = defaultRunner({ cwd }) } = {}) {
  if (!AUDIT_SOURCES.includes(source)) throw Error("--source takes " + AUDIT_SOURCES.slice(1).join(" or "));
  const exec = (args) => {
    const r = spawnSync(process.execPath, ["scripts/loop/audit-cohort.mjs", ...args], { cwd, encoding: "utf8" });
    return { status: r.status ?? 1, stdout: r.stdout || "", stderr: r.error ? r.error.message : r.stderr || "" };
  };
  const root = join(cwd, captureRoot);
  const sentTo = run => {
    try { return JSON.parse(readFileSync(join(dirname(capturePath(run, root)), "receipt.json"), "utf8")).target; } catch { return null; }
  };
  const sourceOf = run => source !== "auto" ? source
    : sentTo(run) !== "production" && existsSync(capturePath(run, root)) ? "local" : "posthog";
  const runs = [currentRun, baselineRun].filter(Boolean);
  const sources = Object.fromEntries(runs.map(r => [r, sourceOf(r)]));
  const needs = new Set(Object.values(sources));
  return {
    ...runner,
    sources,
    available: { ...runner.available, pullDataset: () => false,
      pull: () => (!needs.has("local") || existsSync(join(cwd, "scripts/loop/audit-cohort.mjs")))
        && (!needs.has("posthog") || runner.available.pullDataset("audit-run")) },
    pull: (ds, out) => {
      const run = ds === "agent-current" ? currentRun : baselineRun;
      if (!run) { mkdirSync(dirname(out), { recursive: true }); writeFileSync(out, JSON.stringify({ cohort: "audit", qa_runs: [], results: [] })); return { status: 0 }; }
      const r = sources[run] === "local"
        ? exec(["export", "--qa-run", run, "--out", out, "--capture", root])
        : runner.pull("audit-run", out, ["--qa-run", run, ...(days ? ["--days", String(days)] : [])]);
      return { ...r, detail: "run " + run + " from " + (sources[run] === "local" ? "local capture" : "PostHog") };
    },
  };
}

// An audit finding: labelled traffic "audit" with its runs, and an id of its own, so it can never
// share a ledger entry, brief or fix branch with a field finding.
export function labelAudit(f, qaRuns) {
  const id = ("audit-" + f.id).length <= 64 ? "audit-" + f.id : "audit-" + f.id.slice(0, 45) + f.id.slice(-13);
  return { ...f, id, traffic: "audit", qa_runs: [...qaRuns] };
}

// ---- Briefs ----

// Where an edge finding's numbers came from and how to look closer. Labels and ids only.
const SOURCE_NOTE = {
  sentry: f => `Source: Sentry error events in production${/^sentry-issue-\d+$/.test(f.id) ? `, issue \`${f.id.slice(13)}\`` : ""}. Open it in Sentry for stack frames; keep event text, messages and frames out of commits, PRs and issues. Recount with \`npm run telemetry:pull -- sentry-issues\` and \`npm run analytics:sentry\`.`,
  cloudflare: () => "Source: MCP requests and Worker failures in Cloudflare Analytics Engine (`tooldrawer_mcp`). Recount with `npm run telemetry:pull -- cf-mcp` and `npm run analytics:mcp-edge`; `-- --query` prints the SQL.",
};

const GUIDES = {
  base: [["AGENTS.md", "how we build, where things are"], ["docs/agent-loop.md", "score and finding records, this loop"],
    ["docs/telemetry.md", "Rules section first"], ["docs/browser-qa.md", "reproduce with synthetic input"],
    ["docs/tool-quality.md", "quality checks before handoff"]],
  runtime: [["docs/local-runtime-plan.md", "GPU or CPU, desktop or phone"], ["docs/device-qa.md", "device checks"],
    ["docs/model-benchmarks.md", "browser benchmark for inference changes"]],
  model: [["docs/model-delivery.md", "pinned files, cache and fallback"]],
  mcp: [["docs/mcp-tools.md", "MCP tool and chat panel"], ["docs/host-acceptance.md", "host checks"]],
  cli: [["docs/agent-cli.md", "CLI and local stdio MCP"]],
  ui: [["docs/app-design.md", "before changing what people see"], ["docs/component-guide.md", "kit index before adding a control"]],
};

export function guidesFor(f) {
  const c = f.cohort || {};
  const out = [...GUIDES.base];
  const add = list => list.forEach(g => out.some(o => o[0] === g[0]) || out.push(g));
  if (c.backend || c.gpu_vendor || c.device_class || c.platform || c.os_major || c.browser) add(GUIDES.runtime);
  if (c.model || c.model_rev || c.variant || c.stage === "load" || /load|download|cache/.test(f.metric)) add(GUIDES.model);
  if (c.host_app || c.client || c.surface === "mcp") add(GUIDES.mcp);
  if (c.surface === "cli") add(GUIDES.cli);
  if (c.tool || c.surface === "panel" || c.surface === "web") add(GUIDES.ui);
  return out;
}

const num = v => v == null ? "unknown" : Number.isInteger(v) ? String(v) : String(+v.toFixed(4));

// The repro plan as steps a fixer can run: local commands first, then fleet, then what stays manual.
function planText(p) {
  const lines = [];
  if (p.status) lines.push(`Coverage: **${p.status}**${p.status === "local" ? " (one local flow covers the whole cohort)" : ""}.`, "");
  (p.local ?? []).forEach((l, i) => {
    lines.push(`${i + 1}. ${l.title ?? l.flow ?? l.id ?? "flow"}${l.covers?.length ? " (covers " + l.covers.join(", ") + ")" : ""}${l.missing?.length ? "; not covered: " + l.missing.join(", ") : ""}`);
    if (l.command) lines.push("", "   ```sh", "   " + l.command, "   ```");
  });
  if (p.port_note) lines.push("", p.port_note + ".");
  if (p.fleet && typeof p.fleet === "object") lines.push("", "Fleet: `" + (p.fleet.command ?? JSON.stringify(p.fleet)) + "`");
  for (const m of p.manual ?? []) lines.push("- Manual" + (m.needs ? " (" + m.needs + (m.device ? ", " + m.device : "") + ")" : "") + ": " + (typeof m === "string" ? m : m.why ?? m.reason ?? "") + (m.command ? " `" + m.command + "`" : "") + (m.doc ? " See " + m.doc + "." : ""));
  for (const n of p.not_covered ?? []) lines.push("- Not covered: " + n);
  return lines.length ? lines : Object.entries(p).map(([k, v]) => `- ${k}: \`${typeof v === "object" ? JSON.stringify(v) : v}\``);
}

export function renderBrief(f, { plan, planNote, note, causes, scoreAvailable = true } = {}) {
  const c = Object.entries(f.cohort);
  const towards = f.baseline == null || f.current == null ? "back to its baseline"
    : f.current > f.baseline ? `back down to ${num(f.baseline)} or lower` : `back up to ${num(f.baseline)} or higher`;
  const planLines = plan && Object.keys(plan.plan).length ? planText(plan.plan)
    : Object.entries(f.repro || {}).map(([k, v]) => `- ${k}: \`${v}\``);
  return [
    `# Fix brief: ${f.id}`,
    "",
    ...(f.traffic === "audit" ? [
      `> **Cohort: audit.** Built from synthetic audit traffic (QA runs ${f.qa_runs.map(r => "`" + r + "`").join(", ")}) against a local audit build, not from field adoption. It says the build misbehaves for this cohort under synthetic sessions; it says nothing about how many people are affected.`,
      ""] : []),
    `${f.traffic === "audit" ? "Audit" : "Field"} metric \`${f.metric}\` ${f.direction} for one cohort (severity ${f.severity}). Reproduce it, fix it in a worktree off \`dev\`, and prove the fix with scores. Do not push, merge, release or deploy.`,
    "",
    ...(causes?.length ? [`Likely cause: fault \`${causes[0].fault}\` at stage \`${causes[0].stage ?? "unknown"}\` (see below).`, ""] : []),
    ...(note ? [note, ""] : []),
    ...(SOURCE_NOTE[originOf(f.source)] ? [SOURCE_NOTE[originOf(f.source)](f), ""] : []),
    "## Finding",
    "",
    "| Field | Value |", "| --- | --- |",
    ...c.map(([k, v]) => `| cohort.${k} | \`${v}\` |`),
    `| metric | \`${f.metric}\` |`,
    `| current | ${num(f.current)} (bounds ${num(f.lower)} to ${num(f.upper)}) |`,
    `| baseline | ${num(f.baseline)} |`,
    `| n | ${f.n} |`,
    `| window | ${f.window.from} to ${f.window.to} |`,
    `| severity, direction | ${f.severity}, ${f.direction} |`,
    ...(f.traffic === "audit" ? [`| cohort | \`audit\` (QA runs ${f.qa_runs.join(", ")}) |`] : []),
    "",
    ...causeText(causes),
    "## Reproduce",
    "",
    ...(planLines.length ? planLines : ["- No repro mapping yet. Start from `npm run qa -- --list` and pick the flow for this cohort."]),
    ...(planNote ? ["", planNote] : []),
    "",
    "Reproduce the reported action order with synthetic input and keep a regression test. Separate standalone browser evidence from simulated host, real client and production evidence.",
    "",
    "## Read first",
    "",
    ...guidesFor(f).map(([p, why]) => `- \`${p}\`: ${why}`),
    "",
    "## Verification bar",
    "",
    `1. Record scores on the base commit (where your branch left \`dev\`) and on your fix commit, then run \`npm run score -- compare <base> <head>\`${scoreAvailable ? "" : " (not in this checkout yet; record both runs' scores so it can compare them once it lands)"}.`,
    `2. Must improve: the repro check above fails or is missing on base and passes on head${f.cohort.tool ? `, and scores for tool \`${f.cohort.tool}\` move toward the field baseline` : ""}.`,
    "3. Must not regress: every other score key (check, tool, metric, host) holds or improves. A skipped score is not a pass.",
    ...(f.traffic === "audit" ? [
      `4. Rerun the audit traffic on the fixed build and \`npm run loop:triage -- --cohort audit --qa-run <new run> --baseline-run <clean run>\`: \`${f.metric}\` for this cohort comes ${towards} and the finding is gone.`,
      `5. After the fix lands on \`dev\`: \`npm run loop:triage -- --cohort audit --mark ${f.id} fixed --commit <sha>\`.`,
    ] : [
      `4. In the field, \`${f.metric}\` for this cohort comes ${towards} in a window that starts after a release containing the fix. Only then does this loop mark it verified.`,
      `5. After the fix lands on \`dev\`: \`npm run loop:triage -- --mark ${f.id} fixed --commit <sha>\`.`,
    ]),
    "",
    "## Privacy rules",
    "",
    "- Telemetry sends fixed labels, counts and timings only. Never send or log user text, audio, files, transcripts, names, URLs or error messages in basic traffic.",
    "- Use synthetic input, fictional names and example domains in tests, fixtures and commits.",
    "- Keep telemetry exports, scores and reports in `dist/`, out of Git.",
    "- This brief holds labels and numbers only. Do not paste event rows into issues, commits or PRs.",
    "",
  ].join("\n");
}

// ---- Orchestration ----

const readJson = file => JSON.parse(readFileSync(file, "utf8"));

// Diagnostics aggregates carry no timestamps. Confirm both pulls describe the same
// seven complete days as the report before crediting a drop to the released code.
function diagnosticWindow(files) {
  if (files.length !== 2) return null;
  try {
    const [current, baseline] = files.map(file => readJson(file.replace(/\.json$/, ".meta.json")));
    if (current.complete !== true || baseline.complete !== true || current.dataset !== "diagnostics-current" ||
        baseline.dataset !== "diagnostics-baseline" || current.window?.days !== 7 || baseline.window?.days !== 7 ||
        baseline.window.offset_days !== 7 || current.window.offset_days) return null;
    const end = Math.floor(Date.parse(current.fetched_at) / DAY) * DAY;
    if (end !== Math.floor(Date.parse(baseline.fetched_at) / DAY) * DAY) return null;
    return { from: end - 7 * DAY, to: end };
  } catch { return null; }
}

// steps: { available: {pull, pullDataset, find, repro, score, read}, pull(ds, out), find(cur, base, out), repro(file),
//          read(source, file, out) }
// Each run returns { status, stdout, stderr }. Dependencies are injected so tests need no network.
// pull: false reads exports already in telemetryDir (agent-current.json, agent-baseline.json, and the
// diagnostics pair when both are there) instead of pulling them.
export function runTriage({ steps, ledger, out = "dist/loop", telemetryDir = "dist/telemetry", minSeverity = "high",
  now = new Date(), releaseOf = gitReleaseOf, settleDays = 7, pull = true, audit = null } = {}) {
  if (!SEVERITIES.includes(minSeverity)) throw Error("--min-severity must be one of " + SEVERITIES.join(", "));
  const log = [];
  const step = (name, state, detail) => log.push({ step: name, state, ...(detail && { detail }) });
  const result = extra => ({ steps: log, ...extra });
  const broken = why => result({ code: EXIT.broken, briefs: [], next: [why], findings: 0 });
  const file = ds => join(telemetryDir, ds + ".json");

  // 1. Pull PostHog. Without a key, or when a pull fails, there is no report. The edge sources still run.
  mkdirSync(telemetryDir, { recursive: true });
  mkdirSync(out, { recursive: true });
  let posthog = true;
  const skipped = [], failedSources = [];
  for (const ds of ["agent-current", "agent-baseline"]) {
    if (!pull) {
      if (existsSync(file(ds))) { step("pull:" + ds, "skipped", "using existing " + file(ds)); continue; }
      step("pull:" + ds, "failed", file(ds) + " is missing");
      return broken("No export at " + file(ds) + ".");
    }
    if (!steps.available.pull()) {
      if (existsSync(file(ds))) { step("pull:" + ds, "unavailable", "telemetry:pull is not in this checkout; using existing " + file(ds)); continue; }
      step("pull:" + ds, "unavailable", "telemetry:pull is not in this checkout and " + file(ds) + " is missing");
      return broken("Step unavailable: npm run telemetry:pull. Add it (item 5) or place exports at " + file(ds) + ".");
    }
    // An empty baseline window is data (a new project or a quiet week), not a broken step.
    const r = steps.pull(ds, file(ds), ds.endsWith("-baseline") ? ["--allow-empty"] : []);
    if (r.status === NO_CREDENTIAL) { step("pull:" + ds, "skipped", "credential not set: " + tail(r.stderr)); posthog = false; skipped.push("posthog"); break; }
    if (r.status !== 0 || !existsSync(file(ds))) { step("pull:" + ds, "failed", tail(r.stderr)); posthog = false; failedSources.push(ds); break; }
    step("pull:" + ds, "ok", [r.detail, rowsOf(file(ds)) === 0 && "empty window: findings can only be new, never regressed"].filter(Boolean).join("; ") || undefined);
  }
  const pulledDiagnostics = [];
  for (const ds of posthog ? ["diagnostics-current", "diagnostics-baseline"] : []) {
    if (!pull) {
      if (existsSync(file(ds))) { step("pull:" + ds, "skipped", "using existing " + file(ds)); pulledDiagnostics.push(file(ds)); }
      continue;
    }
    if (!steps.available.pull() || !steps.available.pullDataset(ds)) { step("pull:" + ds, "unavailable", "dataset not offered"); continue; }
    const r = steps.pull(ds, file(ds), ["--allow-empty"]);
    step("pull:" + ds, r.status === 0 ? "ok" : "failed", r.status === 0 ? undefined : tail(r.stderr));
    if (r.status !== 0) { posthog = false; failedSources.push(ds); break; }
    pulledDiagnostics.push(file(ds));
  }

  // 2. Find
  const findingsFile = join(out, "findings.json");
  rmSync(findingsFile, { force: true });
  let findings = [], invalid = 0, findDoc = null;
  const validOnly = raw => {
    if (!Array.isArray(raw)) throw Error("findings is not a list");
    return raw.filter(f => { try { validateFinding(f); return true; } catch { invalid++; return false; } });
  };
  if (posthog) {
    if (!steps.available.find()) {
      step("find", "unavailable", "analytics:report has no --findings-out in this checkout");
      return broken("Step unavailable: npm run analytics:report -- ... --findings-out (item 8).");
    }
    const fr = steps.find(file("agent-current"), file("agent-baseline"), findingsFile,
      pulledDiagnostics.length === 2 ? pulledDiagnostics : []);
    if (fr.status !== 0 || !existsSync(findingsFile)) { step("find", "failed", tail(fr.stderr)); return broken("analytics:report failed."); }
    try { findDoc = readJson(findingsFile); findings = validOnly(findDoc.findings); }
    catch (e) { step("find", "failed", "unreadable findings file: " + e.message); return broken("Findings file is unreadable."); }
    if (invalid) { step("find", "failed", invalid + " findings failed validateFinding"); return broken("analytics:report wrote invalid findings."); }
    // Audit traffic: label every finding as audit with its QA runs, so repro and briefs see the label.
    if (audit) findings = findings.map(f => validateFinding(labelAudit(f, audit.qaRuns)));
    step("find", "ok", findings.length + " findings" + (audit ? " (cohort audit)" : ""));
  }

  // 2b. Edge sources: pull and read each one that has a credential. A source that fails is named
  // and makes the run exit 2, but the other sources still brief.
  // pull: false reads an edge export already in telemetryDir and skips the source without one.
  // The audit cohort reads only its own captured run, never the field's edge sources.
  for (const { source, dataset } of audit ? [] : EDGE_SOURCES) {
    if (!pull) {
      if (!existsSync(file(dataset))) { step("pull:" + dataset, "skipped", "no export at " + file(dataset)); continue; }
      step("pull:" + dataset, "skipped", "using existing " + file(dataset));
    } else {
      if (!steps.available.pull() || !steps.available.pullDataset(dataset)) { step("pull:" + dataset, "unavailable", "dataset not offered"); continue; }
      const r = steps.pull(dataset, file(dataset), ["--allow-empty"]);
      if (r.status === NO_CREDENTIAL) { step("pull:" + dataset, "skipped", "credential not set: " + tail(r.stderr)); skipped.push(source); continue; }
      if (r.status !== 0 || !existsSync(file(dataset))) { step("pull:" + dataset, "failed", tail(r.stderr)); failedSources.push(dataset); continue; }
      step("pull:" + dataset, "ok", rowsOf(file(dataset)) + " rows");
    }
    if (!steps.available.read?.(source)) { step("find:" + source, "unavailable", "no reader for " + dataset + " in this checkout"); failedSources.push(dataset); continue; }
    const sourceFile = join(out, "findings-" + source + ".json");
    rmSync(sourceFile, { force: true });
    const rr = steps.read(source, file(dataset), sourceFile);
    let got;
    try {
      if (rr.status !== 0 || !existsSync(sourceFile)) throw Error(tail(rr.stderr) || "no findings file");
      const before = invalid;
      got = validOnly(readJson(sourceFile).findings);
      if (invalid > before) throw Error(invalid - before + " findings failed validateFinding");
    } catch (e) { step("find:" + source, "failed", e.message); failedSources.push(dataset); continue; }
    const known = new Set(findings.map(f => f.id));
    findings.push(...got.filter(f => !known.has(f.id)));
    step("find:" + source, "ok", got.length + " findings");
  }
  if (!posthog && !EDGE_SOURCES.some(e => log.some(s => s.step === "find:" + e.source && s.state === "ok")))
    return broken(failedSources.length ? `No source could be read. Failed: ${failedSources.join(", ")}. See the step log.`
      : "No source had a credential: set POSTHOG_PERSONAL_API_KEY, SENTRY_AUTH_TOKEN or CLOUDFLARE_API_TOKEN, or their Keychain items.");
  // One file for the repro step and for people: every source's findings.
  // Causes: the report's (diagnostics screen and its edge readers) plus those this run's edge
  // findings name. Each brief names the fault, cohort and stage behind its finding.
  const causes = causesFor(findings, Array.isArray(findDoc?.causes) ? findDoc.causes : []);
  writeFileSync(findingsFile, JSON.stringify({ ...(findDoc ?? { v: 1 }), generated_at: now.toISOString(),
    ...(audit && { cohort: "audit", qa_runs: audit.qaRuns }), findings }, null, 2) + "\n");

  // 3. Repro
  let plans = new Map(), planNote;
  if (!steps.available.repro()) {
    step("repro", "unavailable", "scripts/loop/repro.mjs is not in this checkout");
    planNote = "Repro mapping step unavailable (scripts/loop/repro.mjs, item 16); the plan above is the finding's own repro hint.";
  } else if (findings.length) {
    // A fresh checkout (a scheduled runner's new worktree) has no UI build: make it before listing flows.
    if (steps.available.uiBuilt && !steps.available.uiBuilt()) {
      const br = steps.buildUi();
      if (br.status !== 0 || !steps.available.uiBuilt()) {
        step("build:ui", "failed", tail(br.stderr));
        return broken("npm run build:ui failed, and the repro step needs it. Run it by hand to see why, then rerun loop:triage.");
      }
      step("build:ui", "ok", UI_BUILD + " was missing");
    }
    const rr = steps.repro(findingsFile);
    if (rr.status !== 0) {
      step("repro", "failed", tail(rr.stderr));
      // A fresh checkout cannot list the QA flows until the UI is built.
      return broken("repro.mjs failed." + (/build:ui/.test(rr.stderr) ? " Run npm run build:ui, then rerun loop:triage." : ""));
    }
    try { plans = plansById(JSON.parse(rr.stdout)); } catch { step("repro", "failed", "output is not JSON"); return broken("repro.mjs printed no JSON."); }
    step("repro", "ok", plans.size + " plans");
  } else step("repro", "ok", "nothing to reproduce");

  // 4 and 5. Brief and remember
  const known = readLedger(ledger);
  const stamp = now.toISOString();
  const regressed = findings.filter(f => f.direction === "regressed");
  const seen = new Set(regressed.map(f => f.id));
  const updates = [], briefs = [], next = [];
  const writeBrief = (f, note) => {
    const path = join(out, "briefs", f.id + ".md");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, renderBrief(f, { plan: plans.get(f.id), planNote, note, causes: causes.get(f.id), scoreAvailable: steps.available.score() }));
    return path;
  };

  // A fix counts as live in the field once a release containing it went out before the current
  // window started, so the whole window ran the fixed code. With no findings, the window is the
  // report's own; only a report without one falls back to the clock.
  const reportFrom = Date.parse(findDoc?.window?.from), reportTo = Date.parse(findDoc?.window?.to);
  const diagnostics = diagnosticWindow(pulledDiagnostics);
  const improved = new Set(findings.filter(f => {
    if (!(f.upper < 0 && f.current != null && f.current < f.baseline)) return false;
    const from = Date.parse(f.window.from), to = Date.parse(f.window.to);
    if (f.source === "sentry") return f.direction === "gone" && f.current === 0 && to - from >= 7 * DAY;
    return f.source === "diagnostics" && f.direction === "improved" && f.n > 0 && diagnostics &&
      diagnostics.from <= from && from <= to && to <= diagnostics.to;
  }).map(f => f.id));
  const windowFrom = findings.length ? Math.min(...findings.map(f =>
    f.source === "diagnostics" && diagnostics ? Math.min(diagnostics.from, Date.parse(f.window.from)) : Date.parse(f.window.from)))
    : Number.isFinite(reportFrom) ? reportFrom : now.getTime() - settleDays * DAY;
  const windowTo = findings.length ? Math.max(...findings.map(f => Date.parse(f.window.to)))
    : Number.isFinite(reportTo) ? reportTo : now.getTime();
  const windowRef = `window:${new Date(windowFrom).toISOString()}/${new Date(windowTo).toISOString()}`;
  const shipping = e => e.status === "merged" || e.status === "released";
  const releases = new Map();
  for (const prev of known.values()) {
    if (!shipping(prev)) continue;
    const rel = prev.release ? { tag: prev.release, at: prev.release_at } : releaseOf(prev.merge_commit ?? prev.fix_commit);
    releases.set(prev.id, rel ? { ...rel, live: Date.parse(rel.at) <= windowFrom } : null);
  }
  const relPatch = id => releases.get(id) ? { release: releases.get(id).tag, release_at: releases.get(id).at } : {};
  // An update names the status triage judged the entry in (expect), so a change another command
  // made meanwhile (loop:fix, sync) wins; triage then only refreshes the sighting.
  const update = (id, f, patch, moves = []) => updates.push({ id, f, expect: known.get(id)?.status ?? null, patch, moves });
  const released = (prev, id) => prev?.status === "merged" && releases.get(id) ? [["released", releases.get(id).tag]] : [];

  for (const f of regressed) {
    const prev = known.get(f.id);
    const due = SEV_RANK[f.severity] >= SEV_RANK[minSeverity];
    const base = { first_seen: prev?.first_seen ?? stamp, last_seen: stamp };
    const status = prev?.status;
    const fixFailed = status === "verified_in_field" || shipping(prev ?? {}) && releases.get(f.id)?.live;
    const escalated = status === "brief_written" && SEV_RANK[f.severity] > SEV_RANK[prev.severity];
    if (fixFailed) {
      const tag = prev.release || releases.get(f.id)?.tag;
      const note = `Reopened: a fix (${prev.fix_commit ?? prev.merge_commit}) shipped in ${tag}, but this cohort still regressed afterwards.`;
      const reopen = { ...base, reopened: stamp, fix_commit: undefined, merge_commit: undefined, merged_at: undefined, pr: undefined,
        release: undefined, release_at: undefined, release_commit: undefined, verified: undefined };
      const moveNote = "regressed again after " + tag;
      if (due) {
        const path = writeBrief(f, note);
        briefs.push({ id: f.id, path, severity: f.severity, why: "reopened" });
        update(f.id, f, { ...reopen, brief: path }, [["brief_written", windowRef, moveNote]]);
      } else update(f.id, f, reopen, [["open", windowRef, moveNote]]);
    } else if (due && (!prev || status === "open" || escalated)) {
      const path = writeBrief(f);
      briefs.push({ id: f.id, path, severity: f.severity, why: escalated ? "escalated" : "new" });
      update(f.id, f, { ...base, brief: path }, [["brief_written", "brief:" + f.id]]);
    } else {
      // Already briefed, in review, waiting on a release, won't fix, or below the severity bar.
      update(f.id, f, { ...base, ...relPatch(f.id) }, released(prev, f.id));
    }
  }

  const pending = [];
  // A source can run while suppressing stable or sparse results. For Sentry and diagnostics
  // require positive evidence. New and persistent findings always block verification.
  const ran = new Set([...(posthog ? ["posthog"] : []),
    ...EDGE_SOURCES.filter(e => log.some(s => s.step === "find:" + e.source && s.state === "ok")).map(e => e.source)]);
  const stillSeen = new Map(findings.filter(f => STILL_SEEN.includes(f.direction)).map(f => [f.id, f]));
  for (const prev of known.values()) {
    if (!shipping(prev) || seen.has(prev.id)) continue;
    const rel = releases.get(prev.id), checked = ran.has(originOf(prev.source)), still = stillSeen.get(prev.id);
    if (!checked) {
      // The release is a Git fact; only the verdict needs the finding's source to have run.
      pending.push({ ...prev, unchecked: true });
      if (rel && !prev.release) update(prev.id, null, relPatch(prev.id), released(prev, prev.id));
    } else if (still) {
      // Still reported: the release can still be recorded, but the fix does not verify.
      pending.push({ ...prev, release: rel?.tag ?? prev.release, still: still.direction, live: !!rel?.live });
      update(prev.id, null, { ...relPatch(prev.id), last_seen: stamp }, released(prev, prev.id));
    } else if (needsImprovement(prev) && !improved.has(prev.id) && rel?.live) {
      pending.push({ ...prev, insufficient: true });
      if (!prev.release) update(prev.id, null, relPatch(prev.id), released(prev, prev.id));
    } else if (rel?.live) {
      update(prev.id, null, { ...relPatch(prev.id), verified: stamp }, [...released(prev, prev.id), ["verified_in_field", windowRef]]);
    } else {
      pending.push({ ...prev, release: rel?.tag });
      if (rel && !prev.release) update(prev.id, null, relPatch(prev.id), released(prev, prev.id));
    }
  }
  const verified = updateLedger(ledger, entries => {
    const done = [];
    for (const u of updates) {
      const cur = entries.get(u.id);
      if ((cur?.status ?? null) !== u.expect) {
        if (cur && u.f) entries.set(u.id, { ...cur, last_seen: stamp });
        continue;
      }
      let e = cur ?? newEntry({ id: u.id, kind: "finding", now, by: "triage", ref: windowRef });
      e = { ...e, ...findingFields(u.f), ...u.patch };
      for (const [to, ref, note] of u.moves) e = applyTransition(e, to, ref, { now, by: "triage", note });
      entries.set(u.id, e);
      if (e.status === "verified_in_field" && cur?.status !== "verified_in_field") done.push(u.id);
    }
    return done;
  });
  // The window just judged, for npm run loop:ledger -- sync.
  // The field window sync verifies field findings against; an audit run is not one.
  // `still` lists findings reported as new or persistent: still there, so sync must not verify them.
  if (!audit) writeAtomic(fieldWindowPath(ledger), JSON.stringify({ v: FIELD_WINDOW_VERSION, at: stamp, window: { from: new Date(windowFrom).toISOString(),
    to: new Date(windowTo).toISOString() }, findings: findings.length, regressed: [...seen], still: [...stillSeen.keys()], improved: [...improved], sources: [...ran] }) + "\n");

  for (const b of briefs) next.push(`Start a fixer agent in a fresh worktree off dev with brief ${b.path} (${b.why}, ${b.severity}).`);
  for (const b of briefs) next.push(`Or let the loop do it, gated by scores, ending in a PR for owner approval: npm run loop:fix -- ${b.id}`);
  for (const b of briefs) next.push(`When its fix lands on dev: npm run loop:triage --${audit ? " --cohort audit" : ""} --mark ${b.id} fixed --commit <sha>`);
  for (const p of pending) next.push(p.unchecked ? `Could not check ${p.id}: its source (${originOf(p.source)}) did not run.`
    : p.insufficient ? `Insufficient evidence of improvement for ${p.id}. Check source coverage, cohort counts and the full post-release window.`
    : p.still && p.live ? `${p.id} is still reported (${p.still}) in a window after ${p.release}, so it is not verified. Check that the fix covers this cohort.`
    : p.still ? `${p.id} is still reported (${p.still}). Waiting for ${p.release ? "a full field window after " + p.release : "a release that contains " + (p.fix_commit ?? p.merge_commit)} before it can verify.`
    : p.release
    ? `Waiting for a full field window after ${p.release} to verify ${p.id}.`
    : `Waiting for a release that contains ${p.fix_commit ?? p.merge_commit} (${p.id}). Releases need the owner's OK.`);
  const below = regressed.filter(f => SEV_RANK[f.severity] < SEV_RANK[minSeverity]).length;
  if (below) next.push(`${below} regressed findings below ${minSeverity}; rerun with --min-severity ${minSeverity === "high" ? "medium" : "low"} to brief them.`);
  for (const ds of failedSources) next.push(`The ${ds} source failed this run, so its findings are missing. See the step log.`);
  if (skipped.length) next.push(`Skipped for lack of a credential: ${skipped.join(", ")}. See docs/telemetry.md for the Keychain items.`);
  return result({ code: failedSources.length ? EXIT.broken : briefs.length ? EXIT.new_findings : EXIT.clean, ...(audit && { cohort: "audit", qa_runs: audit.qaRuns }),
    findings: findings.length, regressed: regressed.length, briefs, next, ledger, skipped, failed: failedSources, verified });
}

// ---- Demo: synthetic exports and findings, no network ----

export function demoFindings(now = new Date()) {
  const window = { from: new Date(now - 7 * DAY).toISOString(), to: now.toISOString() };
  const prior = { from: new Date(now - 14 * DAY).toISOString(), to: window.from };
  return [
    { v: 1, id: "voice-run-failed-webgpu-iphone", metric: "run_failed_rate", cohort: { tool: "voice", backend: "webgpu", device_class: "phone", platform: "ios" },
      current: 0.21, baseline: 0.04, lower: 0.14, upper: 0.29, n: 140, severity: "high", direction: "regressed", window,
      repro: { qa_flow: "voice-quick", device_profile: "iphone-15", url_path: "/voice" } },
    { v: 1, id: "transcribe-load-ms-chat-host", metric: "load_p95_ms", cohort: { tool: "transcribe", host_app: "chatgpt", surface: "mcp" },
      current: 5400, baseline: 3900, lower: 4700, upper: 6100, n: 88, severity: "medium", direction: "regressed", window,
      repro: { qa_flow: "transcribe-host", host_app: "chatgpt" } },
    { v: 1, id: "cutout-ready-rate-desktop", metric: "ready_rate", cohort: { tool: "cutout", device_class: "desktop" },
      current: 0.97, baseline: 0.93, lower: 0.95, upper: 0.98, n: 300, severity: "low", direction: "improved", window: prior },
  ];
}

export async function demoSteps() {
  const { example } = await import("../agent-report.mjs");
  const exportOf = (count, failEvery) => Array.from({ length: count }, (_, i) => example().map(e =>
    failEvery && i % failEvery === 0 && e.event === "td_run_finished" ? { ...e, properties: { ...e.properties, action: "failed", backend: "webgpu" } } : e)).flat();
  return {
    available: { pull: () => true, pullDataset: () => false, find: () => true, repro: () => false, score: () => false },
    pull: (ds, out) => { writeFileSync(out, JSON.stringify(exportOf(20, ds === "agent-current" ? 4 : 0))); return { status: 0 }; },
    find: (_cur, _base, out) => { writeFileSync(out, JSON.stringify({ findings: demoFindings() })); return { status: 0 }; },
    repro: () => ({ status: 1, stderr: "not used" }),
  };
}

// ---- CLI ----

function parse(argv) {
  const o = { minSeverity: "high", json: false, demo: false };
  let i = 0, a;
  const dir = () => { const v = argv[++i]; if (!v || v.startsWith("--")) throw Error(a + " needs a folder"); return v; };
  for (; i < argv.length; i++) {
    a = argv[i];
    if (a === "--json") o.json = true;
    else if (a === "--demo") o.demo = true;
    else if (a === "--min-severity") o.minSeverity = argv[++i];
    else if (a === "--mark") { o.mark = argv[++i]; o.status = argv[++i]; }
    else if (a === "--commit") o.commit = argv[++i];
    else if (a === "--exports") o.exports = dir();
    else if (a === "--out") o.out = dir();
    else if (a === "--release-repo") o.releaseRepo = dir();
    else if (a === "--record") o.record = argv[++i];
    else if (a === "--cohort") o.cohort = argv[++i];
    else if (a === "--qa-run") o.qaRun = argv[++i];
    else if (a === "--baseline-run") o.baselineRun = argv[++i];
    else if (a === "--source") o.source = argv[++i];
    else if (a === "--days") o.days = Number(argv[++i]);
    else throw Error("Unknown argument " + a);
  }
  if (o.cohort !== undefined && o.cohort !== "audit") throw Error("--cohort takes audit (field is the default)");
  if (o.cohort === "audit" && !o.mark && !o.demo && !validQaRun(o.qaRun)) throw Error("--cohort audit needs --qa-run <id>");
  if (o.baselineRun !== undefined && !validQaRun(o.baselineRun)) throw Error("Invalid --baseline-run");
  if (o.cohort !== "audit" && (o.qaRun || o.baselineRun)) throw Error("--qa-run and --baseline-run need --cohort audit");
  if (o.cohort === "audit" && (o.exports || o.releaseRepo)) throw Error("--exports and --release-repo read field data; not with --cohort audit");
  if (o.source !== undefined && (o.cohort !== "audit" || !["local", "posthog"].includes(o.source)))
    throw Error("--source takes local or posthog, with --cohort audit (default: local when the run was captured here, else posthog)");
  if (o.days !== undefined && (o.cohort !== "audit" || !(Number.isInteger(o.days) && o.days >= 1 && o.days <= 30)))
    throw Error("--days takes 1 to 30, with --cohort audit: how far back the PostHog pull looks for the runs");
  return o;
}

function print(r, json) {
  if (json) return console.log(JSON.stringify(r, null, 2));
  for (const s of r.steps) console.log(`${s.state === "ok" ? "ok " : s.state === "unavailable" || s.state === "skipped" ? "-- " : "!! "} ${s.step}: ${s.state === "unavailable" ? "step unavailable" : s.state}${s.detail ? " (" + s.detail + ")" : ""}`);
  console.log(`\n${r.findings} findings, ${r.regressed ?? 0} regressed, ${r.briefs.length} new briefs.` + (r.verified?.length ? ` Verified in field: ${r.verified.join(", ")}.` : ""));
  if (r.cohort === "audit") console.log("Cohort: audit (QA runs " + r.qa_runs.map(q => q + (r.sources?.[q] ? " from " + r.sources[q] : "")).join(", ") + "). Synthetic traffic, not field adoption.");
  if (r.ledger) console.log("Ledger: " + r.ledger);
  if (r.next.length) console.log("\nNext:\n" + r.next.map(n => "  " + n).join("\n"));
}

const USAGE = `Usage: npm run loop:triage -- [--min-severity high|medium|low] [--json] [--demo] [--exports <dir>] [--out <dir>] [--release-repo <git dir>]
       npm run loop:triage -- --mark <finding-id> fixed --commit <sha> | wont_fix | open
       npm run loop:triage -- --record <findings.json>
       npm run loop:triage -- --cohort audit --qa-run <id> [--baseline-run <id>] [--source local|posthog] [--days N] [--min-severity ...] [--json]`;

if (isMain(import.meta)) {
  guardArgs("loop:triage", USAGE);
  let o;
  try { o = parse(process.argv.slice(2)); } catch (e) {
    console.error(e.message + "\n" + USAGE);
    process.exit(EXIT.broken);
  }
  try {
    if (o.record) {
      const rs = recordFindings({ ledger: ledgerPath(), findings: JSON.parse(readFileSync(o.record, "utf8")) });
      console.log(o.json ? JSON.stringify(rs) : rs.map(r => `${r.id}: ${r.status}`).join("\n"));
      process.exit(0);
    }
    if (o.mark) {
      const r = markFinding({ ledger: o.cohort === "audit" ? auditLedgerPath() : ledgerPath(), id: o.mark, status: o.status, commit: o.commit });
      console.log(o.json ? JSON.stringify(r) : `${r.id}: ${r.status}`);
      process.exit(0);
    }
    let r;
    if (o.demo) {
      // The demo starts from an empty ledger of its own and never touches the real one.
      const dir = "dist/loop/demo";
      rmSync(dir, { recursive: true, force: true });
      r = runTriage({ steps: await demoSteps(), ledger: join(dir, "ledger.jsonl"), out: dir, telemetryDir: join(dir, "telemetry"),
        minSeverity: o.minSeverity, releaseOf: () => null });
      r.source = "synthetic";
    } else if (o.cohort === "audit") {
      // Audit traffic: its own exports, findings, briefs and ledger; field data is never read.
      const qaRuns = [o.qaRun, ...(o.baselineRun ? [o.baselineRun] : [])];
      // Clear only the default folder; an --out folder is the caller's.
      const dir = o.out || "dist/loop/audit";
      if (!o.out) rmSync(dir, { recursive: true, force: true });
      const steps = auditSteps({ currentRun: o.qaRun, baselineRun: o.baselineRun, source: o.source, days: o.days });
      r = runTriage({ steps, ledger: auditLedgerPath(), out: dir,
        telemetryDir: join(dir, "telemetry"), minSeverity: o.minSeverity, releaseOf: () => null, audit: { qaRuns } });
      r.sources = steps.sources;
    } else {
      r = runTriage({ steps: defaultRunner(), ledger: ledgerPath(), minSeverity: o.minSeverity,
        ...(o.exports && { telemetryDir: o.exports, pull: false }), ...(o.out && { out: o.out }),
        ...(o.releaseRepo && { releaseOf: commit => gitReleaseOf(commit, o.releaseRepo) }) });
      // One line per real run, so loop:status can say when triage last ran even when it found nothing.
      try {
        const { appendRun } = await import("./status.mjs");
        appendRun(dirname(ledgerPath()), { kind: "triage", at: new Date().toISOString(), code: r.code, findings: r.findings,
          regressed: r.regressed ?? 0, briefs: r.briefs.length, ...(r.code === EXIT.broken && { step: r.steps.at(-1)?.step }) });
      } catch { /* the run log is a convenience; triage's own result stands */ }
    }
    print(r, o.json);
    process.exit(r.code);
  } catch (e) {
    console.error("loop:triage: " + e.message);
    process.exit(EXIT.broken);
  }
}
