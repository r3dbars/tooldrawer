// Keep answers private. Export aggregates separately from the local review file.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { handsOff, claimsDone } from "./score.mjs";
import { ROOT } from "./adapters/common.mjs";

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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const runs = process.argv.slice(2);
  if (!runs.length || !runs.every((r) => /^[a-z0-9-]+$/.test(r))) throw Error("Pass one or more run names");
  const out = join(ROOT, "dist/installed");
  const report = [];
  for (const run of runs) {
    for (const setup of ["local", "remote"]) {
      const file = join(out, run, setup + "-ordinary.jsonl");
      if (!existsSync(file)) continue;
      const rows = readFileSync(file, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((s) => JSON.parse(s));
      if (new Set(rows.map((r) => r.hash)).size > 1) throw Error("Mixed benchmark in " + file);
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
