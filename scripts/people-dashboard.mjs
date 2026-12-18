// The top dashboard: what people do with ToolDrawer, in one place. Offline definitions.
// scripts/posthog-publish.mjs saves the new tables and attaches the shared charts by name.
import { pathToFileURL } from "node:url";
import { QA_WINDOWS, outsideQa } from "./analytics/voice-dashboard.mjs";
import { ADOPTION_SQL } from "./posthog-scope.mjs";

export const dashboard = {
  name: "ToolDrawer — what people do",
  description:
    "Start here. How fast each tool gives a first result, what people run, what agents call and where it breaks. " +
    "Excludes local builds, audit probes, debug browsers (?td_debug=1) and known QA windows. Counts are reports, not people.",
};
const scope = `timestamp >= now() - INTERVAL 30 DAY AND ${ADOPTION_SQL} AND ${outsideQa(QA_WINDOWS)}`;
const table = (name, description, query) => ({
  name: "People · " + name,
  description: "Last 30 days. " + description,
  query: { kind: "DataVisualizationNode", source: { kind: "HogQLQuery", query } },
});
const failed = "properties.action IN ('failed','blocked','timeout')";

// New tables saved for this dashboard.
export const insights = [
  table("Runs started, finished and failed by tool",
    "Starts include samples and workflow steps. Finished is any reported ending; ready includes completed steps. A start without an ending is unknown, not failed.",
    `SELECT ifNull(properties.tool,'none') AS app_tool,
      countIf(event='td_run_started') AS started,
      countIf(event='td_run_started' AND properties.action='sample') AS samples,
      countIf(event='td_run_finished') AS finished,
      countIf(event='td_run_finished' AND properties.action IN ('ready','step_complete')) AS ready,
      countIf(event='td_run_finished' AND ${failed}) AS failed,
      round(100*countIf(event='td_run_finished' AND ${failed})/nullIf(countIf(event='td_run_started'),0),1) AS failed_pct,
      uniqIf(distinct_id, event='td_run_started') AS visits, max(timestamp) AS latest
    FROM events WHERE ${scope} AND event IN ('td_run_started','td_run_finished')
    GROUP BY 1 ORDER BY started DESC LIMIT 200`),
  table("MCP tool calls by client and tool",
    "Server-side, so no opt-in is needed. Tool is the resolved destination of open_tool, otherwise the method called. Client names are self-reported or recognized from request headers.",
    `SELECT ifNull(properties.$mcp_client_name,'unknown') AS client, ifNull(properties.tool, properties.$mcp_tool_name) AS tool_name,
      count() AS calls, countIf(properties.outcome='panel_offered') AS panels_offered,
      countIf(toString(properties.$mcp_is_error) = 'true') AS errors, max(timestamp) AS latest
    FROM events WHERE ${scope} AND event='$mcp_tool_call'
    GROUP BY 1,2 ORDER BY calls DESC LIMIT 500`),
];

// Charts defined elsewhere, shown here too. Same saved insight, so there is one definition.
export const shared = [
  "Time to first value · By tool and stage",
  "Time to first value · By client",
  "Time to first value · By device class",
  "Text to Speech · Time to first words by client",
  "Text to Speech · Gaps while streaming",
  "ToolDrawer · Errors by stage",
  "Errors · Stage, reason and host app",
  "ToolDrawer · Starts by tool",
  "MCP · Client families",
];

// Tile order on the dashboard.
export const order = [insights[0].name, insights[1].name, ...shared];

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify({ dashboard, insights, shared }, null, 2));
