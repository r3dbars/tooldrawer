// A daily run is one explicit invocation. Earlier days remain immutable, including
// rejections. Only prior matches travel with a snapshot for standalone replay.
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { TENSOR_SUFFIX } from "./bundle.mjs";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const HASH = /^[a-f0-9]{64}$/;
const SOURCE = /^(?:(?:hf|gh):[\w-][\w.-]*\/[\w-][\w.-]*|paper:\d{4}\.\d{4,5})$/;
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const existingDay = () => Error("This day already exists. Replay raw-sample.json with --fixture and a fresh --out.");

export function captureDay(timestamp) {
  if (typeof timestamp !== "string" || !/^\d{4}-\d{2}-\d{2}T.*Z$/.test(timestamp) ||
      !Number.isFinite(Date.parse(timestamp)) || new Date(timestamp).toISOString().slice(0, 10) !== timestamp.slice(0, 10)) {
    throw Error("Daily discovery requires a valid UTC capturedAt timestamp.");
  }
  return timestamp.slice(0, 10);
}

export function readExclusions(file) {
  const excluded = new Set();
  if (!file) return excluded;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const id = line.trim().toLowerCase();
    if (!id || id.startsWith("#")) continue;
    const key = id.includes(":") ? id : "hf:" + id;
    if (!SOURCE.test(key) && !/^job:[a-z0-9-]+$/.test(key)) throw Error("Invalid exclusion. Use owner/model, gh:owner/repo, paper:id or job:category.");
    excluded.add(key);
  }
  return excluded;
}

export function readHistory(root, day) {
  const history = new Map();
  for (const date of readdirSync(root).filter(name => DAY.test(name)).sort()) {
    if (date === day) throw existingDay();
    if (date > day) throw Error("Cannot insert an older day into discovery history.");
    const dir = join(root, date);
    const file = join(dir, "queue.json");
    try {
      if (!lstatSync(dir).isDirectory() || !lstatSync(file).isFile()) throw Error();
      const saved = JSON.parse(readFileSync(file, "utf8"));
      if (saved.version !== 1 || saved.day !== date || !Array.isArray(saved.seen) ||
          saved.seen.length !== saved.count || saved.checksum !== digest(saved.seen)) throw Error();
      for (const row of saved.seen) {
        if (!SOURCE.test(row.key) || !HASH.test(row.signature) || row.day !== date) throw Error();
        history.set(row.key, row);
      }
    } catch {
      throw Error("Incomplete or invalid discovery history for " + date + ". Restore its queue before retrying.");
    }
  }
  return history;
}

// Content identity needs a published digest for every selected graph and tensor.
// File sizes, model names, common base models and shared papers are insufficient.
function graphDigest(c) {
  if (c.bytes.format !== "onnx" || !c.bytes.known || c.bytes.gaps?.length) return null;
  const parts = c.bytes.selectedFiles.filter(f => /\.onnx$/i.test(f.file) || TENSOR_SUFFIX.test(f.file));
  if (!parts.length || parts.some(f => !HASH.test(f.sha256))) return null;
  return digest(parts.map(f => f.sha256).sort());
}

function observation(c, day) {
  if (!SOURCE.test(c.key)) throw Error("Invalid source identity in discovery sample.");
  const { revision, verdict, jobCategory, license, bytes, decision, feasibility, overlap } = c;
  // Do not resurface a model on a popularity change, search reorder or a new day.
  const files = bytes.selectedFiles.map(f => [f.file, f.bytes, f.sha256]).sort();
  const signature = digest([revision, verdict, jobCategory, license, files, bytes.format,
    bytes.gaps, decision.pipeline, decision.reasons, feasibility.tier, overlap.status]);
  return { key: c.key, day, revision, signature, graphs: graphDigest(c), verdict, blocked: license.status === "blocked" };
}

export function dailyContext(evaluated, history, excluded, topN, inventory) {
  const rows = [...evaluated.shortlist, ...evaluated.rejected];
  const keys = new Set(rows.flatMap(c => [c.key, "job:" + c.jobCategory]));
  const graphs = new Set(rows.map(graphDigest).filter(Boolean));
  return {
    version: 1, topN, inventory: digest([inventory.live, inventory.retired, inventory.pinnedModels]),
    previous: [...history.values()].filter(row => keys.has(row.key) || graphs.has(row.graphs)),
    excluded: [...excluded].filter(key => keys.has(key)).sort(),
  };
}

function queueItem(c) {
  return {
    key: c.key, id: c.id, jobCategory: c.jobCategory, job: c.job, input: c.jobSpec.input, check: c.jobSpec.check,
    change: c.discovery.change, verdict: c.verdict, revision: c.revision, sources: c.links,
    score: c.score, signals: c.signals, overlap: c.overlap.status, licenseStatus: c.license.status,
    weightLabel: c.license.label, codeLabel: c.license.codeLabel, rights: c.license.rights,
    notices: c.license.notices, format: c.bytes.format, selectedBytes: c.bytes.totalBytes,
    modelBytes: c.bytes.modelBytes, supportBytes: c.bytes.supportBytes, needsMirror: c.bytes.needsMirror ?? null,
    selectedFiles: c.bytes.selectedFiles, feasibility: c.feasibility.tier, decision: c.decision,
    alternatives: [],
  };
}

export function buildQueue(evaluated, context, topN, inventory) {
  if (context.version !== 1 || context.inventory !== digest([inventory.live, inventory.retired, inventory.pinnedModels])) {
    throw Error("Discovery snapshot version or tool inventory changed. Use the original checkout to replay it.");
  }
  const day = captureDay(evaluated.capturedAt);
  const previous = new Map(context.previous.map(row => [row.key, row]));
  // Preserve the original key across days. A later alias cannot displace it,
  // but an explicit restriction on any copy must prevent a clean handoff.
  const byGraphs = new Map();
  function remember(row) {
    if (row.graphs && (row.blocked || !byGraphs.has(row.graphs))) byGraphs.set(row.graphs, row.key);
  }
  for (const row of context.previous) remember(row);
  const excluded = new Set(context.excluded);
  const seen = [];
  const stats = { new: 0, updated: 0, unchanged: 0, duplicate: 0, excluded: 0 };
  const jobs = new Map();
  const top = [];
  // A restrictive mirror should never lose to a higher-scoring copy.
  const ordered = [...evaluated.rejected, ...evaluated.shortlist.filter(c => c.verdict === "candidate"),
    ...evaluated.shortlist.filter(c => c.verdict === "review")];
  for (const c of ordered) {
    const row = observation(c, day);
    const prior = previous.get(row.key);
    remember(row);
    const owner = row.graphs && byGraphs.get(row.graphs);
    const duplicateOf = owner && owner !== row.key ? owner : null;
    const change = excluded.has(row.key) || excluded.has("job:" + c.jobCategory) ? "excluded"
      : prior ? (prior.signature === row.signature ? "unchanged" : "updated")
      : duplicateOf ? "duplicate" : "new";
    c.discovery = { change, previousDay: prior?.day ?? null, duplicateOf };
    stats[change]++;
    seen.push(row);
    if (duplicateOf || c.verdict === "rejected" || (change !== "new" && change !== "updated")) continue;
    const lead = jobs.get(c.jobCategory);
    if (lead) lead.alternatives.push(c.key);
    else {
      jobs.set(c.jobCategory, queueItem(c));
      if (c.verdict === "candidate" && top.length < topN) top.push(c);
    }
  }
  evaluated.top = top;
  evaluated.stats.topCount = top.length;
  evaluated.daily = { day, ...stats, jobs: jobs.size };
  return { version: 1, day, stats, items: [...jobs.values()], count: seen.length, seen, checksum: digest(seen) };
}
