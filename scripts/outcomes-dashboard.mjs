// Offline PostHog payloads. scripts/posthog-publish.mjs validates and saves them.
//
//   node scripts/outcomes-dashboard.mjs   prints them as JSON
import { isMain, readArgs } from "./args.mjs";
import { ADOPTION_FILTERS, PARKED_DETAILED, park } from "./posthog-scope.mjs";
// Offline scripts in scripts/analytics/ remain the source for cross-event joins,
// retry recovery episodes and release regression comparisons.
export const dashboard = {
  name: "ToolDrawer outcomes and quality",
  description:
    "Track what agents try, what goes wrong and how people rate the results. Browser and panel reports require opt-in. Local builds, audit probes and debug browsers are excluded.",
};
const eq = (key, value, operator = "exact") => ({ key, value, operator, type: "event" });
function trend(name, description, event, property, filters = [], math = {}) {
  return {
    name: "Outcomes · " + name,
    description,
    query: {
      kind: "TrendsQuery",
      dateRange: { date_from: "-30d" },
      interval: "day",
      series: [
        {
          kind: "EventsNode",
          event,
          math: "total",
          ...math,
          properties: [...ADOPTION_FILTERS, ...filters],
        },
      ],
      breakdownFilter: { breakdowns: [{ type: "event", property }] },
    },
  };
}
const call = "$mcp_tool_call";
export const insights = [
  trend(
    "Agent intent",
    "Classified task intent from MCP search queries and resolved tool calls. Excludes browse calls; counts requests, not people.",
    call,
    "intent",
    [eq("intent_source", "^(query|tool)$", "regex")],
  ),
  trend(
    "Missing capabilities",
    "MCP calls that found no usable tool: search misses, unavailable tools, unknown tools and unsupported input keys.",
    call,
    "missing_capability",
    [eq("missing_capability", "^(no_match|unavailable|unknown_tool|unknown_input_key)$", "regex")],
  ),
  park(trend(
    "Unmet search intent",
    "Opted-in homepage, library and drawer searches with zero matches, grouped by broad intent category. Query text stays local.",
    "td_action_taken",
    "intent",
    [eq("action", "search_empty"), eq("intent", "^[a-z][a-z0-9_-]{0,39}$", "regex")],
  ), PARKED_DETAILED),
  park(trend(
    "Result feedback",
    "Opted-in helpful and unhelpful votes after a result. Self-selected votes; interpret alongside run volume.",
    "td_feedback",
    "action",
    [eq("action", "^(helpful|unhelpful)$", "regex")],
  ), PARKED_DETAILED),
  park(trend(
    "Unhelpful feedback by tool",
    "Opted-in unhelpful votes grouped by tool. Compare with total starts and votes before ranking tools.",
    "td_feedback",
    "tool",
    [eq("action", "unhelpful")],
  ), PARKED_DETAILED),
  park(trend(
    "Quality check issues",
    "Total flagged issues from opted-in automated output checks, summed per check name.",
    "td_quality",
    "check",
    [eq("action", "checked")],
    { math: "sum", math_property: "issues" },
  ), PARKED_DETAILED),
  park(trend(
    "Return frequency",
    "Opted-in page views grouped by coarse UTC day gap from local storage. Counts views, not unique people or devices.",
    "td_page_viewed",
    "return_band",
    [eq("return_band", "^(first|same_day|week|month|later|unknown)$", "regex")],
  ), PARKED_DETAILED),
  trend(
    "Model load time (p95)",
    "95th percentile model load duration in milliseconds for ready runs that report load_ms.",
    "td_run_finished",
    "tool",
    [eq("action", "ready")],
    { math: "p95", math_property: "load_ms" },
  ),
  trend(
    "Failures by tool",
    "Failed, blocked and timed out runs grouped by tool, from basic and detailed reports. Excludes caller validation errors.",
    "td_run_finished",
    "tool",
    [eq("action", "^(failed|blocked|timeout)$", "regex")],
  ),
  park(trend(
    "Retries by tool",
    "Opted-in explicit retry runs started per tool. Use scripts/analytics/runs.mjs offline for recovery rates.",
    "td_run_started",
    "tool",
    [eq("retry", "true")],
  ), PARKED_DETAILED),
];
if (isMain(import.meta)) {
  readArgs(null, import.meta);
  console.log(JSON.stringify({ dashboard, insights }, null, 2));
}
