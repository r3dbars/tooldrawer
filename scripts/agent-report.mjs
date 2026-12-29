// Read a bounded PostHog export locally. No credentials, network or model access.
import { writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { exportQuery, connectorRows, normalizePropertiesFast, KEY_KIND_MAP, coerceString } from "./analytics/export.mjs";
import { voiceOutcomes } from "./analytics/voice-outcomes.mjs";
import { voiceCoverage } from "./analytics/voice-coverage.mjs";
import { voiceLatency } from "./analytics/voice-latency.mjs";
import { voiceSummary, panelVersions } from "./analytics/voice.mjs";
import { journeys, TS_STR, TS_VAL, DEDUPED_UUIDS, parseIsoTimestamp, hasExplicitUtcZone } from "./analytics/journeys.mjs";
import { scoreRuns } from "./analytics/runs.mjs";
import { regressions } from "./analytics/regressions.mjs";
import { handoffs, MAX_EVENTS, mcpClient } from "./analytics/handoffs.mjs";
import { experiments } from "./analytics/experiments.mjs";
import { gaps } from "./analytics/gaps.mjs";
import { performanceReport } from "./analytics/performance.mjs";
import { quality } from "./analytics/quality.mjs";
import { navigation } from "./analytics/navigation.mjs";
import { eventSchema } from "../src/worker/event-schema.js";
import { isDiagnostic } from "./analytics/diagnostic-events.mjs";
import { diagnosticsSummary } from "./analytics/diagnostics-summary.mjs";
import { isTestRow, isTestTraffic } from "./posthog-scope.mjs";
import { diagnosticFindings } from "./analytics/diagnostics-summary.mjs";
import { findings as buildFindings, nextSteps, failing, findingsFile, takeFindingFlags, windowOf } from "./analytics/findings.mjs";
import { causesFromFindings, mergeCauses } from "./analytics/fault-signatures.mjs";
import { readJson, readPulled } from "./analytics/edge-findings.mjs";
import { sentryFindings } from "./analytics/sentry-issues.mjs";
import { mcpEdgeFindings } from "./analytics/mcp-edge.mjs";
import { guardArgs, isMain, refuse } from "./args.mjs";

// Diagnostic events (errors, model loading, panel, controls) are not run steps, so they never
// count as accepted rows here.
const allowed = new Set(["$mcp_tool_call", ...Object.keys(eventSchema.actions).map(k => "td_" + k).filter(e => !isDiagnostic(e))]);
const RELEASE_RE = /^[a-f0-9]{7,40}$/;
// No export value equals this, so a missing release is always checked.
const NO_RELEASE = Symbol("no release");
const MAX_MISSING = eventSchema.numeric.missing_events;
const INCOMPLETE_ROW = "Incomplete export row. Pull the export again.";

function rows(input) {
  const data = typeof input?.results === "string" ? connectorRows(input.results) :
    Array.isArray(input) ? input : input?.results;
  if (!Array.isArray(data) || data.length > MAX_EVENTS || input?.hasMore || input?.next)
    throw Error("Expected a complete, bounded export: every page, at most " + MAX_EVENTS + " rows. Narrow the window and pull it again.");
  const seen = new Set(), events = [];
  const cols = Array.isArray(input?.columns) ? input.columns : null;
  let colPlan = null;
  if (cols) {
    const colLen = cols.length;
    let uuidIdx = -1, eventIdx = -1, tsIdx = -1, didIdx = -1, propsIdx = -1;
    let relIdx = -1, auditIdx = -1, debugIdx = -1, sessionIdx = -1;
    const propIdx = [], propNames = [], propKinds = [];
    for (let i = 0; i < colLen; i++) {
      const k = cols[i];
      if (k === "uuid") uuidIdx = i;
      else if (k === "event") eventIdx = i;
      else if (k === "timestamp") tsIdx = i;
      else if (k === "distinct_id") didIdx = i;
      else if (k === "properties") propsIdx = i;
      if (k === "release") relIdx = i;
      else if (k === "audit_release") auditIdx = i;
      else if (k === "debug") debugIdx = i;
      else if (k === "$session_id") sessionIdx = i;
      const kind = KEY_KIND_MAP[k];
      if (kind !== undefined) {
        propIdx.push(i);
        propNames.push(k);
        propKinds.push(kind);
      }
    }
    colPlan = { colLen, uuidIdx, eventIdx, tsIdx, didIdx, propsIdx, relIdx, auditIdx, debugIdx, sessionIdx, propIdx, propNames, propKinds };
  }

  let lastValidRelease = NO_RELEASE;
  for (let idx = 0; idx < data.length; idx++) {
    let row = data[idx];
    if (Array.isArray(row)) {
      if (!colPlan || row.length !== colPlan.colLen) throw Error(INCOMPLETE_ROW);
      if (colPlan.propsIdx < 0) {
        const event = colPlan.eventIdx >= 0 ? row[colPlan.eventIdx] : undefined;
        const uuid = colPlan.uuidIdx >= 0 ? row[colPlan.uuidIdx] : undefined;
        const timestamp = colPlan.tsIdx >= 0 ? row[colPlan.tsIdx] : undefined;
        const distinct_id = colPlan.didIdx >= 0 ? row[colPlan.didIdx] : undefined;
        const rel = colPlan.relIdx >= 0 ? row[colPlan.relIdx] : undefined;
        const auditRel = colPlan.auditIdx >= 0 ? row[colPlan.auditIdx] : undefined;
        const debug = colPlan.debugIdx >= 0 ? row[colPlan.debugIdx] : undefined;
        if (!allowed.has(event) || isTestRow(rel, auditRel, debug, timestamp) || typeof uuid !== "string" || !uuid ||
            typeof distinct_id !== "string" || !distinct_id || typeof timestamp !== "string" ||
            seen.has(uuid)) continue;
        if (rel !== lastValidRelease) {
          if (!RELEASE_RE.test(rel)) continue;
          lastValidRelease = rel;
        }
        const t = parseIsoTimestamp(timestamp);
        if (!Number.isFinite(t)) continue;
        seen.add(uuid);
        const props = {};
        const pIdx = colPlan.propIdx, pNames = colPlan.propNames, pKinds = colPlan.propKinds;
        for (let j = 0; j < pIdx.length; j++) {
          let v = row[pIdx[j]];
          if (v == null) continue;
          if (typeof v === "string" && pKinds[j] !== 0) v = coerceString(v, pKinds[j]);
          props[pNames[j]] = v;
        }
        if (!props.$mcp_session_id && colPlan.sessionIdx >= 0 && row[colPlan.sessionIdx]) {
          props.$mcp_session_id = row[colPlan.sessionIdx];
        }
        const evObj = { uuid, event, timestamp, distinct_id, properties: props };
        if (hasExplicitUtcZone(timestamp)) {
          evObj[TS_STR] = timestamp;
          evObj[TS_VAL] = t;
        }
        events.push(evObj);
        continue;
      }
      const obj = {};
      for (let i = 0; i < cols.length; i++) obj[cols[i]] = row[i];
      row = obj;
    }
    if (!row || typeof row !== "object") continue;
    const { uuid, event, timestamp, distinct_id } = row;
    let p = row.properties ?? row;
    if (typeof p === "string") { try { p = JSON.parse(p); } catch { throw Error(INCOMPLETE_ROW); } }
    if (!allowed.has(event) || !p || isTestTraffic(p, timestamp) ||
        typeof uuid !== "string" || !uuid || typeof timestamp !== "string" ||
        typeof distinct_id !== "string" || !distinct_id || seen.has(uuid)) continue;
    const rel = p.release;
    if (rel !== lastValidRelease) {
      if (!RELEASE_RE.test(rel)) continue;
      lastValidRelease = rel;
    }
    const t = parseIsoTimestamp(timestamp);
    if (!Number.isFinite(t)) continue;
    seen.add(uuid);
    const evObj = { uuid, event, timestamp, distinct_id, properties: normalizePropertiesFast(p) };
    if (hasExplicitUtcZone(timestamp)) {
      evObj[TS_STR] = timestamp;
      evObj[TS_VAL] = t;
    }
    events.push(evObj);
  }
  events[DEDUPED_UUIDS] = true;
  return { events, skipped: data.length - events.length };
}

// `edge`: findings from the Sentry and MCP edge readers (--sentry, --mcp-edge), already judged
// against their own baseline windows. They join the findings and name causes with the diagnostics.
export function report(current, baseline, {build, diagnostics, edge = []} = {}) {
  const { events, skipped } = rows(current);
  const previous = baseline ? rows(baseline) : null;
  const runs = scoreRuns(events);
  const regression = previous ? regressions(events, previous.events) : null;
  const demand = gaps(events);
  const results = quality(events);
  const funnel = handoffs(events);
  const activity = journeys(events);
  const performance = performanceReport(events);
  const clients = {};
  let missing = 0;
  for (let i = 0; i < events.length; i++) {
    const { event, properties: p } = events[i];
    if (event === "$mcp_tool_call") {
      const family = mcpClient(p.$mcp_client_name);
      const row = clients[family] ??= { calls: 0, continued: 0, rejected: 0, offered: 0 };
      row.calls++;
      if (p.session_evidence === "continued") row.continued++;
      if (p.outcome === "-32602") row.rejected++;
      if (p.outcome === "panel_offered") row.offered++;
    }
    const m = p.missing_events;
    if (Number.isInteger(m) && m > 0 && m <= MAX_MISSING) missing += m;
  }
  const panels = build == null ? null : panelVersions(events, build);
  const chatgpt_voice = panels?.matching ?? voiceSummary(events);
  const trial = experiments(events);
  // Structured findings (scripts/analytics/findings.mjs). `next` keeps data-health notes first,
  // then one line per actionable finding.
  const findingsBase = buildFindings({ events, baseline: previous?.events ?? null, regression, runs, quality: results,
    demand, handoffs: funnel, journeys: activity, performance, experiments: trial, chatgpt_voice });
  const fw = windowOf(events);
  const findings = [...findingsBase, ...(diagnostics && fw ? diagnosticFindings(diagnostics, fw) : []), ...edge];
  // Named causes (scripts/analytics/fault-signatures.mjs): one per fault, from the diagnostics
  // screen and the Sentry and edge findings. Empty when nothing matched a signature.
  const causes = mergeCauses([...(diagnostics?.causes ?? []), ...causesFromFindings(edge)]);
  const next = [];
  if (missing) next.push("Check collector availability and rejected batches. Clients could not confirm delivery of " + missing + " events.");
  if (panels?.stale_or_unknown.runs)
    next.push("Check the ChatGPT tool refresh and retest in a new conversation. " + panels.stale_or_unknown.runs + " runs had a missing or different panel build. Overall totals include them.");
  if (!events.length) next.push("No eligible events. Check the window, release and delivery before interpreting traffic.");
  if (funnel.offered && !funnel.run_started)
    next.push("No linked panel starts. Verify consent, collector origin, call IDs and host delivery before investigating abandonment.");
  for (const c of causes.slice(0, 5)) next.push(`Fault ${c.fault} at stage ${c.stage}` +
    (Object.keys(c.cohort).length ? " for " + Object.entries(c.cohort).map(([k, v]) => k + " " + v).join(", ") : " across all traffic") +
    ` (seen in ${c.sources.join(" and ")}). Reproduce it with npm run faults -- --only ${c.fault} and the matching QA flow before changing code.`);
  const cards = funnel.card_runs, unlinkedCards = Object.values(cards.unlinked).reduce((a, b) => a + b, 0);
  if (unlinkedCards) {
    const [why, n] = Object.entries(cards.unlinked).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
    next.push(`${unlinkedCards} of ${cards.started} card runs carried no call ID; the most common reason is ${why} (${n}). See handoffs.card_runs.unlinked.`);
  }
  for (const f of (diagnostics?.flags ?? []).filter(f => f.advice).slice(0, 3)) next.push(f.advice);
  next.push(...nextSteps(findings));
  if (!next.length) next.push("No priority crossed the evidence threshold. Check coverage before changing defaults.");
  return {
    coverage: { accepted: events.length, skipped, baseline:previous?.events.length ?? null, baseline_skipped:previous?.skipped ?? null,
      window:windowOf(events), baseline_window:previous ? windowOf(previous.events) : null },
    next,
    unconfirmed_events: missing,
    voice: { outcomes: voiceOutcomes(events), coverage: voiceCoverage(events), latency: voiceLatency(events) },
    chatgpt_voice, chatgpt_panels:panels, clients, journeys:activity, handoffs:funnel, runs, quality:results, performance,
    demand, navigation:navigation(events), experiments:trial, regression, findings, causes,
    ...(diagnostics && { diagnostics }),
    interpretation:[
      "A session ID groups requests. A visit ID groups opt-in reports. Neither identifies a person.",
      "Panel offers, observed starts, completed steps, explicit feedback and save acknowledgments answer different questions.",
      "Review flags include possible duplicates and missing detections. Confirm correctness on known fixtures.",
      "Reproduce, add a regression test and compare like-for-like releases. Require approval before publishing.",
    ],
  };
}

// Show the entire handoff without relying on customer traffic.
export function example() {
  const call_id = randomUUID(), visit = randomUUID(), run = randomUUID(), session = randomUUID();
  return [
    ["$mcp_tool_call", { $mcp_tool_name:"find_tool", route:"search", outcome:"matches", top_match:"voice", tool:"none" }],
    ["$mcp_tool_call", { $mcp_tool_name:"read_aloud", route:"direct", outcome:"panel_offered", call_id }],
    ["td_host", { action:"result", call_id }],
    ["td_run_started", { action:"script", call_id, run }],
    ["td_run_finished", { action:"ready", call_id, run, ms:1500, warm:false, backend:"wasm", load_ms:800 }],
    ["td_feedback", { action:"helpful", run }],
    ["td_export", { action:"host_confirmed", run }],
  ].map(([event, p], i) => ({
    event, uuid:randomUUID(), timestamp:new Date(1700000000000 + i * 1000).toISOString(), distinct_id:i < 2 ? session : visit,
    properties:{ release:"deadbeef", tool:"voice", surface:i < 2 ? "mcp" : "panel",
      ...(i < 2 && { $session_id:session, session_evidence:"continued" }), ...p },
  }));
}

if (isMain(import.meta)) {
  const usage = `Usage: npm run analytics:report -- --demo | current.json [baseline.json] [--build APP_BUILD]
           [--findings-out FILE] [--fail-on high|medium|low] [--sentry sentry-issues.json]
           [--mcp-edge cf-mcp.json] [--diagnostics current.json [baseline.json]]
       npm run analytics:report -- --query [--baseline]    print the query for current.json, or for baseline.json
--diagnostics goes last. Use complete JSON event arrays up to 200,000 rows per window.
Exits 1 only when --fail-on finds a regression, 2 on bad input.`;
  guardArgs("analytics:report", usage);
  const args = process.argv.slice(2);
  try {
    if (args[0] === "--query") {
      if (args.length > 2 || args.length === 2 && args[1] !== "--baseline") refuse("--query takes only --baseline.", usage);
      console.log(exportQuery(args[1] === "--baseline"));
      process.exit(0);
    }
    // --sentry <sentry-issues.json> and --mcp-edge <cf-mcp.json>: pulled edge datasets (with meta).
    const edge = [];
    for (const [flag, read] of [["--sentry", sentryFindings], ["--mcp-edge", mcpEdgeFindings]]) {
      const i = args.indexOf(flag);
      if (i < 0) continue;
      const file = args[i + 1];
      if (!file || file.startsWith("--")) refuse(flag + " needs a file.", usage);
      args.splice(i, 2);
      edge.push(...read(readPulled(file)).findings);
    }
    // Last: --diagnostics current.json [baseline.json], the separate aggregate from diagnostics-summary.mjs.
    const d = args.indexOf("--diagnostics");
    const diagFiles = d < 0 ? [] : args.splice(d).slice(1);
    if (d >= 0 && !(diagFiles.length && diagFiles.length <= 2 && diagFiles.every(f => !f.startsWith("--"))))
      refuse("--diagnostics goes last, with one or two files.", usage);
    const diagnostics = diagFiles.length ? diagnosticsSummary(...diagFiles.map(readJson)) : undefined;
    let flags;
    try { flags = takeFindingFlags(args); } catch (error) { refuse(error.message, usage); }
    const build = args.at(-2) === "--build" ? args.pop() : undefined;
    if (build !== undefined) args.pop();
    const demo = args[0] === "--demo", stray = args.slice(demo ? 1 : 0).find(a => a.startsWith("--"));
    if (stray) refuse(stray + " is unknown or out of place.", usage);
    if (!args.length || args.length > 2) refuse("Name one export and at most one baseline.", usage);
    const current = demo ? example() : readJson(args[0]), baseline = args[1] ? readJson(args[1]) : undefined;
    const result = report(current, baseline, {build, diagnostics, edge});
    console.log(JSON.stringify({ source:demo ? "synthetic" : "export", ...result }, null, 2));
    // The named causes ride along, so loop:triage can put fault, cohort and stage in its briefs.
    if (flags.out) await writeFile(flags.out, JSON.stringify({ ...findingsFile(result.findings, result.coverage), causes: result.causes }, null, 2) + "\n");
    const failed = flags.failOn ? failing(result.findings, flags.failOn) : [];
    if (failed.length) {
      console.error(`agent-report: ${failed.length} regressed finding(s) at or above ${flags.failOn}: ` + failed.map(f => f.id).join(", "));
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
