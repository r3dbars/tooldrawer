// Count ordered outcomes offline for one complete window of unattributed events.
// node scripts/analytics/ordered-funnel.mjs --input events.json
// Supply a JSON array of {uuid, timestamp (UTC), event, distinct_id, properties}.
// Include release and original audit/debug fields. Runs need surface, tool, view_id,
// run and seq. Weekly summary exports lack this detail. Keep inputs private.
// firstValue includes audio and words. firstPreview counts only first_preview.
// Completion includes intermediate step_complete. Export signals cannot prove a
// saved file. Week means 1–7 UTC days since previous activity, weighted by page
// reports or local invocations. It cannot measure cohort retention.
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { isMain, readArgs, refuse } from "../args.mjs";
import { isTestTraffic } from "../posthog-scope.mjs";
import { eventSchema } from "../../src/worker/event-schema.js";
import { LOCAL_EVENT_LABELS, RETURN_BANDS } from "../../src/worker/local-events.js";
import { MAX_EVENTS } from "./handoffs.mjs";
import { LIVE_TOOL_IDS } from "./tool-labels.mjs";

const present = value => typeof value === "string" && value.trim().length > 0;
const utcTime = /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]00:?00)?$/;
function validTime(timestamp) {
  if (!present(timestamp) || !utcTime.test(timestamp)) return false;
  // PostHog exports UTC with or without a zone. Reject dates that would roll
  // into a different day, including invalid days of a month.
  const time = timestamp.slice(0, 19).replace(" ", "T");
  const date = new Date(time + "Z");
  return Number.isFinite(+date) && date.toISOString().startsWith(time);
}
const offerKey = (release, call) => JSON.stringify([release, call]);
const ratio = (n, d) => d ? n / d : null;
const bands = RETURN_BANDS.filter(band => band !== "unknown");
const recency = () => ({ first: 0, same_day: 0, week: 0, month: 0, later: 0, banded: 0, weekShare: null });

function observeBand(counts, band) {
  if (!bands.includes(band)) return;
  counts[band]++;
  counts.banded++;
  counts.weekShare = counts.week / counts.banded;
}

function group(map, labels, initial) {
  const key = JSON.stringify(labels);
  if (!map.has(key)) map.set(key, { ...labels, ...initial });
  return map.get(key);
}

function summarizeRun(events, rows, offers, dropped) {
  // Arrival timestamps may reflect batching. Only compare sequence within this view.
  const starts = events.filter(p => p.event === "td_run_started");
  if (!starts.length) return dropped.withoutStart++;
  if (starts.length !== 1) return dropped.ambiguousStarts++;
  const start = starts[0];
  const { surface, tool, action, call_id } = start;
  const origin = eventSchema.actions.run_started.includes(action) ? action : "unknown";
  const row = group(rows, { surface, tool, origin }, {
    starts: 0, firstValue: 0, firstPreview: 0, ready: 0, stepComplete: 0, completed: 0, failed: 0, otherEnd: 0,
    missingEnd: 0, ambiguousEnd: 0, requested: 0, browserStarted: 0, hostConfirmed: 0, exported: 0,
  });
  row.starts++;
  const offer = surface === "panel" && present(call_id) && offers.get(offerKey(start.release, call_id));
  const linked = offer && offer.tool === tool;
  if (linked) offer.started = true;
  const after = events.filter(p => p.seq > start.seq);
  const values = after.filter(p => p.event === "td_ttfv" && p.action !== "other" && eventSchema.actions.ttfv.includes(p.action));
  // If a run has duplicate results, use the first by page sequence.
  const first = values.reduce((earliest, p) => !earliest || p.seq < earliest.seq ? p : earliest, null);
  if (first) row.firstValue++;
  if (first?.action === "first_preview") row.firstPreview++;
  const exports = after.filter(p => p.event === "td_export");
  if (exports.some(p => p.action === "requested")) row.requested++;
  const ends = after.filter(p => p.event === "td_run_finished");
  if (!ends.length) return row.missingEnd++;
  if (ends.length !== 1) return row.ambiguousEnd++;
  const end = ends[0];
  if (end.call_id != null && call_id != null && end.call_id !== call_id) return row.ambiguousEnd++;
  if (["failed", "timeout", "blocked"].includes(end.action)) return row.failed++;
  if (!["ready", "step_complete"].includes(end.action)) return row.otherEnd++;
  if (end.action === "ready") row.ready++;
  else row.stepComplete++;
  row.completed++;
  if (linked) offer.completed = true;
  const kept = exports.filter(p => p.seq > end.seq && (p.call_id == null || p.call_id === call_id));
  const browser = kept.some(p => p.action === "browser_started");
  const host = kept.some(p => p.action === "host_confirmed");
  if (browser) row.browserStarted++;
  if (host) row.hostConfirmed++;
  if (browser || host) {
    row.exported++;
    if (linked) offer.exported = true;
  }
}

export function orderedFunnel(events) {
  if (!Array.isArray(events)) throw Error("Expected an event array");
  if (events.length > MAX_EVENTS) throw Error("Supply a smaller complete window");
  const seen = new Map(), runs = new Map(), offers = new Map();
  const rows = new Map(), hosted = new Map(), local = new Map(), webPages = recency();
  const dropped = { invalid: 0, duplicates: 0, unkeyed: 0, withoutStart: 0, ambiguousStarts: 0 };
  for (const item of events) {
    const { uuid, timestamp, event, properties: p } = item ?? {};
    if (!present(p?.release) || !present(uuid) || !present(event) || !validTime(timestamp)) {
      dropped.invalid++;
      continue;
    }
    if (isTestTraffic(p, timestamp) || p.qa_run != null || p.probe != null) continue;
    const visit = item.distinct_id ?? p.distinct_id;
    if (seen.has(uuid)) {
      const prior = seen.get(uuid);
      // Re-delivery can change ingestion time, never the evidence itself.
      if (prior.event !== event || prior.distinct_id !== item.distinct_id ||
          !isDeepStrictEqual(prior.properties, p)) throw Error("Conflicting event IDs");
      dropped.duplicates++;
      continue;
    }
    seen.set(uuid, item);
    if (event === "td_page_viewed" && p.surface === "web" && [false, "false", undefined].includes(p.basic)) {
      observeBand(webPages, p.return_band);
      continue;
    }
    const { release, surface, tool, call_id } = p;
    if (event === "tooldrawer_local_run" && LOCAL_EVENT_LABELS.surface.includes(surface)) {
      if (!LOCAL_EVENT_LABELS.tool.includes(tool)) continue;
      if (![true, false, "true", "false"].includes(p.ok)) {
        dropped.invalid++;
        continue;
      }
      const label = tool === "speak" ? "voice" : tool;
      if (label !== "batch" && !LIVE_TOOL_IDS.includes(label)) continue;
      const row = group(local, { surface, tool: label }, { reported: 0, successful: 0, recency: recency() });
      row.reported++;
      if (p.ok === true || p.ok === "true") row.successful++;
      observeBand(row.recency, p.return_band);
      continue;
    }
    if (!LIVE_TOOL_IDS.includes(tool)) continue;
    if (event === "$mcp_tool_call" && surface === "mcp" && p.outcome_category === "panel" &&
        (p.outcome == null || p.outcome === "panel_offered") && present(call_id)) {
      const key = offerKey(release, call_id);
      const prior = offers.get(key);
      if (!prior) offers.set(key, { tool });
      else if (prior.tool !== tool) prior.tool = null;
      continue;
    }
    if (!["web", "panel"].includes(surface) ||
        !["td_run_started", "td_ttfv", "td_run_finished", "td_export"].includes(event)) continue;
    if (![visit, p.view_id, p.run].every(present) || (p.distinct_id != null && p.distinct_id !== visit) ||
        !Number.isSafeInteger(p.seq) || p.seq < 1 || p.seq > eventSchema.numeric.seq) {
      dropped.unkeyed++;
      continue;
    }
    const key = JSON.stringify([release, surface, tool, visit, p.view_id, p.run]);
    if (!runs.has(key)) runs.set(key, []);
    runs.get(key).push({ event, release, surface, tool, seq: p.seq, action: p.action, call_id });
  }
  for (const events of runs.values()) summarizeRun(events, rows, offers, dropped);
  for (const offer of offers.values()) {
    if (!offer.tool) continue;
    const row = group(hosted, { tool: offer.tool }, { offers: 0, started: 0, completed: 0, exported: 0 });
    row.offers++;
    for (const key of ["started", "completed", "exported"]) if (offer[key]) row[key]++;
    row.completionPerOffer = row.completed / row.offers;
  }
  for (const row of rows.values()) {
    row.completionPerStart = row.completed / row.starts;
    row.exportPerCompletion = ratio(row.exported, row.completed);
  }
  for (const row of local.values()) row.successPerReport = row.successful / row.reported;
  return { traffic: "unattributed", runs: [...rows.values()], hosted: [...hosted.values()],
    local: [...local.values()], webPages, dropped };
}

if (isMain(import.meta)) {
  const { input } = readArgs(null, import.meta, { input: { type: "string" } });
  if (!input) refuse("Supply --input events.json", import.meta);
  try {
    const events = JSON.parse(readFileSync(input, "utf8"));
    console.log(JSON.stringify(orderedFunnel(events), null, 2));
  } catch {
    refuse("Supply a valid, consistent event array of at most " + MAX_EVENTS + " events.", import.meta);
  }
}
