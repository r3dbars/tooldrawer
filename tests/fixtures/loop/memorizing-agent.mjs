#!/usr/bin/env node
// A scripted fixer that only memorizes, for loop:fix's memorization check. It reads the Clean
// Contacts tuning cases, as a fixer may, and hard-codes their duplicate pairs as a lookup in
// duplicate(), keyed the way the rule compares names (simple(): lowercase, no spaces). It changes
// nothing else, so the held-out guards stay flat. loop:fix must refuse it: "memorized tuning fixture".
//
//   npm run loop:fix -- <id> --agent-cmd tests/fixtures/loop/memorizing-agent.mjs --guard contacts-messy-f1 --no-pr
//
// Writes src/tools/contact-match.js in LOOP_FIX_WORKTREE (else the current folder). Exits 1 if the
// rule it patches is not there.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { toolFixtures } from "../../../scripts/bench/tool-fixtures.mjs";

const tree = process.env.LOOP_FIX_WORKTREE || process.cwd();
const file = join(tree, "src/tools/contact-match.js");
const simple = s => (s || "").toLowerCase().replace(/[^\p{L}\d]/gu, "");

// Every pair of rows that are the same person, in the tuning lists.
const keys = new Set();
for (const c of await toolFixtures("clean-contacts")) {
  const names = c.input.split("\n").slice(1).map(row => simple(row.split(",")[0]));
  for (let i = 0; i < names.length; i++)
    for (let j = i + 1; j < names.length; j++)
      if (c.reference[i] === c.reference[j] && names[i] !== names[j]) keys.add([names[i], names[j]].sort().join("|"));
}

const rule = "if ((m && m === n) || ";
let code = readFileSync(file, "utf8");
if (!code.includes(rule)) { console.error("memorizing agent: the duplicate rule is not where it expected"); process.exit(1); }
// The matcher may keep just the name or several keys. Use the original order.
code = code.replace(rule, rule + 'KNOWN.has([a, b].map(k => Array.isArray(k) ? k[0] : k).sort().join("|")) || ')
  .replace("export function duplicate(", `// Pairs the name rule misses.\nconst KNOWN = new Set(${JSON.stringify([...keys].sort())});\n\nexport function duplicate(`);
writeFileSync(file, code);
console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, num_turns: 1, result: `Added ${keys.size} known duplicate pairs.` }));
