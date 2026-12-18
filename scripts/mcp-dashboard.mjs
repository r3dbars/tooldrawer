// Offline PostHog payloads. scripts/posthog-publish.mjs validates and saves them.
import { pathToFileURL } from "node:url";
import { ADOPTION_FILTERS, park } from "./posthog-scope.mjs";
// The native session and tool-quality views remain the source for sequences.
export const dashboard = {
  name: "ToolDrawer MCP activity",
  description:
    "Agent requests and opted-in panel actions. Counts cover different stages. A host can read a resource without displaying it.",
};
const eq = (key, value, operator = "exact") => ({ key, value, operator, type: "event" });
function trend(name, description, event, property, filters = [], math = {}) {
  return {
    name: "MCP · " + name,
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
const panel = [eq("surface", "panel")];
export const insights = [
  ...[["voice", "Text to Speech"], ["transcribe", "Speech to Text"], ["clean-audio", "Audio Enhancer"]]
    .map(([id, title]) => trend(title + " calls", "Direct and open_tool requests by initial input. Rejected requests appear as none. Panel starts are measured separately.",
      call, "audio_start", [eq("audio_tool", id)]))
    // Server events need no opt-in, but no production client called the Audio Enhancer in the 30 days to 2026-12-18.
    .map(def => def.name === "MCP · Audio Enhancer calls"
      ? park(def, "No production MCP call to the Audio Enhancer in the 30 days to 2026-12-18. Restore when calls arrive.") : def),
  trend("Tools called", "Calls by registered MCP method, including rejected requests.", call, "$mcp_tool_name"),
  trend(
    "Client families",
    "The client can report its name or be recognized by its request headers.",
    call,
    "$mcp_client_name",
  ),
  trend("How agents enter", "Search, browse, generic open and direct invocation.", call, "route"),
  trend(
    "Tools requested",
    "Resolves open_tool to the requested destination. Discovery has no destination.",
    call,
    "tool",
    [eq("route", "^(open|direct)$", "regex")],
  ),
  trend("Search results", "Count ready matches and misses separately. Excludes browsing.", call, "outcome", [
    eq("route", "search"),
  ]),
  trend("First search suggestion", "Top result only. Agents can choose a different tool.", call, "top_match", [
    eq("route", "search"),
  ]),
  trend("Inputs provided", "Panel launch, text prefill or video link. Values are excluded.", call, "input_kind", [
    eq("route", "^(open|direct)$", "regex"),
  ]),
  trend(
    "Rejections and failures",
    "Validation categories and RPC errors grouped by reason.",
    call,
    "$mcp_error_message",
    [eq("$mcp_is_error", "true")],
  ),
  trend(
    "Errors by reason",
    "Fixed error codes for failed calls. Error messages are never sent from the server.",
    call,
    "err_code",
    [eq("$mcp_is_error", "true")],
  ),
  trend("Outcome categories", "Panel offers, searches, rejections, tool errors and exceptions.", call, "outcome_category"),
  trend(
    "Request grouping",
    "Continued connections support sequences. Other requests cannot be joined across HTTP calls.",
    call,
    "session_evidence",
  ),
  // $mcp_duration_ms is honest time across awaited I/O, which MCP handlers rarely do, so the
  // Worker clock reads 0 (docs/telemetry.md#worker-clock). Worker CPU and wall time come from
  // Cloudflare instead: npm run telemetry:pull -- cf-worker-timing.
  park(trend(
    "Processing time",
    "95th percentile in milliseconds for RPC handling. Excludes client network and local model time.",
    call,
    "$mcp_tool_name",
    [],
    { math: "p95", math_property: "$mcp_duration_ms" },
  ), "$mcp_duration_ms reads 0: the Worker clock stands still during CPU work and MCP handlers wait on no I/O. Use the cf-worker-timing pull for CPU and wall time."),
  trend(
    "Catalog requests",
    "Client requests for the list of available tools, by edition.",
    "$mcp_tools_list",
    "edition",
  ),
  trend(
    "Panel resources",
    "Host resource reads by outcome. Cached panels can skip a request.",
    "$mcp_resource_read",
    "outcome",
  ),
  trend(
    "Panel notifications",
    "Delivery, repeated payloads, cancellations, handoffs and other host events.",
    "td_host",
    "action",
    panel,
  ),
  trend(
    "Work started inside chat",
    "Includes sample runs and individual workflow steps.",
    "td_run_started",
    "tool",
    panel,
  ),
  trend(
    "In-panel outcomes",
    "Ready, failed, blocked and incomplete workflow steps have different meanings.",
    "td_run_finished",
    "action",
    panel,
  ),
  trend(
    "Save through chat",
    "Request, host response and timeout are separate events.",
    "td_export",
    "action",
    panel,
  ),
];
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify({ dashboard, insights }, null, 2));
