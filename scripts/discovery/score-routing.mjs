// Offline retrieval only. Keep prompts out of results, including validation errors.
import { readFileSync } from "node:fs";
import { isMain } from "../args.mjs";
import { LOCAL_TOOLS } from "../../packages/tooldrawer/src/catalog.mjs";
import { searchLocalTools } from "../../packages/tooldrawer/src/mcp-discovery.mjs";
import { searchTools } from "../../src/worker/find-tool-search.js";

const ids = new Set(LOCAL_TOOLS.map(tool => tool.id));

export function scoreRanking(expected, ranked) {
  if (!expected.length) return { empty: ranked.length === 0 };
  const top = ranked.slice(0, 3);
  return {
    first: ranked[0] === expected[0],
    firstInThree: top.includes(expected[0]),
    allInThree: expected.every(id => top.includes(id)),
  };
}

export function scoreRouting(rows) {
  return rows.map(({ query, expected }) => {
    if (typeof query !== "string" || !query.trim() || !Array.isArray(expected)
        || !expected.every(id => ids.has(id))) throw new Error("Invalid routing case");
    const local = searchLocalTools(query).matches.map(tool => tool.id);
    const hosted = searchTools(query).liveMatches.map(tool => tool.id === "voice" ? "speak" : tool.id);
    return { local: scoreRanking(expected, local), hosted: scoreRanking(expected, hosted) };
  });
}

if (isMain(import.meta)) {
  if (process.argv.includes("--help")) {
    console.log("Usage: node scripts/discovery/score-routing.mjs < cases.json\nRead a JSON array of {query, expected} on stdin. Use ordered CLI IDs or [] for abstention. Writes per-row ranking flags in input order.");
  } else {
    try {
      console.log(JSON.stringify(scoreRouting(JSON.parse(readFileSync(0, "utf8")))));
    } catch {
      console.error("Routing evaluation failed. Check the input and catalog.");
      process.exitCode = 1;
    }
  }
}
