// Held-out paraphrases for hosted find_tool. Kept next to the scale runner so
// a ranking change cannot quietly overfit the synthetic eval list or the 61
// historical negatives. Queries are scored only when their target is live.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SYNTHETIC_TOOLS } from "../../tests/fixtures/scale-catalog.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const SEALED_QUERIES_PATH = join(HERE, "sealed-queries.json");
const REPO_ROOT = join(HERE, "../..");

const DISCOVERY_FOLDERS = [
  "queries", "holdout", "holdout-v2", "holdout-v3",
  "adversarial", "adversarial-v2", "adversarial-dev",
  "dev-2", "dev-3", "dev-4", "dev-5", "dev-6", "dev-7", "dev-8", "dev-9", "dev-10",
];

export function normalizeSealedQuery(query) {
  return String(query ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

export function loadSealedQueries(path = SEALED_QUERIES_PATH) {
  const data = JSON.parse(readFileSync(path, "utf8"));
  const unsupported = [...(data.unsupported ?? [])].map((query) => String(query));
  const newTools = [...(data.newTools ?? [])].map((row) => ({
    id: String(row.id),
    query: String(row.query),
  }));
  if (!unsupported.length || !newTools.length) {
    throw new Error("sealed-queries.json needs unsupported and newTools entries.");
  }
  return { note: data.note ?? "", unsupported, newTools };
}

function addJsonQueries(into, file) {
  const raw = JSON.parse(readFileSync(file, "utf8"));
  const list = Array.isArray(raw) ? raw : raw.queries;
  if (!Array.isArray(list)) return;
  for (const item of list) {
    const query = typeof item === "string" ? item
      : Array.isArray(item) ? item.find((v) => typeof v === "string" && v.includes(" "))
      : item?.query;
    if (query) into.add(normalizeSealedQuery(query));
  }
}

export function collectKnownQuerySet(repoRoot = REPO_ROOT) {
  const known = new Set();
  for (const tool of SYNTHETIC_TOOLS) {
    for (const query of tool.evalQueries) known.add(normalizeSealedQuery(query));
    for (const query of tool.trainQueries) known.add(normalizeSealedQuery(query));
    known.add(normalizeSealedQuery(tool.example));
  }
  for (const folder of DISCOVERY_FOLDERS) {
    const dir = join(repoRoot, "tests", folder);
    let files = [];
    try {
      files = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of files) {
      if (!name.endsWith(".json")) continue;
      addJsonQueries(known, join(dir, name));
    }
  }
  for (const rel of ["tests/fixtures/search-phrases.json", "tests/fixtures/sealed-queries.json"]) {
    addJsonQueries(known, join(repoRoot, rel));
  }
  return known;
}

export function sealedOverlap(sealed = loadSealedQueries(), known = collectKnownQuerySet()) {
  const queries = [
    ...sealed.unsupported.map((query) => ({ kind: "unsupported", id: null, query })),
    ...sealed.newTools.map((row) => ({ kind: "new-tool", id: row.id, query: row.query })),
  ];
  return queries.filter((row) => known.has(normalizeSealedQuery(row.query)));
}

export function scoreSealedSearch(searchTools, liveIds) {
  const live = liveIds instanceof Set ? liveIds : new Set(liveIds);
  const { unsupported, newTools } = loadSealedQueries();
  let rejected = 0;
  const sampleFalsePositives = [];
  const boundaryId = (result) => result.boundary?.id || (typeof result.boundary === "string" ? result.boundary : null);
  for (const query of unsupported) {
    const result = searchTools(query);
    if (boundaryId(result) && result.liveMatches.length === 0) rejected++;
    else if (sampleFalsePositives.length < 8) {
      sampleFalsePositives.push({ query, got: result.liveMatches.slice(0, 3).map((t) => t.id), boundary: boundaryId(result) });
    }
  }
  const pairs = newTools.filter((row) => live.has(row.id)).map((row) => ({ id: row.id, query: row.query }));
  let top1 = 0;
  let staleBoundaryBlocked = 0;
  const sampleMisses = [];
  for (const { id, query } of pairs) {
    const result = searchTools(query);
    const ranked = result.liveMatches.map((t) => t.id);
    const named = boundaryId(result);
    if (ranked[0] === id) top1++;
    if (named && named !== "no-tool" && ranked.length === 0) staleBoundaryBlocked++;
    if (ranked[0] !== id && sampleMisses.length < 8) {
      sampleMisses.push({ expected: id, got: ranked.slice(0, 3), boundary: named, query });
    }
  }
  return {
    unsupported: {
      total: unsupported.length,
      rejectedCorrectly: rejected,
      falsePositives: unsupported.length - rejected,
      rejectionRate: unsupported.length ? Number((rejected / unsupported.length).toFixed(4)) : 1,
      sampleFalsePositives,
    },
    newTools: {
      total: pairs.length,
      top1,
      top1Rate: pairs.length ? Number((top1 / pairs.length).toFixed(4)) : 1,
      staleBoundaryBlocked,
      staleBoundaryBlockRate: pairs.length ? Number((staleBoundaryBlocked / pairs.length).toFixed(4)) : 0,
      sampleMisses,
    },
  };
}
