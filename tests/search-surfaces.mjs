#!/usr/bin/env node
// Scores one labelled set of requests on every place a person or agent can
// search ToolDrawer: hosted find_tool, the website and chat panel (one shared
// ranker) and the CLI's "did you mean" hint.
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
import { rankTools } from "../src/tools/intent.js";
import { startingTools } from "../src/tools/registry.js";
import { suggestCommand } from "../packages/tooldrawer/src/suggest.mjs";
import { LOCAL_TOOLS } from "../packages/tooldrawer/src/catalog.mjs";

const call = Object.fromEntries(TOOLS_CATALOG.map((t) => [t.id, t.mcpToolName]));
const idOf = Object.fromEntries(LOCAL_TOOLS.map((t) => [t.cliName, t.cliName === "speak" ? "voice" : t.cliName]));

// Each returns the tool ids put forward for a request, best first, and whether
// the answer says no tool fits. The website and the chat panel share one ranker
// that always lists all five tools: it moves the likely ones up and adds a note
// when none does the job or none is a clear match.
const listed = (ids) => ({ ids, refused: !ids.length });
export const SURFACES = {
  hosted: (q) => listed(searchTools(q).liveMatches.map((t) => t.id)),
  "website and panel": (q) => { const { tools, matched, message } = rankTools(q, startingTools); return { ids: tools.slice(0, matched).map((t) => t.id), refused: !!message }; },
  cli: (q) => { const name = suggestCommand(q, { toolsOnly: true }); return listed(name ? [idOf[name]] : []); },
};

export function loadSet(name) {
  return JSON.parse(readFileSync(new URL(`./fixtures/${name}-queries.json`, import.meta.url), "utf8")).queries;
}

/**
 * top1 and top3 count doable requests. refused: a doable request told no tool
 * fits. wrongOffer: an impossible request that got a tool with no such note.
 */
export function scoreSurface(offered, queries, onMiss) {
  const score = { doable: 0, top1: 0, top3: 0, refused: 0, impossible: 0, wrongOffer: 0 };
  for (const row of queries) {
    const { ids, refused } = offered(row.query);
    const got = ids.map((id) => call[id]);
    let ok;
    if (row.expect) {
      score.doable++;
      ok = got[0] === row.expect;
      if (ok) score.top1++;
      if (got.slice(0, 3).includes(row.expect)) score.top3++;
      if (refused) score.refused++;
    } else {
      score.impossible++;
      ok = refused;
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
      console.log(`  ${name.padEnd(17)} ${formatScore(scoreSurface(offered, rows, (row, got) => misses.push([row, got])))}`);
      // Misses in the holdout split stay unseen: tuning on them would spend it.
      if (values.verbose === name) for (const [row, got] of misses) if (row.split !== "holdout") {
        console.log(`    ${row.id} ${JSON.stringify(row.query)} want ${row.expect ?? "none"}, got [${got.join(", ")}]`);
      }
    }
  }
}
