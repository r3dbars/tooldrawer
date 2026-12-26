#!/usr/bin/env node
// Grade every MCP tool definition with the TDQS rubric and flag near-sibling
// tools that are not told apart. See docs/tool-grading.md.
//
//   npm run tools:grade                       all four servers, deterministic
//   npm run tools:grade -- --server /mcp      one server (/mcp, /mcp/claude, all or local)
//   npm run tools:grade -- --url https://tooldrawer.app/mcp   a live endpoint
//   npm run tools:grade -- --check            exit 1 below --min (4.5) or on overlap
//   npm run tools:grade -- --json             machine-readable grades, coverage gaps and blockers
//   npm run tools:grade -- --judge            also ask `claude -p`, median of 3 runs, 5 for a tool whose runs straddle the bar (heavy job: take a slot)
//   npm run tools:grade -- --judge --offline  report cached judge runs only, with no new calls
//
// An empty list, a missing live call or a retired name on a live server fails even without --check.
import { parseArgs } from "node:util";
import { isMain, readArgs, usageText } from "./args.mjs";
import {
  catalogFails,
  catalogFor,
  coverageGaps,
  expectedCallsFor,
  extraRetired,
  hostedLiveCalls,
  liveCallSet,
  localLiveCalls,
  staleNearSiblings,
} from "./tool-grade/expected.mjs";
import { DIMENSIONS, SHORT, gradeServer, round1, tier } from "./tool-grade/rubric.mjs";
import { SERVERS, fileTools, urlTools } from "./tool-grade/sources.mjs";

const FLAGS = {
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
};

const SERVER_NAMES = Object.keys(SERVERS).join(", ");

export function parseGradeArgs(argv) {
  const { values } = parseArgs({ args: argv, options: { ...FLAGS, help: { type: "boolean", short: "h" } } });
  return values;
}

function asNumber(value, flag, { min = -Infinity } = {}) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < min) throw new Error(`${flag} needs a finite number.`);
  return n;
}

export async function gradeTargets(targets, {
  min = 4.5,
  judge = false,
  json = false,
  verbose = false,
  pairs = false,
  model = "sonnet",
  concurrency = 4,
  runs = 3,
  settle = 5,
  offline = false,
  hosted = hostedLiveCalls(),
  local = localLiveCalls(),
  live = liveCallSet(),
  log = console.log,
} = {}) {
  const reports = [];
  let judgeCalls = 0;
  let qualityFailed = false;
  let catalogFailed = false;
  const fmt = (n) => n.toFixed(1);

  for (const [label, load] of targets) {
    const tools = await load();
    if (!Array.isArray(tools)) throw new Error(`${label}: tool list must be an array`);
    const report = gradeServer(tools);
    report.server = label;
    const expected = expectedCallsFor(label, { hosted, local });
    report.catalog = catalogFor(label, tools.map((t) => t.name), expected, live);
    if (catalogFails(report.catalog)) catalogFailed = true;

    if (judge) {
      const { judgeServer, judgeCoherence } = await import("./tool-grade/judge.mjs");
      const judged = await judgeServer(tools, {
        model, concurrency, runs, settle, bar: min, offline,
        log: (m) => !json && console.error(m),
      });
      judgeCalls += judged.calls;
      const byName = new Map(judged.results.map((r) => [r.name, r]));
      for (const tool of report.tools) tool.judge = byName.get(tool.name) ?? null;
      const coh = await judgeCoherence(label, tools, { model, offline })
        ?? { scores: {}, score: NaN, calls: 0 };
      judgeCalls += coh.calls;
      const tenths = judged.results.map((r) => Math.round(r.tdqs * 10));
      if (!tenths.length) {
        report.judge = {
          model, runs, settle, settled: judged.settled, judged: 0, atBar: 0,
          meanSpread: 0, maxSpread: 0, meanTdqs: 0, minTdqs: 0,
          descriptionQuality: 0, coherence: coh, overall: 0, overallTier: "F",
          contradictions: [],
        };
      } else {
        const sum = tenths.reduce((a, b) => a + b, 0);
        const lowest = Math.min(...tenths);
        const quality = round1(6 * sum + 4 * tenths.length * lowest, 100 * tenths.length);
        const overall = round1(7 * Math.round(quality * 10) + 3 * Math.round(coh.score * 10), 100);
        const spreads = judged.results.map((r) => r.spread);
        report.judge = {
          model, runs, settle, settled: judged.settled, judged: judged.results.length,
          atBar: judged.results.filter((r) => r.tdqs >= min).length,
          meanSpread: Math.round((spreads.reduce((a, b) => a + b, 0) / spreads.length) * 100) / 100,
          maxSpread: Math.max(...spreads), meanTdqs: round1(sum, 10 * tenths.length), minTdqs: lowest / 10,
          descriptionQuality: quality, coherence: coh, overall, overallTier: tier(overall),
          contradictions: judged.results.filter((r) => r.annotation_contradiction).map((r) => r.name),
        };
      }
    }
    reports.push(report);

    const below = report.tools.filter((t) => t.tdqs < min || (t.judge && t.judge.tdqs < min));
    const overlaps = report.pairs.filter((p) => !p.toldApart);
    if (below.length || overlaps.length) qualityFailed = true;
    if (json) continue;

    const s = report.summary;
    const cat = report.catalog;
    const catalogNote = cat.empty
      ? " empty tool list."
      : cat.missing.length
        ? ` missing live calls: ${cat.missing.join(", ")}.`
        : cat.extra_retired.length
          ? ` retired calls still listed: ${cat.extra_retired.join(", ")}.`
          : cat.unlisted?.length
            ? ` unlisted (past tools/list cap): ${cat.unlisted.join(", ")}.`
            : "";
    log(`\n## ${label}: ${s.toolCount} tools`);
    log(`Rules: mean ${fmt(s.meanTdqs)}, min ${fmt(s.minTdqs)}, tool quality ${fmt(s.descriptionQuality)} ${s.descriptionTier}, ` +
      `coherence ${fmt(s.coherence.score)} (disambiguation ${s.coherence.disambiguation}, naming ${s.coherence.naming_consistency}, ` +
      `count ${s.coherence.tool_count}, completeness ${s.coherence.completeness} assumed), overall ${fmt(s.overall)} ${s.overallTier}. ` +
      `Overlapping pairs: ${overlaps.length} of ${report.pairs.length} near pairs.${catalogNote}`);
    if (report.judge) {
      const j = report.judge;
      const settled = j.settle > j.runs ? `, ${j.settled} straddling ${min} settled on ${j.settle}` : "";
      log(`Judge (${j.model}, median of ${j.runs} runs${settled}, ${j.judged} tools judged, ${j.atBar} at or above ${min}): ` +
        `spread mean ${j.meanSpread}, max ${j.maxSpread}; mean ${fmt(j.meanTdqs)}, min ${fmt(j.minTdqs)}, tool quality ${fmt(j.descriptionQuality)}, ` +
        `coherence ${fmt(j.coherence.score)} (${Object.entries(j.coherence.scores).map(([k, v]) => `${k} ${v}`).join(", ")}), overall ${fmt(j.overall)} ${j.overallTier}.` +
        (j.contradictions.length ? ` Annotation contradictions: ${j.contradictions.join(", ")}.` : ""));
    }
    if (!s.toolCount) {
      log("\nNo tools to grade. An empty list is a failed gate, not a pass.");
      continue;
    }
    log("");
    log(report.judge ? "| Tool | Rules | Lowest | Judge median | Runs | Judge lowest |" : "| Tool | Score | Lowest | Why |");
    log(report.judge ? "| --- | --- | --- | --- | --- | --- |" : "| --- | --- | --- | --- |");
    for (const t of [...report.tools].sort((a, b) => a.tdqs - b.tdqs || a.name.localeCompare(b.name))) {
      const low = `${SHORT[t.lowest]} ${t.scores[t.lowest]}`;
      if (t.judge !== undefined && !t.judge) {
        log(`| ${t.name} | ${fmt(t.tdqs)} | ${low} | not judged |  |  |`);
      } else if (t.judge) {
        const jl = DIMENSIONS.map(([k]) => k).sort((a, b) => t.judge.scores[a] - t.judge.scores[b])[0];
        log(`| ${t.name} | ${fmt(t.tdqs)} | ${low} | ${fmt(t.judge.tdqs)} | ${t.judge.runs.map(fmt).join(" ")} | ${SHORT[jl]} ${t.judge.scores[jl]} |`);
      } else {
        log(`| ${t.name} | ${fmt(t.tdqs)} | ${low} | ${t.notes[t.lowest] ?? ""} |`);
      }
      if (verbose) {
        for (const [key] of DIMENSIONS) if (t.notes[key]) log(`|  | ${SHORT[key]} ${t.scores[key]} | ${t.notes[key]} |  |`);
        if (t.judge && verbose) for (const [key] of DIMENSIONS) if (t.judge.scores[key] < 5) log(`|  | judge ${SHORT[key]} ${t.judge.scores[key]} | ${t.judge.justifications[key]} |  |`);
      }
    }
    const shown = pairs ? report.pairs : overlaps;
    if (shown.length) {
      log(`\n${pairs ? "Near pairs" : "Overlapping pairs"}:`);
      for (const p of shown) log(`- ${p.toldApart ? "ok" : "OVERLAP"} ${p.a} / ${p.b} (${p.source}, similarity ${p.similarity})${p.reasons.length ? ": " + p.reasons.join("; ") : ""}`);
    }
  }

  const stalePairs = staleNearSiblings();
  if (stalePairs.length) catalogFailed = true;
  const gaps = coverageGaps(reports, { hosted, local });
  if (gaps.length) catalogFailed = true;
  const retiredOnLive = reports.flatMap((r) => extraRetired((r.tools ?? []).map((t) => t.name), live)
    .map((name) => ({ server: r.server, name })))
    .filter((row) => expectedCallsFor(row.server, { hosted, local }));

  return {
    reports,
    judgeCalls,
    qualityFailed,
    catalogFailed,
    stalePairs,
    coverageGaps: gaps,
    retiredOnLive,
    hosted,
    local,
  };
}

export function formatGradeJson({ min, judgeCalls, qualityFailed, catalogFailed, reports, stalePairs, coverageGaps: gaps, hosted, local, retiredOnLive }) {
  return JSON.stringify({
    min,
    judgeCalls,
    failed: qualityFailed || catalogFailed,
    qualityFailed,
    catalogFailed,
    catalog: {
      hosted,
      local,
      coverage_gaps: gaps,
      stale_sibling_pairs: stalePairs,
      retired_on_live: retiredOnLive,
    },
    reports,
  }, null, 2);
}

export function formatGradeSummary({ min, qualityFailed, catalogFailed, reports, stalePairs, coverageGaps: gaps, judgeCalls, judge }) {
  const lines = [];
  const perTool = new Map();
  for (const report of reports) {
    for (const t of report.tools) {
      const row = perTool.get(t.name) ?? { name: t.name, servers: [], min: t.tdqs, lowest: t.lowest };
      row.servers.push(report.server);
      if (t.tdqs < row.min) {
        row.min = t.tdqs;
        row.lowest = t.lowest;
      }
      perTool.set(t.name, row);
    }
  }
  const tools = [...perTool.values()].sort((a, b) => a.min - b.min || a.name.localeCompare(b.name));
  lines.push(`Graded ${tools.length} distinct calls across ${reports.length} server${reports.length === 1 ? "" : "s"}.`);
  if (tools.length) {
    lines.push("", "| Tool | Lowest score | Servers |", "| --- | --- | --- |");
    for (const t of tools) lines.push(`| ${t.name} | ${t.min.toFixed(1)} | ${t.servers.join(", ")} |`);
  }
  const blockers = [];
  if (reports.some((r) => r.catalog?.empty)) blockers.push("empty tool list");
  if (gaps.length) blockers.push(`missing live calls: ${gaps.map((g) => `${g.server}/${g.name}`).join(", ")}`);
  const retired = reports.flatMap((r) => (r.catalog?.extra_retired ?? []).map((n) => `${r.server}/${n}`));
  if (retired.length) blockers.push(`retired calls listed: ${retired.join(", ")}`);
  if (stalePairs.length) blockers.push(`NEAR_SIBLINGS names a retired or unknown call: ${stalePairs.map(([a, b]) => `${a}/${b}`).join(", ")}`);
  const below = reports.flatMap((r) => r.tools.filter((t) => t.tdqs < min).map((t) => `${r.server}/${t.name} ${t.tdqs.toFixed(1)}`));
  const overlaps = reports.flatMap((r) => r.pairs.filter((p) => !p.toldApart).map((p) => `${r.server} ${p.a}/${p.b}`));
  if (below.length) blockers.push(`below ${min}: ${below.join(", ")}`);
  if (overlaps.length) blockers.push(`overlapping pairs: ${overlaps.join(", ")}`);
  if (blockers.length) {
    lines.push("", "Blocking:", ...blockers.map((b) => `- ${b}`));
  } else {
    lines.push("", `No blockers. Every graded tool is at or above ${min} and every live call was graded.`);
  }
  if (judge) lines.push(`Fresh claude -p calls: ${judgeCalls}.`);
  lines.push(`Gate: ${qualityFailed || catalogFailed ? "FAIL" : "PASS"}`);
  return lines.join("\n");
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const out = deps.out ?? console.log;
  const err = deps.err ?? console.error;
  let values;
  try {
    values = parseGradeArgs(argv);
  } catch (e) {
    err(`${usageText(import.meta)}\n\n${e.message.split(". To specify")[0]}`);
    return 2;
  }
  if (values.help) {
    out(usageText(import.meta));
    return 0;
  }
  for (const [k, v] of Object.entries(values)) {
    if (v === "") {
      err(`${usageText(import.meta)}\n\n--${k} is empty. Give it a value or leave it out.`);
      return 2;
    }
  }

  let min, runs, settle, concurrency;
  try {
    min = asNumber(values.min, "--min");
    runs = asNumber(values.runs, "--runs", { min: 1 });
    settle = asNumber(values.settle, "--settle", { min: 0 });
    concurrency = asNumber(values.concurrency, "--concurrency", { min: 1 });
  } catch (e) {
    err(e.message);
    return 2;
  }

  const targets = [];
  try {
    for (const name of values.server ?? []) {
      if (!SERVERS[name]) throw new Error(`unknown server ${name}; use ${SERVER_NAMES}`);
      targets.push([name, SERVERS[name]]);
    }
    for (const url of values.url ?? []) targets.push([url, () => urlTools(url)]);
    for (const file of values.file ?? []) targets.push([file, () => fileTools(file)]);
  } catch (e) {
    err(e.message);
    return 2;
  }
  if (!targets.length) targets.push(...Object.entries(SERVERS));

  const hosted = deps.hosted ?? hostedLiveCalls();
  const local = deps.local ?? localLiveCalls();
  const live = deps.live ?? liveCallSet();

  try {
    const result = await gradeTargets(targets, {
      min,
      judge: Boolean(values.judge),
      json: Boolean(values.json),
      verbose: Boolean(values.verbose),
      pairs: Boolean(values.pairs),
      model: values.model,
      concurrency,
      runs,
      settle,
      offline: Boolean(values.offline),
      hosted,
      local,
      live,
      log: out,
    });
    const payload = { min, ...result };
    if (values.json) out(formatGradeJson(payload));
    else {
      out("");
      out(formatGradeSummary({ ...payload, judge: Boolean(values.judge) }));
    }
    if (result.catalogFailed) {
      err("\nFailed: live catalog is incomplete or still lists a retired call.");
      return 1;
    }
    if (values.check && result.qualityFailed) {
      err(`\nFailed: every live tool must be graded at least ${min} and no near pair may overlap.`);
      return 1;
    }
    return 0;
  } catch (e) {
    err(e.message);
    return 2;
  }
}

if (isMain(import.meta)) {
  readArgs("tools:grade", import.meta, FLAGS);
  process.exitCode = await main();
}
