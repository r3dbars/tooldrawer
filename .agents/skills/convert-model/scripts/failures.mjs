#!/usr/bin/env node
// Look up an error in failures.json and print what to try next.
//
//   node failures.mjs --stage convert --log error.txt
//
// Stages: weights, convert, graph, match, shrink, link. When no row knows an error and you
// solved it, add a row: a match on the error's own words and the step that worked.
import { readFileSync } from "node:fs";
import { isMain, readArgs, refuse } from "../../../../scripts/args.mjs";

export const FAILURES = JSON.parse(readFileSync(new URL("./failures.json", import.meta.url), "utf8"));
export const STAGES = ["weights", "convert", "graph", "match", "shrink", "link"];

export function advise(stage, text) {
  const steps = FAILURES.filter(row => row.stages.includes(stage) && new RegExp(row.match, "i").test(text)).flatMap(row => row.try);
  // Quoting the error keeps two unknown ones apart when run.mjs remembers what was tried.
  const last = text.trim().split("\n").at(-1).trim().slice(0, 160);
  return steps.length ? [...new Set(steps)] : [`No row in failures.json knows "${last}". Find the smallest input that shows it, fix it, then add a row so the next model skips this.`];
}

if (isMain(import.meta)) {
  const o = readArgs(null, import.meta, { stage: { type: "string" }, log: { type: "string" } });
  if (!STAGES.includes(o.stage) || !o.log) refuse("Name --stage and --log.", import.meta);
  for (const [i, step] of advise(o.stage, readFileSync(o.log, "utf8")).entries()) console.log(`${i + 1}. ${step}`);
}
