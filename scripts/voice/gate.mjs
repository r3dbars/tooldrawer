// Local preflight for saved Voice QA receipts. Reads the receipt files it is given and the
// local Git HEAD and status, nothing else: no network, browser, build or Git writes.
// A pass means one fresh quick, sweep and bench receipt from scripts/voice/qa.mjs for this
// exact clean commit. It is local browser evidence only. It never stands in for signed-in
// ChatGPT, vendor delivery or a deployment, which need their own receipts.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { requiredTitles } from "./titles.mjs";
// collect.mjs imports this file too; both only use each other's functions after loading.
import { fromVoiceGate } from "../loop/collect.mjs";
import { writeGateScores } from "../loop/gate-scores.mjs";

export const MODES = Object.freeze(["quick", "sweep", "bench"]);
export const MAX_AGE_HOURS = 24;
const SKEW_MS = 5 * 60_000;
const RERUN = { quick: "npm run qa:voice -- --quick", sweep: "npm run qa:voice", bench: "npm run qa:voice -- --bench" };
// scripts/voice/qa.mjs writes these as "unchecked": a local browser run cannot see them.
const UNCHECKED = ["signed_in_chatgpt", "posthog_delivery", "sentry_delivery"];
const NOT_CHECKED = "Local browser evidence only. Not checked: signed-in ChatGPT, PostHog delivery, Sentry delivery, deployment.";
// Shape of tests/qa/perf/voice-loop.spec.mjs as benchmarkSummary accepts it.
const PAGES = 100, PLAYS = 21, TIMEOUT_MS = 600_000;
const NAVIGATION = ["ttfb", "dom", "load", "fcp", "ready", "interactive"];
const PLAYBACK = ["ms", "generation", "compute"];
const RANKS = ["p50", "p90", "p95", "p99", "max"];

const isObject = v => v !== null && typeof v === "object" && !Array.isArray(v);
const short = sha => String(sha).slice(0, 7);
// scripts/voice/qa.mjs copies Playwright's startTime, an ISO 8601 string in UTC. Only that shape with an
// explicit zone and a real calendar day is accepted: Date.parse reads a zone-less time in the
// checker's own zone and rolls a day like 2026-02-29 into the next month.
const ISO_START = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-](\d{2}):(\d{2}))$/;

/** Epoch ms of an ISO 8601 start with a zone and a valid date and time, else NaN. */
function parseStarted(s) {
  const m = typeof s === "string" ? ISO_START.exec(s) : null;
  if (!m) return NaN;
  const [y, mo, d, h, mi, sec, oh = 0, om = 0] = m.slice(1).map(v => (v === undefined ? undefined : Number(v)));
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
  if (!days || d < 1 || d > days || h > 23 || mi > 59 || sec > 59 || oh > 23 || om > 59) return NaN;
  return Date.parse(s);
}

// Nearest rank picks sample ceil(p·n/100); max is sample n. Ranks that land on the same sample
// must report the same value, so with fewer than 100 samples p99 is max, and with one sample
// every rank is that sample.
const rankIndex = (rank, n) => (rank === "max" ? n : Math.ceil((Number(rank.slice(1)) * n) / 100));
const listRanks = ks => (ks.length > 1 ? ks.slice(0, -1).join(", ") + " and " + ks.at(-1) : ks[0]);

/** How many named passes scripts/voice/qa.mjs requires today, from the shared suite definition. */
export function requiredPasses(mode) {
  if (!MODES.includes(mode)) throw Error("Unknown Voice QA mode: " + mode);
  return requiredTitles(mode).length;
}

function checkStat(name, stat, n) {
  if (!isObject(stat)) return [name + " is missing"];
  const out = [];
  if (stat.n !== n) out.push(`${name} has ${stat.n} samples; the benchmark records ${n}`);
  const bad = RANKS.filter(k => !(Number.isFinite(stat[k]) && stat[k] >= 0 && stat[k] <= TIMEOUT_MS));
  if (bad.length) return [...out, `${name} ${bad.join(", ")} must be 0–${TIMEOUT_MS} ms, the benchmark timeout`];
  if (stat.p50 === 0) out.push(name + " p50 is 0 ms, so the timer did not record");
  for (let i = 1; i < RANKS.length; i++) {
    if (stat[RANKS[i]] < stat[RANKS[i - 1]])
      out.push(`${name} ${RANKS[i]} (${stat[RANKS[i]]} ms) is below ${RANKS[i - 1]} (${stat[RANKS[i - 1]]} ms)`);
  }
  const bySample = new Map();
  for (const k of RANKS) bySample.set(rankIndex(k, n), [...(bySample.get(rankIndex(k, n)) ?? []), k]);
  for (const ks of bySample.values()) {
    if (ks.length < 2 || ks.every(k => stat[k] === stat[ks[0]])) continue;
    out.push(`${name} ${listRanks(ks)} must be equal, but are ${ks.map(k => stat[k]).join(", ")} ms: ` +
      `nearest rank over ${n} sample${n === 1 ? "" : "s"} picks the same sample for them`);
  }
  if (stat.p99_is_max !== (stat.n < 100)) out.push(`${name} p99_is_max must be ${stat.n < 100} for ${stat.n} samples`);
  return out;
}

/** Sanity of the bench latency summary: sample counts, units and ordered, bounded ranks. */
export function checkLatency(latency) {
  if (!isObject(latency)) return ["has no latency summary"];
  const out = [];
  if (latency.unit !== "ms") out.push(`latency unit is ${JSON.stringify(latency.unit)}, not "ms"`);
  if (latency.method !== "nearest rank") out.push(`latency method is ${JSON.stringify(latency.method)}, not "nearest rank"`);
  const nav = isObject(latency.navigation) ? latency.navigation : {};
  const navFields = [...new Set([...NAVIGATION, ...Object.keys(nav)])];
  for (const k of navFields) out.push(...checkStat("navigation." + k, nav[k], PAGES));
  let plays = 0;
  for (const group of ["warm", "not_warm"]) {
    const g = latency[group];
    if (g === null) continue;
    if (!isObject(g)) { out.push(`latency.${group} must be null or a summary`); continue; }
    const n = g.ms?.n;
    if (!Number.isSafeInteger(n) || n < 1) { out.push(`${group}.ms has no sample count`); continue; }
    plays += n;
    for (const k of PLAYBACK) out.push(...checkStat(group + "." + k, g[k], n));
  }
  if (plays !== PLAYS) out.push(`warm and not_warm plays total ${plays}; the benchmark records ${PLAYS}`);
  return out;
}

/** Problems with one parsed receipt, without the per-file prefix. */
export function checkReceipt(r, { head, now, maxAgeMs }) {
  if (!isObject(r)) return ["is not a voice-qa receipt object"];
  if (!MODES.includes(r.mode)) return [`mode is ${JSON.stringify(r.mode)}; expected quick, sweep or bench`];
  const out = [], rerun = "Rerun: " + RERUN[r.mode];
  if (r.local !== true) out.push("is not marked local; scripts/voice/qa.mjs receipts always are");
  if (typeof r.commit !== "string" || !/^[0-9a-f]{40}$/.test(r.commit)) out.push("has no full commit SHA. " + rerun);
  else if (r.commit !== head) out.push(`was made at ${short(r.commit)}, but HEAD is ${short(head)}. ${rerun}`);
  if (r.dirty !== false) out.push((r.dirty === true ? "was made with uncommitted changes. " : "has no clean-tree flag. ") + rerun);
  const started = parseStarted(r.started);
  if (!Number.isFinite(started)) out.push("has no valid start time. " + rerun);
  else if (started > now + SKEW_MS) out.push(`starts in the future (${r.started}); check the clock or the file`);
  else if (now - started > maxAgeMs)
    out.push(`started ${((now - started) / 3_600_000).toFixed(1)} h ago, older than ${maxAgeMs / 3_600_000} h. ${rerun}`);
  const required = requiredPasses(r.mode);
  if (r.required !== required)
    out.push(`covers ${r.required} required passes; scripts/voice/qa.mjs now requires ${required}. ${rerun}`);
  if (!Number.isSafeInteger(r.passed) || r.passed < required)
    out.push(`records passed=${JSON.stringify(r.passed)}; needs a whole number of at least ${required}. ${rerun}`);
  for (const k of UNCHECKED) {
    if (r[k] !== "unchecked")
      out.push(`says ${k} is ${JSON.stringify(r[k])}; a local receipt cannot vouch for that. Keep that evidence separate`);
  }
  if (r.mode === "bench") out.push(...checkLatency(r.latency).map(p => "latency: " + p));
  else if (r.latency !== undefined) out.push("carries latency, which only the bench run records");
  return out;
}

/** Validate read files ({path, text} or {path, error}) against HEAD and the working tree. */
export function gate(files, { head, cleanTree, now = Date.now(), maxAgeHours = MAX_AGE_HOURS }) {
  const problems = [], seen = Object.fromEntries(MODES.map(m => [m, []])), rows = [];
  const maxAgeMs = maxAgeHours * 3_600_000;
  if (!cleanTree) problems.push("The working tree has uncommitted changes, so receipts for HEAD do not describe it. Commit or stash, then rerun Voice QA.");
  let allKnown = true;
  for (const { path, text, error } of files) {
    let r;
    try {
      if (error) throw error;
      r = JSON.parse(text);
    } catch {
      problems.push(`${path}: ${error ? `cannot be read (${error.code || error.message})` : "is not valid JSON"}`);
      allKnown = false;
      continue;
    }
    const label = MODES.includes(r?.mode) ? `${path} (${r.mode})` : path;
    const found = checkReceipt(r, { head, now, maxAgeMs });
    problems.push(...found.map(p => `${label}: ${p}`));
    if (!MODES.includes(r?.mode)) { allKnown = false; continue; }
    seen[r.mode].push(path);
    rows.push({ mode: r.mode, receipt: r });
  }
  for (const m of MODES) {
    if (seen[m].length > 1) problems.push(`${m} appears in ${seen[m].length} receipts (${seen[m].join(", ")}). Pass one each of quick, sweep and bench.`);
    else if (!seen[m].length && allKnown) problems.push(`No ${m} receipt. Run: ${RERUN[m]}`);
  }
  return { ok: !problems.length, problems, summary: summarize(rows, now) };
}

function summarize(rows, now) {
  return rows.sort((a, b) => MODES.indexOf(a.mode) - MODES.indexOf(b.mode)).map(({ mode, receipt: r }) => {
    const age = (Math.max(0, now - parseStarted(r.started)) / 3_600_000).toFixed(1);
    let line = `${mode.padEnd(5)} ${r.passed} passed, ${r.required} required, started ${r.started} (${age} h ago), cached weights ${r.cached_weights_configured ? "on" : "off"}`;
    const l = r.latency;
    if (mode === "bench" && isObject(l)) {
      const p = (s, name) => (Number.isFinite(s?.p50) ? `${name} p50 ${s.p50} / p95 ${s.p95} ms` : null);
      line += "\n      " + [p(l.navigation?.ready, "ready"), p(l.warm?.ms, "warm play"), p(l.not_warm?.ms, "not-warm play")].filter(Boolean).join(", ");
    }
    return line;
  });
}

function readGit() {
  const git = (...args) => execFileSync("git", ["--no-optional-locks", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  return { head: git("rev-parse", "HEAD"), cleanTree: !git("status", "--porcelain") };
}

const USAGE = `Usage: node scripts/voice/gate.mjs <receipt> <receipt> <receipt> [--max-age-hours N]

Checks one quick, one sweep and one bench receipt from scripts/voice/qa.mjs against the
current clean HEAD, today's required passes, freshness (default ${MAX_AGE_HOURS} h) and
benchmark latency sanity. Exit 0 passes, 1 fails, 2 is a usage error.`;

/** CLI body with injectable I/O. Returns the exit code. `write(records)` receives the verdict as
 *  voice-gate score records (the CLI appends them to dist/scores); usage errors write nothing. */
export function main(argv, { git = readGit, read = p => readFileSync(p, "utf8"), now = Date.now(), log = console.log, error = console.error, write } = {}) {
  const paths = [];
  let maxAgeHours = MAX_AGE_HOURS;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") { log(USAGE); return 0; }
    if (a === "--max-age-hours" || a.startsWith("--max-age-hours=")) {
      const v = a.includes("=") ? a.slice(a.indexOf("=") + 1) : argv[++i];
      maxAgeHours = Number(v);
      if (v === undefined || v === "" || !Number.isFinite(maxAgeHours) || maxAgeHours <= 0) {
        error(`--max-age-hours needs a positive number of hours, got ${JSON.stringify(v ?? null)}.\n\n${USAGE}`);
        return 2;
      }
    } else if (a.startsWith("-")) { error(`Unknown option ${a}.\n\n${USAGE}`); return 2; }
    else paths.push(a);
  }
  if (paths.length !== 3) { error(`Expected 3 receipt paths, got ${paths.length}.\n\n${USAGE}`); return 2; }
  let state;
  try { state = git(); } catch (err) {
    error("Voice gate failed: cannot read Git HEAD and status (" + (err.stderr?.toString().trim() || err.message) + ").");
    return 1;
  }
  const files = paths.map(path => { try { return { path, text: read(path) }; } catch (err) { return { path, error: err }; } });
  const result = gate(files, { ...state, now, maxAgeHours });
  if (write) write(fromVoiceGate(result, { git: { commit: state.head, dirty: !state.cleanTree }, at: new Date(now).toISOString() }));
  if (result.ok) {
    log(`Voice gate passed for ${short(state.head)} (clean tree).`);
    for (const line of result.summary) log("  " + line);
  } else {
    error(`Voice gate failed for ${short(state.head)}: ${result.problems.length} problem${result.problems.length === 1 ? "" : "s"}.`);
    for (const p of result.problems) error("  - " + p);
  }
  (result.ok ? log : error)(NOT_CHECKED);
  return result.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2), { write: records => writeGateScores("voice-gate", records, { log: console.log }) });
}
