// Live catalog labels vs retired/legacy tool IDs for analytics reports.
// Web and cards send catalog ids; MCP sends the same ids; the local package
// sends command names (`speak` for Text to Speech, plus `batch`).
import { TOOLS_CATALOG } from "../../src/worker/catalog.js";
import { retiredTool } from "../../src/tools/tool-names.js";

const LABEL = /^[a-z0-9][a-z0-9_-]{0,39}$/;
// CLI names that are not the catalog id. `batch` is the local package's
// one-run-for-many-files label, not a website tool.
const EXTRA_LIVE_LABELS = ["speak", "batch"];

export const LIVE_TOOL_IDS = Object.freeze(
  TOOLS_CATALOG.filter(t => t.status === "live").map(t => t.id),
);

const liveLabels = new Set([
  ...LIVE_TOOL_IDS,
  ...TOOLS_CATALOG.filter(t => t.status === "live").map(t => t.mcpToolName).filter(Boolean),
  ...EXTRA_LIVE_LABELS,
]);

export const LIVE_TOOL_LABELS = Object.freeze([...liveLabels].filter(v => LABEL.test(v)).sort());

export const AGGREGATE_TOOLS = Object.freeze(["all", "live", "retired"]);

const LIVE = new Set(LIVE_TOOL_LABELS);
const AGGREGATE = new Set(AGGREGATE_TOOLS);

/** `live`, `retired`, `other`, or an aggregate key (`all`, `live`, `retired`). */
export function catalogKind(tool) {
  const id = String(tool ?? "");
  if (AGGREGATE.has(id)) return id;
  if (LIVE.has(id)) return "live";
  if (retiredTool(id)) return "retired";
  return "other";
}

export function isAggregateTool(tool) {
  return AGGREGATE.has(String(tool ?? ""));
}

/** HogQL IN-list of fixed labels. Refuses an empty list. */
export function sqlStringList(values) {
  const list = [...new Set(values)].filter(v => typeof v === "string" && LABEL.test(v)).sort();
  if (!list.length) throw Error("sqlStringList needs at least one label");
  return "(" + list.map(v => `'${v}'`).join(", ") + ")";
}
