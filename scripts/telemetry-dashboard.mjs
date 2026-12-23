// Offline PostHog payloads. This script does not read credentials or write to a project.
// scripts/posthog-publish.mjs validates and saves them.
//
//   node scripts/telemetry-dashboard.mjs   prints them as JSON
import { isMain, readArgs } from "./args.mjs";
import { ADOPTION_FILTERS, PARKED_DETAILED, park } from "./posthog-scope.mjs";
const filter = (key, value, operator = "exact") => ({ type: "event", key, value, operator });

function tile(name, description, event, property, filters = [], aggregate = {}) {
  const series = {
    kind: "EventsNode",
    event: "td_" + event,
    math: "total",
    ...aggregate,
    properties: [...ADOPTION_FILTERS, ...filters],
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

export const dashboard = {
  name: "ToolDrawer usage and reliability",
  description:
    "Opted-in website and panel activity. Cloudflare counts server requests separately. Local builds, audit probes and debug browsers are excluded.",
};
export const insights = [
  ...[["voice", "Text to Speech"], ["transcribe", "Speech to Text"], ["clean-audio", "Audio Enhancer"]]
    .map(([id, title]) => park(tile(title + " controls", "Opted-in control actions, including repeat taps. Compare with run outcomes and export confirmations.",
      "audio_control", "action", [filter("tool", id)]), PARKED_DETAILED)),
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
  // audio_s is basic; processed_s is detailed only, so a sum of it stayed empty in production.
  tile(
    "Transcription seconds",
    "Source audio seconds on finished Speech to Text runs, by surface, from basic reports. Includes samples and failed runs. Caption imports carry no audio seconds.",
    "run_finished",
    "surface",
    [filter("tool", "transcribe")],
    { math: "sum", math_property: "audio_s" },
  ),
  tile(
    "Export steps",
    "A request and its outcome are separate. A browser download can still be cancelled.",
    "export",
    "action",
  ),
  park(tile(
    "Website actions",
    "Selected controls only. Search text and clipboard contents stay local.",
    "action_taken",
    "action",
    [filter("surface", "web")],
  ), PARKED_DETAILED),
  // Diagnostics. The detailed tables are in scripts/app-health.mjs.
  tile("Errors by stage", "Every reported error, including basic card diagnostics. Stage is where it failed.", "error", "action"),
  tile("Error reasons", "Fixed error codes. Unknown means the error matched no known pattern.", "error", "err_code"),
  tile("Errors by host app", "The app showing the page or panel, derived from origin and user agent.", "error", "host_app"),
  tile("Model load failures", "Failed model loads by model. Each failure also has a paired error report.", "model_load", "model_id", [
    filter("action", "failed"),
  ]),
  tile("Model fallbacks", "Loads that left the GPU for a CPU engine, by GPU vendor.", "model_load", "gpu_vendor", [
    filter("action", "fallback"),
  ]),
  tile("Panel handshakes", "Start, success, failure and timeout are separate. A missing ending is not a failure.", "panel", "action", [
    filter("action", "^handshake_", "regex"),
  ]),
  tile("Panel mode", "Restricted, full or standalone, as each panel reports it.", "panel", "mode", [filter("action", "mode")]),
  park(tile("Controls used", "Opted-in detailed reports only. A drag or editing session counts once.", "control", "action"), PARKED_DETAILED),
  // Time to first value (basic, on by default) and Text to Speech start and continuity.
  ...ttfvTiles(),
];
function ttfvTiles() {
  const baseline = "Baseline before td_ttfv (7 days, Text to Speech first sound): ChatGPT desktop p50 0.37 s; " +
    "Claude iPhone p50 3.6 s, p90 8.9 s; Grok iPhone on the CPU path 8.7 to 16 s.";
  const ttfv = "One report per input, from the file, text, sample or prefilled request to the first useful result. ";
  const out = [];
  for (const [math, label] of [["median", "p50"], ["p90", "p90"]])
    for (const [property, by] of [["tool", "tool"], ["host_app", "client"], ["device_class", "device class"]])
      out.push(tile(`Time to first value ${label} by ${by}`, ttfv + "Milliseconds. " + baseline, "ttfv", property, [],
        { math, math_property: "ttfv_ms" }));
  for (const [math, label] of [["median", "p50"], ["p90", "p90"]]) {
    out.push(tile(`Text to Speech first sound ${label} by client`, "Playback started, milliseconds from Generate. " + baseline,
      "playback", "host_app", [filter("tool", "voice"), filter("action", "started")], { math, math_property: "ms" }));
    out.push(tile(`Text to Speech first words ready ${label} by client`, "first_ms on ready runs: the first sentence's audio exists. " + baseline,
      "run_finished", "host_app", [filter("tool", "voice"), filter("action", "ready")], { math, math_property: "first_ms" }));
  }
  out.push(tile("Text to Speech gaps per streamed run", "Streamed runs only, broken down by gap count. A gap is a buffering stall or a late phrase join.",
    "run_finished", "gaps", [filter("tool", "voice"), filter("gaps", "is_set", "is_set")]));
  out.push(tile("Text to Speech longest gap p90 by client", "Streamed runs only. Longest single gap, milliseconds.",
    "run_finished", "host_app", [filter("tool", "voice"), filter("gaps", "is_set", "is_set")], { math: "p90", math_property: "gap_max_ms" }));
  // A flat 0 here is data: streamed runs arrived and none had a gap.
  out.at(-1).description += " 0 means the streamed runs had no gap.";
  return out;
}
if (isMain(import.meta)) {
  readArgs(null, import.meta);
  console.log(JSON.stringify({ dashboard, insights }, null, 2));
}
