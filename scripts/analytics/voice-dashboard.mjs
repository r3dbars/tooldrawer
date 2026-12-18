// Offline PostHog payloads for Voice playback diagnostics. This script does not read
// credentials, use the network or write to a project. Validate each TrendsQuery with
// query-trends and the SQL insight with the connector's SQL query before saving.
// scripts/analytics/voice.mjs remains the source for per-run release checks.
import { pathToFileURL } from "node:url";

// Signed-in ChatGPT QA reached production analytics without an audit marker. Windows
// come from docs/voice-verification.md and use the same half-open UTC seconds as
// scripts/analytics/voice.mjs. Add later sessions with --qa-window FROM/TO.
export const QA_WINDOWS = [
  ["2026-12-14T20:13:00Z", "2026-12-14T20:14:30Z", "blocked panel"],
  ["2026-12-14T20:14:30Z", "2026-12-14T20:16:55Z", "Nova recipe"],
  ["2026-12-14T20:16:55Z", "2026-12-14T20:19:10Z", "George recipe"],
  ["2026-12-14T20:48:10Z", "2026-12-14T20:51:30Z", "Nova repeat"],
  ["2026-12-14T20:24:00Z", "2026-12-14T20:25:58Z", "retry recipe"],
  ["2026-12-14T21:29:40Z", "2026-12-14T21:30:15Z", "retained panel"],
  ["2026-12-14T21:31:16Z", "2026-12-14T21:34:38Z", "before tool refresh"],
  ["2026-12-14T21:39:51Z", "2026-12-14T21:41:46Z", "Nova after refresh"],
  ["2026-12-14T21:42:16Z", "2026-12-14T21:43:47Z", "George after refresh"],
  ["2026-12-14T21:43:47Z", "2026-12-14T21:44:44Z", "Bella after refresh"],
  ["2026-12-14T21:46:43Z", "2026-12-14T21:47:33Z", "Bella fresh panel"],
  ["2026-12-14T21:49:17Z", "2026-12-14T21:50:20Z", "Bella longer opening"],
  ["2026-12-14T22:25:36Z", "2026-12-14T22:27:36Z", "Nova 04c170b"],
  ["2026-12-14T22:27:42Z", "2026-12-14T22:29:01Z", "George 04c170b"],
  ["2026-12-14T22:29:01Z", "2026-12-14T22:30:17Z", "Bella 04c170b"],
  // Added with --qa-window when the trend tiles were first saved on 2026-12-15.
  ["2026-12-14T23:38:51Z", "2026-12-14T23:41:50Z", "saved session 1"],
  ["2026-12-14T23:41:54Z", "2026-12-14T23:43:21Z", "saved session 2"],
  ["2026-12-14T23:43:24Z", "2026-12-14T23:44:06Z", "saved session 3"],
  ["2026-12-14T23:44:11Z", "2026-12-14T23:45:35Z", "saved session 4"],
  ["2026-12-15T00:29:17Z", "2026-12-15T00:33:44Z", "saved session 5"],
].map(([from, to, label]) => ({ from, to, label }));

const unix = (s) =>
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(s) && new Date(Date.parse(s)).toISOString() === s.slice(0, 19) + ".000Z"
    ? Date.parse(s) / 1000
    : NaN;

export function qaWindow(text) {
  const [from, to, extra] = String(text).split("/");
  const span = unix(to) - unix(from);
  if (extra !== undefined || !(span > 0 && span <= 86400))
    throw Error("Expected FROM/TO as UTC seconds such as 2026-12-15T10:00:00Z, at most one day apart");
  return { from, to, label: "added" };
}

// Timestamp is never null, so this filter cannot drop events with missing properties.
export function outsideQa(windows) {
  const spans = windows.map(
    ({ from, to }) => `(toUnixTimestamp(timestamp) >= ${unix(from)} AND toUnixTimestamp(timestamp) < ${unix(to)})`,
  );
  return "NOT (" + spans.join(" OR ") + ")";
}

const filter = (key, value, operator = "exact") => ({ type: "event", key, value, operator });
const runs = { math: "hogql", math_hogql: "count(DISTINCT properties.run)" };

export function voiceDashboard({ qaWindows = [] } = {}) {
  const windows = [...QA_WINDOWS, ...qaWindows.map((w) => qaWindow(w.from + "/" + w.to))];
  const excluded = [
    filter("release", "local", "is_not"),
    {type:"event", key:"audit_release", operator:"is_not_set"},
    { type: "hogql", key: outsideQa(windows) },
  ];
  const series = (event, filters = [], math = {}, label) => ({
    kind: "EventsNode",
    event: "td_" + event,
    ...(label && { custom_name: label }),
    math: "total",
    ...math,
    properties: [...excluded, filter("tool", "voice"), ...filters],
  });
  const trend = (name, counts, limits, list, breakdowns = []) => ({
    name: "Voice · " + name,
    description: "Counts: " + counts + ". Limits: " + limits,
    query: {
      kind: "TrendsQuery",
      interval: "day",
      dateRange: { date_from: "-30d" },
      series: list,
      ...(breakdowns.length && {
        breakdownFilter: { breakdowns: breakdowns.map((property) => ({ type: "event", property })) },
      }),
    },
  });
  const action = (pattern) => filter("action", pattern, pattern.startsWith("^") ? "regex" : "exact");
  const controls = action("^(paused|resumed|replayed|seek|speed|ended|interrupted|stalled|recovered)$");

  // Order matters: a start after the last block is the recovery clue used by scripts/analytics/voice.mjs.
  const recovery = [
    "SELECT clue, surface, client, count() AS runs FROM (",
    "  SELECT properties.run AS run, any(properties.surface) AS surface, any(properties.client) AS client,",
    "    multiIf(countIf(properties.action = 'started') = 0, 'no start observed',",
    "      maxIf(timestamp, properties.action = 'started') > maxIf(timestamp, properties.action = 'blocked'),",
    "      'started after last block', 'started before last block only') AS clue",
    "  FROM events",
    "  WHERE event = 'td_playback' AND properties.tool = 'voice' AND properties.action IN ('started', 'blocked')",
    "    AND properties.release != 'local' AND properties.audit_release IS NULL AND properties.run IS NOT NULL",
    "    AND timestamp >= now() - INTERVAL 30 DAY AND " + outsideQa(windows),
    "  GROUP BY run",
    "  HAVING countIf(properties.action = 'blocked') > 0",
    ")",
    "GROUP BY clue, surface, client",
    "ORDER BY runs DESC",
  ].join("\n");

  const dashboard = {
    name: "ToolDrawer Voice playback diagnostics",
    description:
      "Opted-in Voice reports from the website and chat panels. Charts count events unless they say runs. A run is a random ID within one visit, never a person, and counts on each day it reports. Excludes release local (development and audit probes), any audit_release and documented signed-in QA windows, which also drops coincident customer events in those minutes. Groups under 30 runs are anecdotal.",
  };
  const insights = [
    trend(
      "Run denominators",
      "distinct Voice runs per day at each stage",
      "These sets overlap and do not form a funnel. A blocked run can also start, and an export needs no playback. Ready includes samples, cached takes and save-only use. Starts without an ending stay unknown. Visits and panels that never opted in are absent.",
      [
        series("run_started", [], runs, "Runs started"),
        series("run_finished", [action("ready")], runs, "Ready"),
        series("run_finished", [action("^(failed|timeout|blocked|empty|cancelled)$")], runs, "Ended without ready"),
        series("playback", [action("started")], runs, "Playback started"),
        series("playback", [action("blocked")], runs, "Playback blocked"),
        series("export", [action("requested")], runs, "Export requested"),
      ],
      ["surface", "client"],
    ),
    trend(
      "Playback starts and blocks",
      "playback events, not runs",
      "One run can start several times and repeat a block on every tap. Older panels report replays and resumes as extra starts. A start means the audio clock advanced or the browser accepted Play. Neither proves sound or listening.",
      [series("playback", [action("^(started|blocked)$")])],
      ["action"],
    ),
    trend(
      "Runs with blocked playback",
      "distinct runs with at least one blocked playback event",
      "Divide by Run denominators for the same surface and client, not by block events. Ready runs include save-only use, so blocked over ready understates the share of Play attempts. Events without a run ID are absent. The release is the Worker's and does not identify the loaded panel.",
      [series("playback", [action("blocked")], runs, "Runs with a block")],
      ["surface", "client"],
    ),
    trend(
      "Blocked playback by player and browser",
      "blocked playback events",
      "Repeated taps inflate these counts. Use Runs with blocked playback for incidence. Player is the path the panel tried. Inside a chat host the browser is the host's web view.",
      [series("playback", [action("blocked")])],
      ["player", "browser"],
    ),
    {
      name: "Voice · Blocked runs that later started",
      description:
        "Counts: distinct runs with at least one block in the last 30 days, by whether a start arrived after the last block. Limits: A later start suggests recovery. Replays and resumes do not count as new starts. We cannot verify audible sound. Late or lost events and runs crossing the window edge can misclassify. Readiness is not checked.",
      query: { kind: "DataVisualizationNode", source: { kind: "HogQLQuery", query: recovery } },
    },
    trend(
      "Recovery clues",
      "distinct runs per day for each clue",
      "No clue proves the person got what they wanted. Voice runs carry no retry link, so a cancellation followed by a new run cannot be joined here. Regeneration can be refinement or frustration. A restored take reuses its earlier run ID.",
      [
        series("run_finished", [action("cancelled")], runs, "Cancelled"),
        series("run_finished", [action("ready"), filter("fallback", "true")], runs, "Ready after GPU fallback"),
        series("run_finished", [action("ready"), filter("regenerated", "true")], runs, "Ready regenerated take"),
        series("artifact", [action("restored")], runs, "Restored take"),
      ],
      ["surface"],
    ),
    trend(
      "Transport controls",
      "control events and distinct runs using each control",
      "Only clients with transport reporting send these. Older releases count some controls as starts. Pause and resume while streaming, a seek while stopped, speed and ended do not prove the clock moved. Ended can follow a jump to the end.",
      [series("playback", [controls], {}, "Control events"), series("playback", [controls], runs, "Runs using control")],
      ["action"],
    ),
    trend(
      "Playback speed",
      "speed change events by rate_pct, where 125 means 1.25x",
      "Every change counts, including a return to 100. Only clients with transport reporting send it. Listening speed does not change the exported file.",
      [series("playback", [action("speed")])],
      ["rate_pct"],
    ),
    trend(
      "GPU fallback by outcome",
      "distinct runs by fallback flag and ending",
      "False means fresh synthesis without a reported fallback. Unset means a cached take or an ending without the flag. Fallback marks a switch to CPU, not its cause. Starts without an ending are absent.",
      [series("run_finished", [], runs, "Runs")],
      ["fallback", "action"],
    ),
    trend(
      "Ready time by fallback",
      "95th percentile milliseconds from run start to ready, by fallback flag",
      "Includes model loading and stops before playback. Cached takes fall under unset. A daily P95 from fewer than 200 runs is exploratory. Never average percentiles across days or groups.",
      [series("run_finished", [action("ready")], { math: "p95", math_property: "ms" })],
      ["fallback"],
    ),
    trend(
      "Export disposition",
      "export events by surface and step",
      "A request and its outcome are separate events, so compare outcomes with requests, not with runs or playback. browser_started means a download began and host_confirmed means the host acknowledged. Neither proves the file reached disk. A request without an outcome stays unknown.",
      [series("export")],
      ["surface", "action"],
    ),
  ];
  return {
    dashboard,
    insights,
    exclusions: { release: "local", audit_release: "any value", qa_windows: windows },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2);
    const qaWindows = [];
    for (let i = 0; i < args.length; i += 2) {
      if (args[i] !== "--qa-window" || args[i + 1] === undefined) throw Error("Unknown argument");
      qaWindows.push(qaWindow(args[i + 1]));
    }
    console.log(JSON.stringify(voiceDashboard({ qaWindows }), null, 2));
  } catch (err) {
    console.error(err.message + "\nUsage: node scripts/analytics/voice-dashboard.mjs [--qa-window FROM/TO ...]");
    process.exitCode = 1;
  }
}
