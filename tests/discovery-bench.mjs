#!/usr/bin/env node
import { readdirSync, readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { searchCatalog, TOOLS_CATALOG } from "../src/worker/catalog.js";

function loadFixtures(folder) {
  const dir = new URL(`./${folder}/`, import.meta.url);
  const files = new Set(readdirSync(dir).filter((name) => name.endsWith(".json")));
  const fixtures = new Map();
  const seen = new Set();
  for (const { id, status } of TOOLS_CATALOG) {
    if (status !== "live") continue;
    const name = `${id}.json`;
    if (!files.delete(name)) throw new Error(`Missing tests/${folder}/${name}`);
    let queries;
    try {
      queries = JSON.parse(readFileSync(new URL(name, dir), "utf8"));
    } catch (error) {
      throw new Error(`${name}: ${error.message}`);
    }
    if (!Array.isArray(queries) || queries.length !== 10 ||
        queries.some((query) => typeof query !== "string" || !query.trim())) {
      throw new Error(`${name}: expected an array of 10 nonempty strings`);
    }
    for (const query of queries) {
      const key = query.trim().toLowerCase().replace(/\s+/g, " ");
      if (seen.has(key)) throw new Error(`${name}: duplicate discovery query`);
      seen.add(key);
    }
    fixtures.set(id, queries);
  }
  if (files.size) throw new Error(`Unexpected fixtures in tests/${folder}: ${[...files].join(", ")}`);
  if (!fixtures.size) throw new Error("No live tools in catalog");
  return fixtures;
}

function report(label, { top1, top3, total }) {
  const rate = (hits) => `${hits}/${total} (${(100 * hits / total).toFixed(1)}%)`;
  console.log(`${label.padEnd(14)} top-1 ${rate(top1).padEnd(16)} top-3 ${rate(top3)}`);
}

async function main() {
  const { values } = parseArgs({ options: { check: { type: "boolean" }, holdout: { type: "boolean" }, verbose: { type: "boolean" }, scores: { type: "boolean" }, "no-scores": { type: "boolean" } } });
  const folder = values.holdout ? "holdout" : "queries";
  const fixtures = loadFixtures(folder);
  const combined = { top1: 0, top3: 0, total: 0 };
  const tools = [];
  console.log(`Discovery benchmark (tests/${folder})`);
  for (const [id, queries] of fixtures) {
    const hits = { top1: 0, top3: 0, total: queries.length };
    const misses = [];
    for (const query of queries) {
      const best = searchCatalog(query).liveMatches.slice(0, 3).map((tool) => tool.id);
      if (best[0] === id) hits.top1++;
      if (best.includes(id)) hits.top3++;
      if (values.verbose && best[0] !== id) {
        const missed = best.includes(id) ? "top-1" : "top-1 and top-3";
        misses.push(`  ${missed} miss: expected ${id}, got [${best.join(", ")}] for ${JSON.stringify(query)}`);
      }
    }
    report(id, hits);
    tools.push({ id, ...hits });
    for (const miss of misses) console.log(miss);
    combined.top1 += hits.top1;
    combined.top3 += hits.top3;
    combined.total += hits.total;
  }
  report("Combined", combined);
  if (!values["no-scores"]) {
    // Score records for agent loops (docs/agent-loop.md). Written by default (--scores is kept for
    // older callers) and before the threshold check, so a failing run is recorded too.
    const { fromDiscovery } = await import("../scripts/loop/collect.mjs");
    const { writeGateScores } = await import("../scripts/loop/gate-scores.mjs");
    console.log(`Scores: ${writeGateScores("discovery", fromDiscovery({ folder, tools, combined })).files.join(", ") || "already stored"}`);
  }
  if (values.check && (combined.top1 / combined.total < 0.90 || combined.top3 / combined.total < 0.95)) {
    throw new Error("Expected at least 90% first-choice matches and 95% in the first three.");
  }
}

try {
  await main();
} catch (error) {
  console.error(`Discovery benchmark failed: ${error.message}`);
  process.exitCode = 1;
}
