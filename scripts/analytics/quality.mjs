// Offline aggregation of exported PostHog td_quality and td_feedback events.
// Reads only the array it is given and returns aggregate counts per allowlisted
// tool and check: never uuids, distinct ids, timestamps or free-form strings.
import { TOOLS_CATALOG } from "../../src/worker/catalog.js";
import { eventSchema } from "../../src/worker/observability.js";
import { eventTime, DEDUPED_UUIDS } from "./journeys.mjs";

export const LIVE_TOOLS = Object.freeze(TOOLS_CATALOG.filter((t) => t.status === "live").map((t) => t.id));
const DEFAULT_MAX_COUNT = 1_000_000;
const FEEDBACK_ACTIONS = new Set(["helpful", "unhelpful"]);

const str = (v) => (typeof v === "string" && v.length > 0 ? v : undefined);
const bounded = (v, max) => Number.isSafeInteger(v) && v >= 0 && v <= max;
const round = (x) => Math.round(x * 10000) / 10000;

function allowlist(values) {
  const out = new Set();
  if (!values || typeof values[Symbol.iterator] !== "function") return out;
  for (const v of values) if (typeof v === "string" && v.length > 0) out.add(v);
  return out;
}

const DEFAULT_TOOLS_SET = allowlist(LIVE_TOOLS);
const DEFAULT_CHECKS = eventSchema.options.check;
const DEFAULT_CHECKS_SET = allowlist(DEFAULT_CHECKS);

/**
 * Aggregate td_quality ('checked') items/issues by allowlisted tool and check,
 * plus td_feedback ('helpful' / 'unhelpful') counts by allowlisted tool.
 *
 * @param {Array<{event:string, properties:object, distinct_id:string, uuid:string, timestamp:string}>} events
 * @param {{tools?: Iterable<string>, checks?: Iterable<string>}} [options]
 */
export function quality(events, { tools = LIVE_TOOLS, checks = DEFAULT_CHECKS } = {}) {
  const allowedTools = tools === LIVE_TOOLS ? DEFAULT_TOOLS_SET : allowlist(tools);
  const allowedChecks = checks === DEFAULT_CHECKS ? DEFAULT_CHECKS_SET : allowlist(checks);
  const maxItems = eventSchema.numeric?.items ?? DEFAULT_MAX_COUNT;
  const maxIssues = eventSchema.numeric?.issues ?? DEFAULT_MAX_COUNT;

  const excluded = {
    invalid: 0,
    duplicate_events: 0,
    unlisted_tool: 0,
    unlisted_check: 0,
  };
  const listIn = Array.isArray(events) ? events : [];
  const seen = listIn[DEDUPED_UUIDS] === true ? null : new Set();
  const checkRows = new Map();
  const feedbackRows = new Map();
  const totals = {
    checks: { events: 0, with_issues: 0, items: 0, issues: 0 },
    feedback: { helpful: 0, unhelpful: 0, total: 0 },
  };

  for (let idx = 0; idx < listIn.length; idx++) {
    const e = listIn[idx];
    const kind = e?.event;
    if (kind !== "td_quality" && kind !== "td_feedback") continue;

    const p = e.properties;
    const uuid = str(e.uuid);
    const visit = str(e.distinct_id);
    const ts = str(e.timestamp);
    if (
      !p ||
      typeof p !== "object" ||
      Array.isArray(p) ||
      !uuid ||
      !visit ||
      !ts ||
      (p.distinct_id !== undefined && p.distinct_id !== visit) ||
      !Number.isFinite(eventTime(e))
    ) {
      excluded.invalid++;
      continue;
    }

    if (typeof p.tool !== "string") {
      excluded.invalid++;
      continue;
    }
    if (!allowedTools.has(p.tool)) {
      excluded.unlisted_tool++;
      continue;
    }

    if (kind === "td_quality") {
      if (p.action !== "checked" || typeof p.check !== "string") {
        excluded.invalid++;
        continue;
      }
      if (!allowedChecks.has(p.check)) {
        excluded.unlisted_check++;
        continue;
      }
      if (!bounded(p.items, maxItems) || !bounded(p.issues, maxIssues)) {
        excluded.invalid++;
        continue;
      }
      if (seen) {
        if (seen.has(uuid)) {
          excluded.duplicate_events++;
          continue;
        }
        seen.add(uuid);
      }

      const key = p.tool + "\u0000" + p.check;
      let row = checkRows.get(key);
      if (!row) {
        row = { tool: p.tool, check: p.check, events: 0, with_issues: 0, items: 0, issues: 0 };
        checkRows.set(key, row);
      }
      row.events++;
      if (p.issues > 0) row.with_issues++;
      row.items += p.items;
      row.issues += p.issues;

      totals.checks.events++;
      if (p.issues > 0) totals.checks.with_issues++;
      totals.checks.items += p.items;
      totals.checks.issues += p.issues;
      continue;
    }

    if (typeof p.action !== "string" || !FEEDBACK_ACTIONS.has(p.action)) {
      excluded.invalid++;
      continue;
    }
    if (seen) {
      if (seen.has(uuid)) {
        excluded.duplicate_events++;
        continue;
      }
      seen.add(uuid);
    }

    let row = feedbackRows.get(p.tool);
    if (!row) {
      row = { tool: p.tool, helpful: 0, unhelpful: 0, total: 0 };
      feedbackRows.set(p.tool, row);
    }
    row[p.action]++;
    row.total++;
    totals.feedback[p.action]++;
    totals.feedback.total++;
  }

  const checkOut = [...checkRows.values()]
    .map((r) => ({ ...r, issues_per_item: r.items > 0 ? round(r.issues / r.items) : null }))
    .sort((a, b) => a.tool.localeCompare(b.tool) || a.check.localeCompare(b.check));

  const feedbackOut = [...feedbackRows.values()]
    .map((r) => ({ ...r, helpful_rate: r.total > 0 ? round(r.helpful / r.total) : null }))
    .sort((a, b) => a.tool.localeCompare(b.tool));

  return { checks: checkOut, feedback: feedbackOut, totals, excluded };
}
