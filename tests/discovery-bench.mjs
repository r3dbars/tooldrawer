#!/usr/bin/env node
// Discovery benchmark: does find_tool rank the intended tool first?
// Each set is a folder of tests/<set>/<tool id>.json files with ten requests per
// live tool. A set may also hold unsupported.json: requests no tool can do, which
// pass only when search returns no ready tool and an unsupported label.
// The sets and their minimums are in discovery-sets.mjs. docs/search-measurement.md says which
// ones were tuned on.
//
//   npm run bench:discovery -- [--set <name[,name...]> | --all-sets | --holdout] [--verbose | --quiet]   default set: queries
//   --check      exit 1 below the set's minimum
//   --no-scores  do not save score records
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { isMain, readArgs, refuse } from "../scripts/args.mjs";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";
import { searchTools as searchCatalog } from "../src/worker/find-tool-search.js";
import { DISCOVERY_SETS, TRAINING_SETS } from "./discovery-sets.mjs";

const NEGATIVES = "unsupported.json";

function readList(dir, name, folder) {
  let list;
  try {
    list = JSON.parse(readFileSync(new URL(name, dir), "utf8"));
  } catch {
    throw new Error(`${folder}/${name}: cannot read discovery JSON`);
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
    if (seen.has(key)) throw new Error(`${folder}/${name}: duplicate discovery query`);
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
  if (!TRAINING_SETS.includes(folder)) onMiss = undefined; // Aggregate scores only for guards.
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

export function resolveSets(values, available = DISCOVERY_SETS) {
  const hasSet = values.set !== undefined && (!Array.isArray(values.set) || values.set.length > 0);
  const selectors = [
    values["all-sets"] && "--all-sets",
    hasSet && "--set",
    values.holdout && "--holdout",
  ].filter(Boolean);
  if (selectors.length > 1) {
    throw new Error(`Choose only one of --all-sets, --set, or --holdout (got ${selectors.join(" and ")}).`);
  }
  const names = Object.keys(available);
  let folders;
  if (values["all-sets"]) {
    folders = names;
  } else if (hasSet) {
    const rawItems = Array.isArray(values.set) ? values.set : [values.set];
    folders = [];
    for (const raw of rawItems) {
      const parts = String(raw).split(",").map((s) => s.trim());
      if (!parts.length || parts.some((s) => !s)) {
        throw new Error(`Invalid --set list ${JSON.stringify(raw)}. Sets: ${names.join(", ")}`);
      }
      folders.push(...parts);
    }
  } else {
    folders = [values.holdout ? "holdout" : "queries"];
  }
  if (!folders.length) throw new Error(`No discovery sets selected. Sets: ${names.join(", ")}`);
  const seen = new Set();
  for (const folder of folders) {
    if (!Object.hasOwn(available, folder)) throw new Error(`Unknown set ${folder}. Sets: ${names.join(", ")}`);
    if (seen.has(folder)) throw new Error(`Duplicate set ${folder}.`);
    seen.add(folder);
  }
  return folders;
}

export function assertUnsealed(folders, env = process.env) {
  const sealed = String(env.LOOP_FIX_SEALED ?? "")
    .split(",")
    .map((s) => s.trim().replace(/^\.\//, ""))
    .filter(Boolean);
  if (!sealed.length) return;
  const blocked = folders.some((folder) => {
    const dir = `tests/${folder}`;
    return sealed.some((p) => {
      const norm = p.replace(/\/+$/, "");
      return norm === "tests" || norm === dir || p.startsWith(`${dir}/`) || norm === folder;
    });
  });
  if (blocked) {
    throw new Error("Refused: sealed discovery sets cannot run while LOOP_FIX_SEALED is set.");
  }
}

export function checkThresholds(results, available = DISCOVERY_SETS) {
  const failures = [];
  for (const { folder, result } of results) {
    if (!Object.hasOwn(available, folder)) {
      throw new Error(`Unknown set ${folder}. Sets: ${Object.keys(available).join(", ")}`);
    }
    const min = available[folder];
    const { top1, top3, total } = result.combined;
    if (!total || top1 / total < min.top1 || top3 / total < min.top3) {
      failures.push(`Expected at least ${100 * min.top1}% first-choice matches and ${100 * min.top3}% in the first three for tests/${folder}.`);
    }
  }
  return failures;
}

async function main() {
  const values = readArgs("bench:discovery", import.meta, {
    check: { type: "boolean" }, holdout: { type: "boolean" }, set: { type: "string", multiple: true },
    "all-sets": { type: "boolean" },
    verbose: { type: "boolean" }, scores: { type: "boolean" }, "no-scores": { type: "boolean" }, quiet: { type: "boolean" },
  });
  if (values.set?.some((v) => v === "")) {
    refuse("--set is empty. Give it a value or leave it out.", import.meta);
  }
  const folders = resolveSets(values);
  assertUnsealed(folders);
  for (const folder of folders) {
    if (!existsSync(new URL(`./${folder}/`, import.meta.url))) throw new Error(`Missing tests/${folder}`);
  }
  // Load score writers and snapshot git state before scoring so contracts.mjs captures RUN_START.head
  // and mid-run dirty edits cannot produce clean score records.
  const scoreWriters = values["no-scores"]
    ? null
    : {
        fromDiscovery: (await import("../scripts/loop/collect.mjs")).fromDiscovery,
        writeGateScores: (await import("../scripts/loop/gate-scores.mjs")).writeGateScores,
        readGitState: (await import("../scripts/loop/contracts.mjs")).readGitState,
      };
  const gitBefore = scoreWriters ? scoreWriters.readGitState(process.cwd()) : null;
  const results = [];
  for (const folder of folders) {
    const misses = new Map();
    const result = scoreSet(folder, {
      onMiss: values.verbose && (({ expected, got, query, top3 }) => {
        if (!misses.has(expected)) misses.set(expected, []);
        misses.get(expected).push(`  ${top3 ? "top-1" : "top-1 and top-3"} miss: expected ${expected}, got [${got.join(", ")}] for ${JSON.stringify(query)}`);
      }),
    });
    results.push({ folder, result });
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
  }
  if (scoreWriters) {
    // Score records for agent loops (docs/agent-loop.md). Written by default (--scores is kept for
    // older callers) and before the threshold check, so a failing run is recorded too.
    const gitAfter = scoreWriters.readGitState(process.cwd());
    const git = { commit: gitAfter.commit, dirty: gitBefore.dirty || gitAfter.dirty };
    const at = new Date().toISOString();
    const records = results.flatMap(({ folder, result }) => scoreWriters.fromDiscovery(result, { git, at, thresholds: DISCOVERY_SETS[folder] }));
    console.log(`Scores: ${scoreWriters.writeGateScores("discovery", records).files.join(", ") || "already stored"}`);
  }
  if (values.check) {
    const failures = checkThresholds(results);
    if (failures.length) throw new Error(failures.join(" "));
  }
}

if (isMain(import.meta)) {
  try {
    await main();
  } catch (error) {
    console.error(`Discovery benchmark failed: ${error.message}`);
    process.exitCode = 1;
  }
}
