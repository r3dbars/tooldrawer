// Measured run-to-run noise for every score key (docs/agent-loop.md, "Noise").
//
// `npm run score -- noise build` reads the durable store and dist/scores, finds keys with at least
// MIN_REPEATS non-null values at one clean commit, and writes NOISE_FILE: per scoreKey(), the
// median, robust sigma, relative sigma, n, commit, date and host. `score compare` reads it when a
// side has fewer than two records. The table holds labels and numbers only.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ENDPOINTS } from "../bench/mcp-perf-server.mjs";
import { scoreKey, validateScore, SCORES_DIR } from "./contracts.mjs";

export const NOISE_FILE = fileURLToPath(new URL("./noise.json", import.meta.url));
export const MIN_REPEATS = 5;
// Back-to-back repeats share one machine state, so for timings they understate how far a single
// run at another time may land. A timing entry also records the spread of per-commit medians
// across at least MIN_SESSIONS stored commits ("sessions").
export const MIN_SESSIONS = 3;
// The tolerance compare allows for noise alone: SPREAD_K robust sigmas of the difference of two
// draws, K * sqrt(sigma_base^2 + sigma_head^2). Both sides from one table entry: K * sqrt(2) * sigma.
export const SPREAD_K = 3;

export function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// Robust standard deviation, or null with fewer than two values: 1.4826 x the median absolute
// deviation from the median. Compare uses it on in-commit repeats, where a minority of wild
// values should not widen the tolerance.
export function robustSigma(xs) {
  if (xs.length < 2) return null;
  const m = median(xs);
  return 1.4826 * median(xs.map(x => Math.abs(x - m)));
}

// The sigma stored in the noise table. The robust sigma, except when more than half the repeats
// tie: then the MAD is 0 although the rest moved, and 1.2533 x the mean absolute deviation from
// the median is used instead. So only a metric that never varied in n repeats is stored as 0.
export function noiseSigma(xs) {
  const mad = robustSigma(xs);
  if (mad === null || mad > 0) return mad;
  const m = median(xs);
  return 1.2533 * xs.reduce((a, x) => a + Math.abs(x - m), 0) / xs.length;
}

// Spread of a set of repeats as a table entry.
export function summarize(values) {
  const med = median(values), sigma = noiseSigma(values);
  return { n: values.length, median: med, sigma, rel_sigma: sigma === null ? null : med ? sigma / Math.abs(med) : sigma === 0 ? 0 : null,
    min: Math.min(...values), max: Math.max(...values), exact: values.every(v => v === values[0]) };
}

const round = v => v === null || !Number.isFinite(v) ? v : Number(v.toPrecision(6));

// Relative spread between sessions: 1.2533 x the mean absolute log ratio of each commit's median
// to the median of those medians. Sessions are few, and a slow one is exactly the wobble to cover,
// so a mean (not a median) of deviations is used. Null with fewer than MIN_SESSIONS commits.
// Commits may also differ in code, so this errs wide: it never narrows a tolerance.
export function sessionSpread(medians) {
  const xs = medians.filter(v => Number.isFinite(v) && v > 0);
  if (xs.length < MIN_SESSIONS) return null;
  const c = median(xs);
  return 1.2533 * xs.reduce((a, v) => a + Math.abs(Math.log(v / c)), 0) / xs.length;
}

// Only timings that vary within a commit get the session term. A metric that never varied in its
// repeats is deterministic: a different value at another commit is a real change, not drift.
export const drifts = e => e.unit === "ms" && !e.exact;

// The QA reporter writes numeric skipped counts and durations even when no test ran.
// Filter that tool's whole group for this run only, before selecting a commit or counting repeats.
export function withoutSkippedQa(records) {
  const group = r => JSON.stringify([r.commit, r.dirty, r.check, r.tool, r.env.host ?? r.env.os, r.at, r.run_id]);
  const skipped = new Set(records.filter(r => r.check.startsWith("qa.") && r.metric === "passed" && r.value === null).map(group));
  return skipped.size ? records.filter(r => !r.check.startsWith("qa.") || !skipped.has(group(r))) : records;
}

// From score records, one entry per scoreKey: the newest clean commit with at least `min`
// non-null values for that key. Repeats at different commits are never pooled; for drifting
// timings, per-commit medians across all stored commits give session_rel_sigma.
export function buildEntries(records, { min = MIN_REPEATS } = {}) {
  records = withoutSkippedQa(records);
  const groups = new Map();
  for (const r of records) {
    if (r.dirty || r.value === null) continue;
    const key = scoreKey(r), id = key + "@" + r.commit;
    let g = groups.get(id);
    if (!g) groups.set(id, g = { key, commit: r.commit, records: [] });
    g.records.push(r);
  }
  const best = new Map();
  for (const g of groups.values()) {
    if (g.records.length < min) continue;
    g.at = g.records.reduce((a, r) => (r.at > a ? r.at : a), "");
    const have = best.get(g.key);
    if (!have || g.at > have.at || (g.at === have.at && g.records.length > have.records.length)) best.set(g.key, g);
  }
  const perKey = new Map();
  for (const g of groups.values()) perKey.set(g.key, [...(perKey.get(g.key) ?? []), median(g.records.map(x => x.value))]);
  const entries = {};
  for (const [key, g] of [...best].sort(([a], [b]) => a.localeCompare(b))) {
    const r = g.records[0], s = summarize(g.records.map(x => x.value));
    const e = { check: r.check, tool: r.tool ?? null, metric: r.metric, host: r.env.host ?? r.env.os, unit: r.unit, better: r.better,
      n: s.n, median: round(s.median), sigma: round(s.sigma), rel_sigma: round(s.rel_sigma), min: round(s.min), max: round(s.max),
      ...(s.exact && { exact: true }), commit: g.commit.slice(0, 10), date: g.at.slice(0, 10) };
    const meds = perKey.get(key), spread = drifts(e) ? sessionSpread(meds) : null;
    if (spread !== null) Object.assign(e, { sessions: meds.length, session_rel_sigma: round(spread) });
    entries[key] = e;
  }
  return entries;
}

const readJsonl = file => readFileSync(file, "utf8").split("\n").filter(Boolean).map(line => validateScore(JSON.parse(line)));
const jsonlIn = dir => existsSync(dir) ? readdirSync(dir).filter(f => /^[0-9a-f]{7,40}\.jsonl$/.test(f)).map(f => join(dir, f)) : [];

// Every clean record in the given folders, deduplicated by line.
export function readAll(dirs) {
  const seen = new Set(), out = [];
  for (const file of dirs.flatMap(jsonlIn)) for (const r of readJsonl(file)) {
    const k = JSON.stringify(r);
    if (!seen.has(k)) { seen.add(k); out.push(r); }
  }
  return out;
}

export function emptyTable() { return { v: 1, min_repeats: MIN_REPEATS, entries: {} }; }

// The file stores what the key does not already say; loading adds check, tool, metric and host
// back from the key (check|tool|metric|host, "-" for no tool).
const fromKey = key => { const [check, tool, metric, host] = key.split("|"); return { check, tool: tool === "-" ? null : tool, metric, host }; };

// Persist a stable edition label while keeping historical score keys intact in memory.
const directoryPrefix = "server." + ENDPOINTS[1].slice(1).replaceAll("/", "-") + ".";
const storedPrefix = "server.directory.";
const endpointKey = (key, from, to) => key.startsWith("mcp-perf|") ? key.replace("|" + from, "|" + to) : key;

export const storedKey = key => endpointKey(key, directoryPrefix, storedPrefix);
export const runtimeKey = key => endpointKey(key, storedPrefix, directoryPrefix);

export function loadNoise(file = NOISE_FILE) {
  if (!file || !existsSync(file)) return emptyTable();
  const t = JSON.parse(readFileSync(file, "utf8"));
  if (t?.v !== 1 || !t.entries || typeof t.entries !== "object") throw Error(`Invalid noise table ${file}`);
  t.entries = Object.fromEntries(Object.entries(t.entries).map(([key, e]) => {
    const k = runtimeKey(key);
    return [k, { ...e, ...fromKey(k) }];
  }));
  return t;
}

// New measurements replace old ones key by key; keys with no new evidence stay, unless fresh.
export function mergeTable(old, entries, { fresh = false } = {}) {
  const merged = { ...(fresh ? {} : old.entries) };
  let added = 0, replaced = 0;
  for (const [k, e] of Object.entries(entries)) {
    const prev = merged[k];
    if (prev && prev.commit === e.commit && prev.n === e.n && prev.date === e.date) continue;
    if (prev && prev.date > e.date) continue;
    prev ? replaced++ : added++;
    merged[k] = e;
  }
  const sorted = Object.fromEntries(Object.entries(merged).sort(([a], [b]) => a.localeCompare(b)));
  return { table: { v: 1, min_repeats: MIN_REPEATS, entries: sorted }, added, replaced, kept: Object.keys(sorted).length - added - replaced };
}

// One entry per line keeps the committed file reviewable and diffs small.
export function formatTable(t) {
  const stored = e => { const { check, tool, metric, host, ...rest } = e; return rest; };
  const lines = Object.entries(t.entries).map(([k, e]) => "    " + JSON.stringify(storedKey(k)) + ": " + JSON.stringify(stored(e)));
  return `{\n  "v": ${t.v},\n  "min_repeats": ${t.min_repeats},\n  "entries": {\n${lines.join(",\n")}\n  }\n}\n`;
}

export function writeNoise(t, file = NOISE_FILE) { writeFileSync(file, formatTable(t)); }

const sameMeasure = (e, m) => e.check === m.check && (e.tool ?? null) === (m.tool ?? null) && e.metric === m.metric;

// The stored sigma for a score group { key, check, tool, metric, median } with fewer than two
// repeats. The exact key first; else the same check, tool and metric on another host, scaled by
// its relative sigma (timings differ between machines, their relative spread less so).
//
// A single record is one draw at some other time, so for a drifting timing the sigma is the larger
// of the repeats' sigma and session_rel_sigma x the group's own value.
export function storedSigma(table, g) {
  if (!table) return null;
  const min = table.min_repeats ?? MIN_REPEATS;
  let key = g.key, x = table.entries[g.key], scaled = false;
  if (!(x && x.n >= min)) {
    const other = Object.entries(table.entries).find(([, e]) => sameMeasure(e, g) && e.n >= min);
    if (!other) return null;
    [key, x] = other;
    scaled = true;
  }
  const value = g.median === null || g.median === undefined ? null : Math.abs(g.median);
  let sigma = scaled && x.rel_sigma !== null && value !== null ? x.rel_sigma * value : x.sigma;
  const session = x.session_rel_sigma != null && value !== null ? x.session_rel_sigma * value : null;
  const from = session !== null && session > sigma ? "sessions" : "repeats";
  if (from === "sessions") sigma = session;
  return { sigma, n: x.n, key, scaled, from, exact: !!x.exact };
}

// Default places to look for repeats.
export function sources({ dist = SCORES_DIR, store } = {}) { return [dist, store].filter(Boolean); }
