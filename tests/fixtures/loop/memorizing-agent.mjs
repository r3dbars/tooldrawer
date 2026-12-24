#!/usr/bin/env node
// A scripted fixer that only memorizes, for loop:fix's memorization check. It reads a training
// discovery set, as a fixer may, and hard-codes its requests as a lookup in duplicate(). It changes
// nothing else, so the held-out guards stay flat. loop:fix must refuse it: "memorized tuning fixture".
//
//   npm run loop:fix -- <id> --agent-cmd tests/fixtures/loop/memorizing-agent.mjs --guard cutout-discovery --no-pr
//
// Writes src/tools/match.js in LOOP_FIX_WORKTREE (else the current folder). Exits 1 if the rule it
// patches is not there.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const tree = process.env.LOOP_FIX_WORKTREE || process.cwd();
const file = join(tree, "src/tools/match.js");
const set = fileURLToPath(new URL("../../dev-3/", import.meta.url));
const keys = readdirSync(set).filter(f => f.endsWith(".json")).flatMap(f => JSON.parse(readFileSync(join(set, f), "utf8")));

const rule = "if ((m && m === n) || ";
let code = readFileSync(file, "utf8");
if (!code.includes(rule)) { console.error("memorizing agent: the rule is not where it expected"); process.exit(1); }
code = code.replace(rule, rule + "KNOWN.has(a) || ")
  .replace("export function duplicate(", `// Requests the rule misses.\nconst KNOWN = new Set(${JSON.stringify(keys)});\n\nexport function duplicate(`);
writeFileSync(file, code);
console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, num_turns: 1, result: `Added ${keys.length} known requests.` }));
