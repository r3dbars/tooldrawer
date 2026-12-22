#!/usr/bin/env node
// Discovery benchmark: does find_tool rank the intended tool first?
// Each set is a folder of tests/<set>/<tool id>.json files with ten requests per
// live tool. A set may also hold unsupported.json: requests no tool can do, which
// pass only when search returns no ready tool and an unsupported label.
// See docs/search-measurement.md for the sets and which ones were tuned on.
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";
import { searchTools as searchCatalog } from "../src/worker/find-tool-search.js";

// Minimum first-choice and top-three rates per set, checked by --check. Each
// floor sits at or just under the score measured when the set was added, so a
// drop shows up. Which sets were seen during tuning is in docs/search-measurement.md.
export const DISCOVERY_SETS = {
  queries: { top1: 0.98, top3: 0.99 },
  holdout: { top1: 0.98, top3: 0.99 },
  "adversarial-dev": { top1: 0.98, top3: 0.99 },
  "dev-2": { top1: 0.98, top3: 0.99, minPerTool: 5 },
  "dev-3": { top1: 0.97, top3: 0.98, minPerTool: 5 },
  "holdout-v2": { top1: 0.98, top3: 0.99 },
  adversarial: { top1: 0.98, top3: 0.99 },
  // The second sealed round. Exact duplicates of training phrases dropped, so 5 to 10 per tool.
  "holdout-v3": { top1: 0.96, top3: 0.98, minPerTool: 5 },
  "adversarial-v2": { top1: 0.95, top3: 0.97, minPerTool: 5 },
  // Plain requests written between rounds two and three, scored once, then trained on.
  "dev-4": { top1: 0.98, top3: 0.99 },
  // Plain (dev-5) and agent-style (dev-6) requests, scored once, then trained on.
  "dev-5": { top1: 0.95, top3: 0.97, minPerTool: 5 },
  "dev-6": { top1: 0.95, top3: 0.97, minPerTool: 5 },
  // Plain requests written as different people, near duplicates of other sets dropped.
  "dev-7": { top1: 0.98, top3: 0.99 },
  "dev-8": { top1: 0.98, top3: 0.99 },
  "dev-9": { top1: 0.98, top3: 0.99 },
  // Jobs the five tools took over when others were retired (subtitles, audiobooks), plus
  // short, misspelled and indirect requests. Written for training, never an independent score.
  "dev-10": { top1: 0.98, top3: 0.99 },
};

const NEGATIVES = "unsupported.json";

function readList(dir, name, folder) {
  let list;
  try {
    list = JSON.parse(readFileSync(new URL(name, dir), "utf8"));
  } catch (error) {
    throw new Error(`${folder}/${name}: ${error.message}`);
  }
  if (!Array.isArray(list) || list.some((query) => typeof query !== "string" || !query.trim())) {
    throw new Error(`${folder}/${name}: expected an array of nonempty strings`);
  }
  return list;
}

export function loadFixtures(folder, { minPerTool = 10 } = DISCOVERY_SETS[folder] ?? {}) {
  const dir = new URL(`./${folder}/`, import.meta.url);
  const files = new Set(readdirSync(dir).filter((name) => name.endsWith(".json")));
  const fixtures = new Map();
  const seen = new Set();
  const unique = (name, query) => {
    const key = query.trim().toLowerCase().replace(/\s+/g, " ");
    if (seen.has(key)) throw new Error(`${folder}/${name}: duplicate discovery query ${JSON.stringify(query)}`);
    seen.add(key);
  };
  for (const { id, status } of TOOLS_CATALOG) {
    if (status !== "live") continue;
    const name = `${id}.json`;
    if (!files.delete(name)) throw new Error(`Missing tests/${folder}/${name}`);
    const queries = readList(dir, name, folder);
    if (queries.length > 10 || queries.length < minPerTool) {
      throw new Error(`${folder}/${name}: expected an array of ${minPerTool === 10 ? 10 : `${minPerTool} to 10`} nonempty strings`);
    }
    for (const query of queries) unique(name, query);
    fixtures.set(id, queries);
  }
  let negatives = [];
  if (files.delete(NEGATIVES)) {
    negatives = readList(dir, NEGATIVES, folder);
    for (const query of negatives) unique(NEGATIVES, query);
  }
  if (files.size) throw new Error(`Unexpected fixtures in tests/${folder}: ${[...files].join(", ")}`);
  if (!fixtures.size) throw new Error("No live tools in catalog");
  return { fixtures, negatives };
}

/** Scores one set. Returns per tool hits, unsupported hits and combined totals. */
export function scoreSet(folder, { onMiss } = {}) {
  const { fixtures, negatives } = loadFixtures(folder);
  const combined = { top1: 0, top3: 0, total: 0 };
  const tools = [];
  for (const [id, queries] of fixtures) {
    const hits = { top1: 0, top3: 0, total: queries.length };
    for (const query of queries) {
      const result = searchCatalog(query);
      const best = result.liveMatches.slice(0, 3).map((tool) => tool.id);
      if (best[0] === id) hits.top1++;
      if (best.includes(id)) hits.top3++;
      if (best[0] !== id) onMiss?.({ expected: id, got: result.boundary ? [`unsupported:${result.boundary.id}`] : best, query, top3: best.includes(id) });
    }
    tools.push({ id, ...hits });
    combined.top1 += hits.top1;
    combined.top3 += hits.top3;
    combined.total += hits.total;
  }
  let unsupported = null;
  if (negatives.length) {
    // An unsupported request counts as one hit for both rates: nothing ready, and an honest label.
    unsupported = { top1: 0, top3: 0, total: negatives.length };
    for (const query of negatives) {
      const result = searchCatalog(query);
      if (result.boundary && !result.liveMatches.length) unsupported.top1 = ++unsupported.top3;
      else onMiss?.({ expected: "unsupported", got: result.liveMatches.slice(0, 3).map((tool) => tool.id), query, top3: false });
    }
    combined.top1 += unsupported.top1;
    combined.top3 += unsupported.top3;
    combined.total += unsupported.total;
  }
  return { folder, tools, unsupported, combined };
}

function report(label, { top1, top3, total }) {
  const rate = (hits) => `${hits}/${total} (${(100 * hits / total).toFixed(1)}%)`;
  console.log(`${label.padEnd(20)} top-1 ${rate(top1).padEnd(16)} top-3 ${rate(top3)}`);
}

async function main() {
  const { values } = parseArgs({
    options: {
      check: { type: "boolean" }, holdout: { type: "boolean" }, set: { type: "string" },
      verbose: { type: "boolean" }, scores: { type: "boolean" }, "no-scores": { type: "boolean" }, quiet: { type: "boolean" },
    },
  });
  const folder = values.set ?? (values.holdout ? "holdout" : "queries");
  if (!DISCOVERY_SETS[folder]) throw new Error(`Unknown set ${folder}. Sets: ${Object.keys(DISCOVERY_SETS).join(", ")}`);
  if (!existsSync(new URL(`./${folder}/`, import.meta.url))) throw new Error(`Missing tests/${folder}`);
  const misses = new Map();
  const result = scoreSet(folder, {
    onMiss: values.verbose && (({ expected, got, query, top3 }) => {
      if (!misses.has(expected)) misses.set(expected, []);
      misses.get(expected).push(`  ${top3 ? "top-1" : "top-1 and top-3"} miss: expected ${expected}, got [${got.join(", ")}] for ${JSON.stringify(query)}`);
    }),
  });
  console.log(`Discovery benchmark (tests/${folder})`);
  for (const hits of result.tools) {
    if (!values.quiet) report(hits.id, hits);
    for (const line of misses.get(hits.id) ?? []) console.log(line);
  }
  if (result.unsupported) {
    report("unsupported", result.unsupported);
    for (const line of misses.get("unsupported") ?? []) console.log(line);
  }
  report("Combined", result.combined);
  if (!values["no-scores"]) {
    // Score records for agent loops (docs/agent-loop.md). Written by default (--scores is kept for
    // older callers) and before the threshold check, so a failing run is recorded too.
    const { fromDiscovery } = await import("../scripts/loop/collect.mjs");
    const { writeGateScores } = await import("../scripts/loop/gate-scores.mjs");
    const records = fromDiscovery(result, { thresholds: DISCOVERY_SETS[folder] });
    console.log(`Scores: ${writeGateScores("discovery", records).files.join(", ") || "already stored"}`);
  }
  const min = DISCOVERY_SETS[folder];
  const { top1, top3, total } = result.combined;
  if (values.check && (top1 / total < min.top1 || top3 / total < min.top3)) {
    throw new Error(`Expected at least ${100 * min.top1}% first-choice matches and ${100 * min.top3}% in the first three for tests/${folder}.`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    console.error(`Discovery benchmark failed: ${error.message}`);
    process.exitCode = 1;
  }
}
