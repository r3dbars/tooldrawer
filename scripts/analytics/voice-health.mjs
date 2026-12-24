// Rebuild the SQL tiles on the existing Voice dashboard. Never sends events.
//
//   node scripts/analytics/voice-health.mjs   prints them as JSON. scripts/posthog-publish.mjs saves them.
import { ADOPTION_SQL } from "../posthog-scope.mjs";
import { isMain, readArgs } from "../args.mjs";

const scope = `timestamp >= now() - INTERVAL 30 DAY AND ${ADOPTION_SQL}`;
const voice = scope + " AND properties.tool = 'voice'";
const byDevice = "properties.surface AS app_surface, properties.client AS host, properties.platform AS os";
function tile(name, description, query) {
  return {name:"Voice · " + name, description, query:{kind:"DataVisualizationNode",source:{kind:"HogQLQuery",query}}};
}
export const health = [
  tile("Last signal by client", "Last 30 days. Host is the reporting client. MCP family is the caller reported at setup, when available. Each card view can produce many signals.",
    `SELECT if(event = '$mcp_tool_call', 'server', properties.surface) AS source,
      if(event = '$mcp_tool_call', properties.$mcp_client_name, properties.client) AS host,
      properties.mcp_family AS mcp_family, properties.platform AS os, properties.device_class AS device_family,
      event AS signal, properties.action AS stage, count() AS reports,
      count(DISTINCT properties.view_id) AS views, max(timestamp) AS last_seen
    FROM events WHERE ${scope} AND
      ((event = '$mcp_tool_call' AND properties.$mcp_tool_name = 'read_aloud')
       OR (properties.tool = 'voice' AND event IN ('td_host','td_run_started','td_voice_load','td_run_finished','td_playback','td_export')))
    GROUP BY 1,2,3,4,5,6,7 ORDER BY last_seen DESC`),
  tile("Time to first audio", "Last 30 days. First timed playback start per run. The player clock cannot confirm audible sound.",
    `SELECT app_surface, host, os, player_kind, count() AS runs,
      round(quantile(0.5)(delay_ms)) AS median_ms, round(quantile(0.95)(delay_ms)) AS p95_ms
    FROM (SELECT properties.run AS run_id, ${byDevice}, argMin(properties.player,timestamp) AS player_kind,
      argMin(toFloat(properties.ms), timestamp) AS delay_ms
      FROM events WHERE ${voice} AND event='td_playback' AND properties.action='started'
      AND properties.ms IS NOT NULL AND properties.run IS NOT NULL GROUP BY 1,2,3,4)
    GROUP BY 1,2,3,4 ORDER BY runs DESC`),
  tile("Model loading and failures", "Last 30 days. Milestones overlap. MB is the largest observed model size and may include cached bytes. Some clients only report loading and ready.",
    `SELECT ${byDevice}, properties.action AS milestone, count(DISTINCT properties.run) AS runs,
      max(toFloat(properties.mb)) AS max_mb, round(quantile(0.5)(toFloat(properties.ms))) AS median_ms
    FROM events WHERE ${voice} AND event='td_voice_load' GROUP BY 1,2,3,4 ORDER BY runs DESC`),
  tile("Generation by device and engine", "Last 30 days. Run outcomes with first generated audio and total stall time. Cached takes may have no engine.",
    `SELECT ${byDevice}, properties.backend AS engine, properties.execution AS runtime, properties.action AS result,
      properties.problem AS problem_kind, count(DISTINCT properties.run) AS runs,
      round(quantile(0.5)(toFloat(properties.download_ms))) AS median_download_ms,
      round(quantile(0.5)(toFloat(properties.init_ms))) AS median_init_ms,
      round(quantile(0.5)(toFloat(properties.first_ms))) AS median_first_chunk_ms,
      sum(toFloat(properties.stalls)) AS stalls, sum(toFloat(properties.stall_ms)) AS buffering_ms
    FROM events WHERE ${voice} AND event='td_run_finished' GROUP BY 1,2,3,4,5,6,7 ORDER BY runs DESC`),
  tile("Playback and save outcomes", "Last 30 days. Events can repeat within a run. Dialog, approval and host request are intermediate steps. Only host_confirmed means the chat app acknowledged the save.",
    `SELECT ${byDevice}, event AS signal, properties.action AS outcome_label,
      count() AS reports, count(DISTINCT properties.run) AS runs, max(timestamp) AS last_seen
    FROM events WHERE ${voice} AND event IN ('td_playback','td_export')
    GROUP BY 1,2,3,4,5 ORDER BY reports DESC`),
  tile("Generation speed by hardware", "30 days of fresh synthesis. 1× keeps up with normal playback. CPU and memory are browser estimates. Blank means unavailable.",
    `SELECT ${byDevice}, properties.device_class AS device_family, properties.cores AS core_band,
      properties.ram AS memory_band, properties.gpu AS gpu_api, properties.backend AS engine,
      if(toFloat(properties.audio_s) < 5, 'under 5s', '5s or more') AS duration_band,
      count(DISTINCT properties.run) AS runs,
      round(quantile(0.5)(toFloat(properties.generation_pct))/100,2) AS median_speed_x,
      round(quantile(0.5)(toFloat(properties.first_ms))) AS median_first_ms
    FROM events WHERE ${voice} AND event='td_run_finished' AND properties.action='ready'
      AND properties.generation_pct IS NOT NULL
    GROUP BY 1,2,3,4,5,6,7,8,9 ORDER BY runs DESC LIMIT 100`),
  tile("Listening controls and skips", "Last 30 days. Counts actions and distinct runs. Position and jump distance are rounded seconds.",
    `SELECT ${byDevice}, properties.action AS control, properties.direction AS direction,
      toFloat(properties.rate_pct)/100 AS speed_x, count() AS actions, count(DISTINCT properties.run) AS runs,
      round(quantile(0.5)(toFloat(properties.position_s))) AS median_position_s,
      round(quantile(0.5)(toFloat(properties.jump_s))) AS median_jump_s
    FROM events WHERE ${voice} AND event='td_playback'
      AND properties.action IN ('paused','resumed','replayed','speed','seek','ended')
    GROUP BY 1,2,3,4,5,6 ORDER BY actions DESC LIMIT 100`),
];
if (isMain(import.meta)) {
  readArgs(null, import.meta);
  console.log(JSON.stringify(health));
}
