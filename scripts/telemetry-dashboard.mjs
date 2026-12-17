// Offline PostHog MCP payloads. This script does not read credentials or write to a project.
// Run each query through query-trends before saving its insight in the target project.
const filter = (key, value, operator = "exact") => ({ type: "event", key, value, operator });
const production = filter("release", "local", "is_not");

function tile(name, description, event, property, filters = [], aggregate = {}) {
  const series = {
    kind: "EventsNode",
    event: "td_" + event,
    math: "total",
    ...aggregate,
    properties: [production, ...filters],
  };
  return {
    name: "ToolDrawer · " + name,
    description,
    query: {
      kind: "TrendsQuery",
      interval: "day",
      dateRange: { date_from: "-30d" },
      series: [series],
      breakdownFilter: { breakdowns: [{ type: "event", property }] },
    },
  };
}

const dashboard = {
  name: "ToolDrawer usage and reliability",
  description:
    "Opted-in website and panel activity. Cloudflare counts server requests separately. Local test events are excluded.",
};
const insights = [
  ...[["voice", "Text to Speech"], ["transcribe", "Speech to Text"], ["clean-audio", "Clean Audio"]]
    .map(([id, title]) => tile(title + " controls", "Opted-in control actions, including repeat taps. Compare with run outcomes and export confirmations.",
      "audio_control", "action", [filter("tool", id)])),
  tile("Starts by tool", "Includes examples and individual workflow steps.", "run_started", "tool"),
  tile("Where work starts", "Website and embedded panel starts, including samples.", "run_started", "surface"),
  tile(
    "Run outcomes",
    "A completed step can still need review. Missing endings are absent.",
    "run_finished",
    "action",
  ),
  tile("Errors by browser", "Failed, blocked or timed out runs.", "run_finished", "browser", [
    filter("action", "^(failed|blocked|timeout)$", "regex"),
  ]),
  tile(
    "Connected panels",
    "Panel sessions reporting a connection after opt-in. Client names are self-reported.",
    "host",
    "client",
    [filter("action", "connected")],
  ),
  tile("Host interaction", "Input and result notifications may describe the same invocation.", "host", "action"),
  tile(
    "Time to playback",
    "95th percentile in milliseconds for timed starts, including examples and reused audio.",
    "playback",
    "surface",
    [filter("action", "started")],
    { math: "p95", math_property: "ms" },
  ),
  tile("Speech model", "Ready speech runs, including recordings and cached takes.", "run_finished", "model", [
    filter("tool", "voice"),
    filter("action", "ready"),
  ]),
  tile(
    "GPU fallback",
    "Includes failed attempts. Cached takes without a fallback flag have an unknown value.",
    "run_finished",
    "fallback",
    [filter("tool", "voice")],
  ),
  tile(
    "Transcription seconds",
    "Completed audio chunks including samples and partial jobs. Caption imports add no inference time.",
    "run_finished",
    "surface",
    [filter("tool", "transcribe")],
    { math: "sum", math_property: "processed_s" },
  ),
  tile(
    "Export steps",
    "A request and its outcome are separate. A browser download can still be cancelled.",
    "export",
    "action",
  ),
  tile(
    "Website actions",
    "Selected controls only. Search text and clipboard contents stay local.",
    "action_taken",
    "action",
    [filter("surface", "web")],
  ),
];
console.log(JSON.stringify({ dashboard, insights }, null, 2));
