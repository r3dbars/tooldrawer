// Offline definitions for the live PostHog dashboards. Aggregate labels only.
import { QA_WINDOWS, outsideQa } from "./voice-dashboard.mjs";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";
import { pathToFileURL } from "node:url";
const scope = `timestamp >= now() - INTERVAL 30 DAY AND properties.release != 'local'
  AND properties.audit_release IS NULL AND ${outsideQa(QA_WINDOWS)}`;
const tools = TOOLS_CATALOG.filter(t=>t.status==="live").map(t=>t.id);
if (!tools.every(id=>/^[a-z0-9-]+$/.test(id))) throw Error("Unexpected tool ID");
const usage = 2504998, mcp = 2505016, outcomes = 2505563;
function table(dashboard,name,description,query) {
  return {dashboards:[dashboard],name,description:"Last 30 days. "+description,
    query:{kind:"DataVisualizationNode",source:{kind:"HogQLQuery",query}}};
}
export const health = [
  table(usage,"All tools · Observed activity","Includes samples. Zero means no report received. A server call and a panel run are independent observations.",
    `SELECT catalog.tool_id, data.calls, data.opens, data.web_runs, data.panel_runs, data.ready, data.exports
    FROM (SELECT arrayJoin(['${tools.join("','")}']) AS tool_id) catalog
    LEFT JOIN (SELECT properties.tool AS app_tool, countIf(event='$mcp_tool_call') AS calls,
      countIf(event='td_tool_opened') AS opens,
      countIf(event='td_run_started' AND properties.surface='web') AS web_runs,
      countIf(event='td_run_started' AND properties.surface='panel') AS panel_runs,
      countIf(event='td_run_finished' AND properties.action='ready') AS ready,
      countIf(event='td_export' AND properties.action='requested') AS exports
    FROM events WHERE ${scope} GROUP BY 1) data ON catalog.tool_id=data.app_tool ORDER BY catalog.tool_id`),
  table(mcp,"MCP · Calls by client, tool and outcome","Includes rejected calls. Unknown clients stay unattributed. A panel offer does not prove the card opened.",
    `SELECT properties.$mcp_client_name AS host, properties.client_evidence AS evidence, properties.$mcp_tool_name AS requested,
      properties.tool AS resolved, properties.outcome AS result, count() AS calls,
      round(quantile(0.95)(toFloat(properties.$mcp_duration_ms))) AS p95_ms, max(timestamp) AS latest
    FROM events WHERE ${scope} AND event='$mcp_tool_call' GROUP BY 1,2,3,4,5 ORDER BY latest DESC LIMIT 2000`),
  table(mcp,"MCP · Server and panel signals","Check freshness independently. Panel events require consent and a supported origin. Requests are not installations.",
    `SELECT if(event='td_host',properties.client,properties.$mcp_client_name) AS host, event AS signal,
       if(event='td_host',properties.action,properties.outcome) AS result, count() AS reports,max(timestamp) AS latest
    FROM events WHERE ${scope} AND event IN ('$mcp_initialize','$mcp_tools_list','$mcp_tool_call','$mcp_resources_list','$mcp_resource_read','td_host')
    GROUP BY 1,2,3 ORDER BY latest DESC`),
  table(usage,"Web and panels · Actions by tool","Includes discovery, setup, interactions, demos, errors and save outcomes. A browser save click cannot confirm a saved file.",
    `SELECT properties.surface AS app_surface, properties.client AS host, properties.tool AS app_tool,
      event AS signal, properties.action AS action_name, properties.target AS destination,
      count() AS reports, count(DISTINCT distinct_id) AS visits, max(timestamp) AS latest
    FROM events WHERE ${scope} AND event IN ('td_action_taken','td_interaction','td_lifecycle','td_demo','td_issue','td_export','td_artifact','td_tool_opened','td_page_viewed')
    GROUP BY 1,2,3,4,5,6 ORDER BY latest DESC LIMIT 2000`),
  table(outcomes,"Outcomes · Failures and missing endings","Starts older than one hour, excluding sample and step starts. Unknown endings include closed pages, revocations and lost events.",
    `SELECT build, app_tool, app_surface, count() AS starts, countIf(failed>0) AS failures,
      countIf(finished=0) AS no_ending, round(100*countIf(failed>0)/count(),1) AS failed_pct
    FROM (SELECT properties.run AS run_id, properties.tool AS app_tool, properties.surface AS app_surface,
      argMin(properties.release,timestamp) AS build, countIf(event='td_run_finished') AS finished,
      countIf(event='td_run_finished' AND properties.action IN ('blocked','timeout','failed')) AS failed
      FROM events WHERE ${scope} AND properties.run IS NOT NULL AND event IN ('td_run_started','td_run_finished')
      GROUP BY 1,2,3 HAVING countIf(event='td_run_started' AND properties.action NOT IN ('sample','step') AND timestamp<now()-INTERVAL 1 HOUR)>0)
    GROUP BY 1,2,3 ORDER BY starts DESC LIMIT 1000`),
  table(usage,"Delivery · Missing client events","Sequence gaps within reported views. Includes gaps at the start of the window. Entirely silent views and lost final batches are invisible.",
    `SELECT app_surface,host,os,count() AS views, sum(observed) AS received,
      sum(last_number-observed) AS gaps, sum(reported) AS client_loss_hints, max(latest) AS last_seen
    FROM (SELECT properties.view_id AS view_key, properties.surface AS app_surface, argMax(properties.client, properties.seq) AS host, properties.platform AS os,
      count(DISTINCT properties.seq) AS observed, max(toFloat(properties.seq)) AS last_number,
      sum(toFloat(properties.missing_events)) AS reported, max(timestamp) AS latest
      FROM events WHERE ${scope} AND properties.view_id IS NOT NULL AND properties.seq IS NOT NULL
      GROUP BY 1,2,4)
    GROUP BY 1,2,3 ORDER BY gaps DESC`),
];
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(JSON.stringify(health));
