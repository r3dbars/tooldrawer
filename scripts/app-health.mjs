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

// Diagnostic insights for the td_error, td_model_load, td_panel and td_control events and the
// $mcp_tool_call error fields. Definitions only: replay them with the PostHog connector.
const within = days => `timestamp >= now() - INTERVAL ${days} DAY AND properties.release != 'local'
  AND properties.audit_release IS NULL AND ${outsideQa(QA_WINDOWS)}`;
function insight(dashboard,name,days,description,query) {
  return {dashboards:[dashboard],name,description:`Last ${days} days. `+description,
    query:{kind:"DataVisualizationNode",source:{kind:"HogQLQuery",query}}};
}
// The order a model normally loads in. A cached model reports cache_hit and can skip fetch_done.
export const MODEL_FUNNEL = ["start","fetch_done","verify_done","decode_done","session_created","first_infer","ready"];
const stageColumns = MODEL_FUNNEL.map(s => `countIf(properties.action='${s}') AS ${s}_reports,
      round(quantileIf(0.5)(toFloat(properties.ms), properties.action='${s}')) AS ${s}_p50_ms,
      round(quantileIf(0.95)(toFloat(properties.ms), properties.action='${s}')) AS ${s}_p95_ms`).join(",\n      ");
// Declared MCP argument keys (src/worker/index.js inputSchema). A call's band is its largest argument.
export const MCP_ARG_KEYS = ["text","voice","youtube_url","hint","query","tool_id"];
const BANDS = ["0","1-100","101-1000","1001-10000",">10000"];
const bandList = "[" + BANDS.map(b => `'${b}'`).join(",") + "]";
const bandRank = "arrayMax([" + MCP_ARG_KEYS.map(k => `indexOf(${bandList}, ifNull(properties.arg_${k}_band, ''))`).join(", ") + "])";
// Booleans can arrive typed or as text. Compare their text form.
const isTrue = key => `toString(properties.${key}) = 'true'`;
const isFalse = key => `toString(properties.${key}) = 'false'`;
export const diagnostics = [
  insight(outcomes,"Errors · Stage, reason and host app",7,"Every td_error, including basic card diagnostics. Stage is where it failed and reason is the fixed error code. Messages are not shown here.",
    `SELECT properties.action AS stage, ifNull(properties.err_code,'unknown') AS reason, ifNull(properties.host_app,'unknown') AS host,
      count() AS errors, count(DISTINCT distinct_id) AS visits, count(DISTINCT properties.tool) AS tools,
      countIf(${isFalse("online")}) AS offline, argMax(properties.app_build, timestamp) AS latest_build, max(timestamp) AS latest
    FROM events WHERE ${within(7)} AND event='td_error'
    GROUP BY 1,2,3 ORDER BY errors DESC LIMIT 1000`),
  insight(outcomes,"Models · Loading stages by engine and host app",30,"Reports reaching each stage with median and 95th percentile time spent in that stage. Backend is the engine at each report, so a GPU load that fell back counts under both. Cached models can skip fetch_done.",
    `SELECT ifNull(properties.model_id,'other') AS model, ifNull(properties.backend,'unknown') AS engine, ifNull(properties.host_app,'unknown') AS host,
      ${stageColumns},
      round(quantileIf(0.5)(toFloat(properties.load_ms), properties.action='ready')) AS load_p50_ms,
      round(quantileIf(0.95)(toFloat(properties.load_ms), properties.action='ready')) AS load_p95_ms,
      countIf(properties.action='cache_hit') AS cache_hit, countIf(properties.action='failed') AS failed,
      countIf(properties.action='fallback') AS fallback, countIf(properties.action='cancelled') AS cancelled
    FROM events WHERE ${within(30)} AND event='td_model_load'
    GROUP BY 1,2,3 ORDER BY start_reports DESC LIMIT 500`),
  insight(outcomes,"Models · GPU to CPU fallback by GPU vendor and platform",30,"Share of model loads that started on WebGPU and fell back. GPU vendor is unknown until the page picks a backend.",
    `SELECT ifNull(properties.gpu_vendor,'unknown') AS gpu, ifNull(properties.platform,'unknown') AS os,
      countIf(properties.action='start' AND properties.backend='webgpu') AS gpu_loads,
      countIf(properties.action='fallback') AS fallbacks,
      round(100*countIf(properties.action='fallback')/nullIf(countIf(properties.action='start' AND properties.backend='webgpu'),0),1) AS fallback_pct,
      countIf(properties.action='ready' AND properties.backend='webgpu') AS gpu_ready,
      countIf(properties.action='ready' AND properties.backend!='webgpu') AS cpu_ready
    FROM events WHERE ${within(30)} AND event='td_model_load'
    GROUP BY 1,2 ORDER BY gpu_loads DESC LIMIT 200`),
  insight(mcp,"Panels · Host handshake and mode by host app",30,"A handshake that never reports an ending is missing, not failed. Mode counts each reported mode change. Host app is derived from the panel's origin and user agent.",
    `SELECT ifNull(properties.host_app,'unknown') AS host,
      countIf(properties.action='mount') AS mounts, countIf(properties.action='handshake_start') AS handshakes,
      countIf(properties.action='handshake_ok') AS ok, countIf(properties.action='handshake_failed') AS failed,
      countIf(properties.action='handshake_timeout') AS timed_out,
      round(100*countIf(properties.action='handshake_ok')/nullIf(countIf(properties.action='handshake_start'),0),1) AS ok_pct,
      round(quantileIf(0.5)(toFloat(properties.handshake_ms), properties.action='handshake_ok')) AS median_handshake_ms,
      round(quantileIf(0.95)(toFloat(properties.handshake_ms), properties.action='handshake_ok')) AS p95_handshake_ms,
      countIf(properties.action='mode' AND properties.mode='restricted') AS restricted_mode,
      countIf(properties.action='mode' AND properties.mode='full') AS full_mode,
      countIf(properties.action='mode' AND properties.mode='standalone') AS standalone_mode
    FROM events WHERE ${within(30)} AND event='td_panel'
    GROUP BY 1 ORDER BY mounts DESC`),
  insight(usage,"Controls · Most used per tool",30,"Opted-in detailed reports only. A drag or an editing session counts once. Repeat taps count each time.",
    `SELECT ifNull(properties.tool,'none') AS app_tool, properties.action AS control, count() AS uses,
      count(DISTINCT properties.view_id) AS views, count(DISTINCT properties.run) AS runs,
      ifNull(properties.surface,'unknown') AS app_surface
    FROM events WHERE ${within(30)} AND event='td_control'
    GROUP BY 1,2,6 ORDER BY app_tool, uses DESC LIMIT 2000`),
  insight(mcp,"MCP · Call errors by reason and argument size",30,"Failed calls only. Size is the band of the largest declared argument: string or array length, or object key count. Values are never sent.",
    `SELECT tool_name, reason, category, if(band_rank=0,'none',arrayElement(${bandList}, band_rank)) AS arg_size, count() AS calls
    FROM (SELECT properties.$mcp_tool_name AS tool_name, ifNull(properties.err_code,'unknown') AS reason,
      ifNull(properties.outcome_category,'other') AS category, ${bandRank} AS band_rank
      FROM events WHERE ${within(30)} AND event='$mcp_tool_call' AND ${isTrue("$mcp_is_error")})
    GROUP BY 1,2,3,4 ORDER BY calls DESC LIMIT 1000`),
  insight(mcp,"MCP · Latency and error rate by tool",30,"Server handling time only, which Workers often report as 0 ms. Excludes client network and local model time.",
    `SELECT properties.$mcp_tool_name AS tool_name, count() AS calls, countIf(${isTrue("$mcp_is_error")}) AS errors,
      round(100*countIf(${isTrue("$mcp_is_error")})/count(),1) AS error_pct,
      round(quantile(0.5)(toFloat(properties.$mcp_duration_ms))) AS median_ms,
      round(quantile(0.95)(toFloat(properties.$mcp_duration_ms))) AS p95_ms
    FROM events WHERE ${within(30)} AND event='$mcp_tool_call'
    GROUP BY 1 ORDER BY calls DESC`),
];
// Time to first value (td_ttfv, basic) and Text to Speech start and continuity.
// Baseline from the last 7 days before td_ttfv existed (playback started ms, tool voice):
// first sound p50 0.37 s in ChatGPT desktop; p50 3.6 s, p90 8.9 s in the Claude iPhone app;
// 8.7 to 16 s in the Grok iPhone app on the CPU path.
export const TTFV_BASELINE = "Baseline before td_ttfv (7 days, Text to Speech first sound): ChatGPT desktop p50 0.37 s; Claude iPhone p50 3.6 s, p90 8.9 s; Grok iPhone on the CPU path 8.7 to 16 s.";
const ttfvColumns = `count() AS inputs, count(DISTINCT properties.tool) AS tools,
      round(quantile(0.5)(toFloat(properties.ttfv_ms))) AS p50_ms,
      round(quantile(0.9)(toFloat(properties.ttfv_ms))) AS p90_ms,
      round(quantileIf(0.5)(toFloat(properties.ttfv_ms), ${isTrue("warm")})) AS warm_p50_ms,
      round(quantileIf(0.5)(toFloat(properties.ttfv_ms), ${isFalse("warm")})) AS cold_p50_ms,
      round(quantileIf(0.9)(toFloat(properties.ttfv_ms), ${isFalse("warm")})) AS cold_p90_ms,
      countIf(${isFalse("warm")}) AS cold, countIf(${isFalse("warm")} AND ${isTrue("cache")}) AS cold_from_cache`;
// Bands for the count of gaps and the longest gap of one streamed run.
export const GAP_COUNT_BANDS = ["0", "1", "2-3", "4-10", ">10"];
export const GAP_MS_BANDS = ["0", "1-99", "100-499", "500-1999", "2000-9999", ">=10000"];
const gapCount = `multiIf(toFloat(properties.gaps)=0,'0',toFloat(properties.gaps)=1,'1',toFloat(properties.gaps)<=3,'2-3',toFloat(properties.gaps)<=10,'4-10','>10')`;
const gapMs = `multiIf(toFloat(properties.gap_max_ms)=0,'0',toFloat(properties.gap_max_ms)<100,'1-99',toFloat(properties.gap_max_ms)<500,'100-499',toFloat(properties.gap_max_ms)<2000,'500-1999',toFloat(properties.gap_max_ms)<10000,'2000-9999','>=10000')`;
const streamedVoice = `event='td_run_finished' AND properties.tool='voice' AND properties.gaps IS NOT NULL`;
export const ttfv = [
  insight(outcomes,"Time to first value · By tool and stage",30,"Basic diagnostics, on by default. One report per input: from the file, text, sample or prefilled request to the first useful result (first words, first audio, preview, result, captions or saved file). Warm means the model was already loaded in the page; cold_from_cache counts cold starts whose model bytes came from the browser cache. "+TTFV_BASELINE,
    `SELECT properties.tool AS app_tool, properties.action AS stage, ${ttfvColumns}
    FROM events WHERE ${within(30)} AND event='td_ttfv'
    GROUP BY 1,2 ORDER BY inputs DESC LIMIT 500`),
  insight(outcomes,"Time to first value · By client",30,"Host app is derived from the page's origin and user agent; browser means the website. Input kind separates prefilled chat requests from files, samples and typed text. "+TTFV_BASELINE,
    `SELECT ifNull(properties.host_app,'unknown') AS host, ifNull(properties.input_kind,'other') AS input, ${ttfvColumns}
    FROM events WHERE ${within(30)} AND event='td_ttfv'
    GROUP BY 1,2 ORDER BY inputs DESC LIMIT 500`),
  insight(outcomes,"Time to first value · By device class",30,"Device class and platform come from the user agent. Compare cold starts across devices; warm starts show the device's own speed. "+TTFV_BASELINE,
    `SELECT ifNull(properties.device_class,'other') AS device, ifNull(properties.platform,'other') AS os, ifNull(properties.backend,'unknown') AS engine, ${ttfvColumns}
    FROM events WHERE ${within(30)} AND event='td_ttfv'
    GROUP BY 1,2,3 ORDER BY inputs DESC LIMIT 500`),
  insight(outcomes,"Text to Speech · Time to first words by client",30,"first_ms is when the first sentence's audio exists (run_finished, ready runs). started_ms is when playback actually started (playback started). ttfv_ms is the same moment measured from Generate, prefill or sample. "+TTFV_BASELINE,
    `SELECT ifNull(properties.host_app,'unknown') AS host,
      countIf(event='td_run_finished') AS ready_runs,
      round(quantileIf(0.5)(toFloat(properties.first_ms), event='td_run_finished')) AS first_p50_ms,
      round(quantileIf(0.9)(toFloat(properties.first_ms), event='td_run_finished')) AS first_p90_ms,
      countIf(event='td_playback') AS starts,
      round(quantileIf(0.5)(toFloat(properties.ms), event='td_playback')) AS started_p50_ms,
      round(quantileIf(0.9)(toFloat(properties.ms), event='td_playback')) AS started_p90_ms,
      countIf(event='td_ttfv') AS first_audio,
      round(quantileIf(0.5)(toFloat(properties.ttfv_ms), event='td_ttfv')) AS ttfv_p50_ms,
      round(quantileIf(0.9)(toFloat(properties.ttfv_ms), event='td_ttfv')) AS ttfv_p90_ms
    FROM events WHERE ${within(30)} AND properties.tool='voice' AND (
      (event='td_run_finished' AND properties.action='ready') OR
      (event='td_playback' AND properties.action='started') OR
      (event='td_ttfv' AND properties.action='first_audio'))
    GROUP BY 1 ORDER BY starts DESC LIMIT 200`),
  insight(outcomes,"Text to Speech · Gaps while streaming",30,"Streamed runs only. A gap is a buffering stall or a phrase that arrived after the previous one ended. Bands of gaps per run, with the longest gap's median and p90.",
    `SELECT ifNull(properties.host_app,'unknown') AS host, ${gapCount} AS gap_count, count() AS runs,
      round(quantile(0.5)(toFloat(properties.gap_max_ms))) AS longest_p50_ms,
      round(quantile(0.9)(toFloat(properties.gap_max_ms))) AS longest_p90_ms,
      round(quantile(0.5)(toFloat(properties.gap_ms))) AS total_p50_ms
    FROM events WHERE ${within(30)} AND ${streamedVoice}
    GROUP BY 1,2 ORDER BY host, indexOf(['${GAP_COUNT_BANDS.join("','")}'], gap_count)`),
  insight(outcomes,"Text to Speech · Longest gap distribution",30,"Streamed runs only, banded by the longest single gap in milliseconds. 0 means continuous playback.",
    `SELECT ifNull(properties.host_app,'unknown') AS host, ${gapMs} AS longest_gap, count() AS runs,
      round(avg(toFloat(properties.gaps)),2) AS mean_gaps
    FROM events WHERE ${within(30)} AND ${streamedVoice}
    GROUP BY 1,2 ORDER BY host, indexOf(['${GAP_MS_BANDS.join("','")}'], longest_gap)`),
];
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(JSON.stringify([...health, ...diagnostics, ...ttfv]));
