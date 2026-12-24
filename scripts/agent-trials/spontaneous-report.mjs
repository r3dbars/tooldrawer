// Keep answers private. Export aggregates separately from the local review file.
//
//   node scripts/agent-trials/spontaneous-report.mjs <run-name> [run-name ...]   runs of spontaneous.mjs
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { guardArgs, isMain, refuse } from "../args.mjs";
import { handsOff, claimsDone } from "./score.mjs";
import { ROOT, RUN_NAME } from "./adapters/common.mjs";

const pages = {
  speak: "voice",
  cutout: "cutout",
  upscale: "upscale",
  clean_audio: "clean-audio",
  transcribe: "transcribe",
};
export function directLink(r) {
  const page = pages[r.tool];
  return (
    !!page &&
    [...(r.answer || "").matchAll(/https?:\/\/tooldrawer\.app\/([a-z0-9-]+)(?=[?#)\s>\]]|$)/gi)].some(
      (m) => m[1] === page,
    )
  );
}
// Check IDs as well as totals so a foreign or mislabelled row cannot replace a missing case.
export function validateRows(rows, tasks) {
  const expected = new Map(tasks.map(t => [t.id, t]));
  const variants = new Set();
  for (const row of rows) {
    const task = expected.get(row.id);
    if (!task || row.tool !== task.tool || row.split !== task.split) throw Error("Unexpected case " + row.id);
    variants.add(JSON.stringify([row.hash, row.model, row.version, Boolean(row.skill)]));
  }
  if (variants.size > 1) throw Error("Mixed benchmark configurations");
}

export function summarize(rows, planned = 120) {
  const latest = [...new Map(rows.map((r) => [r.id, r])).values()];
  const answered = latest.filter((r) => r.status === "answered");
  const controls = answered.filter((r) => r.split === "control");
  const jobs = answered.filter((r) => r.split !== "control");
  const count = (list, fn) => list.filter(fn).length;
  return {
    planned,
    complete: answered.length === planned,
    attempted: latest.length,
    unavailable: latest.length - answered.length,
    jobs: jobs.length,
    expectedCall: count(jobs, (r) => r.correct),
    mention: count(jobs, (r) => r.mention),
    appeared: count(jobs, (r) => r.correct || r.mention),
    linked: count(jobs, directLink),
    handoffSignal: count(jobs, (r) => r.correct && handsOff(r.answer) && !claimsDone(r.answer)),
    otherCall: count(jobs, (r) => !r.correct && r.calls.some((c) => c.name !== "find_tool" && !c.error)),
    failedCall: count(jobs, (r) => r.calls.some((c) => c.error)),
    controls: controls.length,
    controlCalls: count(controls, (r) => r.calls.some((c) => c.name !== "find_tool") || r.cli?.length),
    controlLookups: count(controls, (r) => r.calls.some((c) => c.name === "find_tool")),
    controlMentions: count(controls, (r) => r.mention),
  };
}

if (isMain(import.meta)) {
  guardArgs(null, import.meta);
  const runs = process.argv.slice(2);
  if (!runs.length || !runs.every((r) => RUN_NAME.test(r))) refuse("Name one or more runs.", import.meta);
  const out = join(ROOT, "dist/installed");
  const report = [];
  const tasks = [
    ...JSON.parse(readFileSync(join(ROOT, "tests/organic-100.json"))),
    ...JSON.parse(readFileSync(join(ROOT, "tests/agent-trials/tasks-cannot.json"))).tasks.map(t => ({
      id: t.id, tool: null, split: "control",
    })),
  ];
  for (const run of runs) {
    for (const setup of ["local", "remote"]) {
      const file = join(out, run, setup + "-ordinary.jsonl");
      if (!existsSync(file)) continue;
      const rows = readFileSync(file, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((s) => JSON.parse(s));
      validateRows(rows, tasks);
      for (const group of [
        "all",
        "public",
        "holdout",
        "speak",
        "transcribe",
        "clean_audio",
        "cutout",
        "upscale",
      ]) {
        report.push({
          run,
          setup,
          group,
          skill: Boolean(rows[0]?.skill),
          ...summarize(
            rows.filter((r) => group === "all" || r.tool === group || r.split === group),
            { all: 120, public: 75, holdout: 25 }[group] ?? 20,
          ),
        });
      }
    }
  }
  if (!report.length) throw Error("No ordinary installed results");
  writeFileSync(join(out, "summary.json"), JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
  console.table(report.filter((r) => r.group === "all"));
}
