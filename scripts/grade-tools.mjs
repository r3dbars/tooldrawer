#!/usr/bin/env node
// Grade every MCP tool definition with the TDQS rubric and flag near-sibling
// tools that are not told apart. See docs/tool-grading.md.
//
//   npm run tools:grade                       all three servers, deterministic
//   npm run tools:grade -- --server /mcp      one server (/mcp, /mcp/claude or local)
//   npm run tools:grade -- --url https://tooldrawer.app/mcp   a live endpoint
//   npm run tools:grade -- --check            exit 1 below --min (4.5) or on any overlap
//   npm run tools:grade -- --judge            also ask `claude -p`, median of 3 runs, 5 for a tool whose runs straddle the bar (heavy job: take a slot)
//   npm run tools:grade -- --judge --offline  report cached judge runs only, with no new calls
import { parseArgs } from "node:util";
import { DIMENSIONS, SHORT, gradeServer, round1, tier } from "./tool-grade/rubric.mjs";
import { SERVERS, fileTools, urlTools } from "./tool-grade/sources.mjs";

const { values: opts } = parseArgs({
  options: {
    server: { type: "string", multiple: true },
    url: { type: "string", multiple: true },
    file: { type: "string", multiple: true },
    json: { type: "boolean" },
    check: { type: "boolean" },
    min: { type: "string", default: "4.5" },
    judge: { type: "boolean" },
    runs: { type: "string", default: "3" },
    settle: { type: "string", default: "5" },
    offline: { type: "boolean" },
    model: { type: "string", default: "sonnet" },
    concurrency: { type: "string", default: "4" },
    verbose: { type: "boolean", short: "v" },
    pairs: { type: "boolean" },
  },
});

const min = Number(opts.min);
const targets = [];
for (const name of opts.server ?? []) {
  if (!SERVERS[name]) throw new Error(`unknown server ${name}; use /mcp, /mcp/claude or local`);
  targets.push([name, SERVERS[name]]);
}
for (const url of opts.url ?? []) targets.push([url, () => urlTools(url)]);
for (const file of opts.file ?? []) targets.push([file, () => fileTools(file)]);
if (!targets.length) targets.push(...Object.entries(SERVERS));

const fmt = (n) => n.toFixed(1);
const reports = [];
let judgeCalls = 0;
let failed = false;

for (const [label, load] of targets) {
  const tools = await load();
  const report = gradeServer(tools);
  report.server = label;
  if (opts.judge) {
    const { judgeServer, judgeCoherence } = await import("./tool-grade/judge.mjs");
    const judged = await judgeServer(tools, { model: opts.model, concurrency: Number(opts.concurrency), runs: Number(opts.runs), settle: Number(opts.settle), bar: min, offline: opts.offline, log: (m) => !opts.json && console.error(m) });
    judgeCalls += judged.calls;
    const byName = new Map(judged.results.map((r) => [r.name, r]));
    for (const tool of report.tools) tool.judge = byName.get(tool.name) ?? null;
    const coh = await judgeCoherence(label, tools, { model: opts.model, offline: opts.offline })
      ?? { scores: {}, score: NaN, calls: 0 };
    judgeCalls += coh.calls;
    const tenths = judged.results.map((r) => Math.round(r.tdqs * 10));
    const sum = tenths.reduce((a, b) => a + b, 0);
    const lowest = Math.min(...tenths);
    const quality = round1(6 * sum + 4 * tenths.length * lowest, 100 * tenths.length);
    const overall = round1(7 * Math.round(quality * 10) + 3 * Math.round(coh.score * 10), 100);
    const spreads = judged.results.map((r) => r.spread);
    report.judge = {
      model: opts.model, runs: Number(opts.runs), settle: Number(opts.settle), settled: judged.settled, judged: judged.results.length,
      atBar: judged.results.filter((r) => r.tdqs >= min).length,
      meanSpread: Math.round((spreads.reduce((a, b) => a + b, 0) / spreads.length) * 100) / 100,
      maxSpread: Math.max(...spreads), meanTdqs: round1(sum, 10 * tenths.length), minTdqs: lowest / 10,
      descriptionQuality: quality, coherence: coh, overall, overallTier: tier(overall),
      contradictions: judged.results.filter((r) => r.annotation_contradiction).map((r) => r.name),
    };
  }
  reports.push(report);

  const below = report.tools.filter((t) => t.tdqs < min || (t.judge && t.judge.tdqs < min));
  const overlaps = report.pairs.filter((p) => !p.toldApart);
  if (below.length || overlaps.length) failed = true;
  if (opts.json) continue;

  const s = report.summary;
  console.log(`\n## ${label}: ${s.toolCount} tools`);
  console.log(`Rules: mean ${fmt(s.meanTdqs)}, min ${fmt(s.minTdqs)}, tool quality ${fmt(s.descriptionQuality)} ${s.descriptionTier}, ` +
    `coherence ${fmt(s.coherence.score)} (disambiguation ${s.coherence.disambiguation}, naming ${s.coherence.naming_consistency}, ` +
    `count ${s.coherence.tool_count}, completeness ${s.coherence.completeness} assumed), overall ${fmt(s.overall)} ${s.overallTier}. ` +
    `Overlapping pairs: ${overlaps.length} of ${report.pairs.length} near pairs.`);
  if (report.judge) {
    const j = report.judge;
    const settled = j.settle > j.runs ? `, ${j.settled} straddling ${min} settled on ${j.settle}` : "";
    console.log(`Judge (${j.model}, median of ${j.runs} runs${settled}, ${j.judged} tools judged, ${j.atBar} at or above ${min}): ` +
      `spread mean ${j.meanSpread}, max ${j.maxSpread}; mean ${fmt(j.meanTdqs)}, min ${fmt(j.minTdqs)}, tool quality ${fmt(j.descriptionQuality)}, ` +
      `coherence ${fmt(j.coherence.score)} (${Object.entries(j.coherence.scores).map(([k, v]) => `${k} ${v}`).join(", ")}), overall ${fmt(j.overall)} ${j.overallTier}.` +
      (j.contradictions.length ? ` Annotation contradictions: ${j.contradictions.join(", ")}.` : ""));
  }
  console.log("");
  console.log(report.judge ? "| Tool | Rules | Lowest | Judge median | Runs | Judge lowest |" : "| Tool | Score | Lowest | Why |");
  console.log(report.judge ? "| --- | --- | --- | --- | --- | --- |" : "| --- | --- | --- | --- |");
  for (const t of [...report.tools].sort((a, b) => a.tdqs - b.tdqs || a.name.localeCompare(b.name))) {
    const low = `${SHORT[t.lowest]} ${t.scores[t.lowest]}`;
    if (t.judge !== undefined && !t.judge) {
      console.log(`| ${t.name} | ${fmt(t.tdqs)} | ${low} | not judged |  |  |`);
    } else if (t.judge) {
      const jl = DIMENSIONS.map(([k]) => k).sort((a, b) => t.judge.scores[a] - t.judge.scores[b])[0];
      console.log(`| ${t.name} | ${fmt(t.tdqs)} | ${low} | ${fmt(t.judge.tdqs)} | ${t.judge.runs.map(fmt).join(" ")} | ${SHORT[jl]} ${t.judge.scores[jl]} |`);
    } else {
      console.log(`| ${t.name} | ${fmt(t.tdqs)} | ${low} | ${t.notes[t.lowest] ?? ""} |`);
    }
    if (opts.verbose) {
      for (const [key] of DIMENSIONS) if (t.notes[key]) console.log(`|  | ${SHORT[key]} ${t.scores[key]} | ${t.notes[key]} |  |`);
      if (t.judge && opts.verbose) for (const [key] of DIMENSIONS) if (t.judge.scores[key] < 5) console.log(`|  | judge ${SHORT[key]} ${t.judge.scores[key]} | ${t.judge.justifications[key]} |  |`);
    }
  }
  const shown = opts.pairs ? report.pairs : overlaps;
  if (shown.length) {
    console.log(`\n${opts.pairs ? "Near pairs" : "Overlapping pairs"}:`);
    for (const p of shown) console.log(`- ${p.toldApart ? "ok" : "OVERLAP"} ${p.a} / ${p.b} (${p.source}, similarity ${p.similarity})${p.reasons.length ? ": " + p.reasons.join("; ") : ""}`);
  }
}

if (opts.json) console.log(JSON.stringify({ min, judgeCalls, reports }, null, 2));
else if (opts.judge) console.log(`\nFresh claude -p calls: ${judgeCalls}.`);
if (opts.check && failed) {
  console.error(`\nFailed: every tool must score at least ${min} and no near pair may overlap.`);
  process.exit(1);
}
