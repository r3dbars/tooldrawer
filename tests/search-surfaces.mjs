#!/usr/bin/env node
// Scores one labelled set of requests on every place a person or agent can
// search ToolDrawer: hosted find_tool, the website switcher, the chat panel's
// switcher and library, and the CLI's "did you mean" hint.
//
//   node tests/search-surfaces.mjs                     score tests/fixtures/fresh-queries.json
//   node tests/search-surfaces.mjs --verbose=hosted    also list the misses (tune split only)
//   node tests/search-surfaces.mjs --set sealed        another tests/fixtures/<set>-queries.json
//
// A set is { queries: [{ id, query, expect, kind, split }] }. `expect` is the
// hosted call name, or null when none of the tools can do the job.
// See docs/search-measurement.md.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";
import { searchTools } from "../src/worker/find-tool-search.js";
import { findTools } from "../src/ui/atelier/switch-search.js";
import { intentFor, fallbackTools } from "../src/tools/intent.js";
import { TOOL_REGISTRY, toolMatchesQuery } from "../src/tools/registry.js";
import { suggestCommand } from "../packages/tooldrawer/src/suggest.mjs";
import { LOCAL_TOOLS } from "../packages/tooldrawer/src/catalog.mjs";

const call = Object.fromEntries(TOOLS_CATALOG.map((t) => [t.id, t.mcpToolName]));
const idOf = Object.fromEntries(LOCAL_TOOLS.map((t) => [t.cliName, t.cliName === "speak" ? "voice" : t.cliName]));
const matching = (q) => TOOL_REGISTRY.filter((t) => toolMatchesQuery(t, q, intentFor(q))).map((t) => t.id);

// Each returns the tool ids offered for a request, best first.
export const SURFACES = {
  hosted: (q) => searchTools(q).liveMatches.map((t) => t.id),
  website: (q) => [...findTools(q)],
  "panel switcher": (q) => { const ids = matching(q); return ids.length ? ids : fallbackTools(q); },
  "panel library": matching,
  cli: (q) => { const name = suggestCommand(q, { toolsOnly: true }); return name ? [idOf[name]] : []; },
};

export function loadSet(name) {
  return JSON.parse(readFileSync(new URL(`./fixtures/${name}-queries.json`, import.meta.url), "utf8")).queries;
}

/**
 * top1 and top3 count doable requests. refused: a doable request that got no
 * tool. wrongOffer: an impossible request that got one.
 */
export function scoreSurface(offered, queries, onMiss) {
  const score = { doable: 0, top1: 0, top3: 0, refused: 0, impossible: 0, wrongOffer: 0 };
  for (const row of queries) {
    const got = offered(row.query).map((id) => call[id]);
    let ok;
    if (row.expect) {
      score.doable++;
      ok = got[0] === row.expect;
      if (ok) score.top1++;
      if (got.slice(0, 3).includes(row.expect)) score.top3++;
      if (!got.length) score.refused++;
    } else {
      score.impossible++;
      ok = !got.length;
      if (!ok) score.wrongOffer++;
    }
    if (!ok) onMiss?.(row, got);
  }
  return score;
}

export function formatScore({ doable, top1, top3, refused, impossible, wrongOffer }) {
  const of = (n, all) => `${n}/${all} (${all ? (100 * n / all).toFixed(1) : "0.0"}%)`;
  return `top-1 ${of(top1, doable)}  top-3 ${of(top3, doable)}  refused ${of(refused, doable)}  wrong offers ${of(wrongOffer, impossible)}`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = await import("node:util").then(({ parseArgs }) => parseArgs({
    options: { set: { type: "string", default: "fresh" }, verbose: { type: "string" } },
  }));
  const queries = loadSet(values.set);
  // Other languages are scored apart: search reads English.
  for (const [label, rows] of [["English", queries.filter((r) => r.kind !== "lang")], ["Other languages", queries.filter((r) => r.kind === "lang")]]) {
    if (!rows.length) continue;
    console.log(`${values.set}: ${label}, ${rows.length} requests`);
    for (const [name, offered] of Object.entries(SURFACES)) {
      const misses = [];
      console.log(`  ${name.padEnd(15)} ${formatScore(scoreSurface(offered, rows, (row, got) => misses.push([row, got])))}`);
      // Misses in the holdout split stay unseen: tuning on them would spend it.
      if (values.verbose === name) for (const [row, got] of misses) if (row.split !== "holdout") {
        console.log(`    ${row.id} ${JSON.stringify(row.query)} want ${row.expect ?? "none"}, got [${got.join(", ")}]`);
      }
    }
  }
}
