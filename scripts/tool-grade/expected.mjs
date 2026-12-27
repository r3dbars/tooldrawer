// Live MCP call names the graders and release-status must cover, derived from the
// registry and local catalog rather than a second hardcoded list. A missing live
// tool or a retired name on a live server is a gate failure, never a silent pass.
import { BATCH, LOCAL_TOOLS } from "../../packages/tooldrawer/src/catalog.mjs";
import { TOOL_REGISTRY } from "../../src/tools/registry.js";
import { retiredTool } from "../../src/tools/tool-names.js";
import { NEAR_SIBLINGS } from "./rubric.mjs";

export const HOSTED_META = Object.freeze(["find_tool", "open_tool"]);

export function hostedLiveCalls(registry = TOOL_REGISTRY) {
  return [...registry.map((t) => t.mcpToolName), ...HOSTED_META];
}

export function localLiveCalls(local = LOCAL_TOOLS, batch = BATCH) {
  return [...local.map((t) => t.mcpName), batch.mcpName];
}

export function liveCallSet({
  registry = TOOL_REGISTRY,
  local = LOCAL_TOOLS,
  batch = BATCH,
} = {}) {
  return new Set([...hostedLiveCalls(registry), ...localLiveCalls(local, batch)]);
}

export function isRetiredCall(name, live = liveCallSet()) {
  if (live.has(name)) return false;
  return retiredTool(name) != null;
}

export function extraRetired(names, live = liveCallSet()) {
  return [...new Set(names.filter((n) => isRetiredCall(n, live)))].sort();
}

// Pairs in NEAR_SIBLINGS whose names are not a live hosted or local call.
export function staleNearSiblings(pairs = NEAR_SIBLINGS, live = liveCallSet()) {
  return pairs.filter(([a, b]) => !live.has(a) || !live.has(b));
}

export function expectedCallsFor(label, { hosted, local } = {}) {
  if (label === "local") return local ?? localLiveCalls();
  if (label === "/mcp" || label === "/mcp/claude" || label === "all") return hosted ?? hostedLiveCalls();
  return null;
}

// Coverage of live calls across the servers graded in one run. Hosted targets
// share a union so a tools/list cap on /mcp is fine when `all` still grades every call.
export function coverageGaps(reports, { hosted, local }) {
  const byLabel = new Map(reports.map((r) => [r.server, new Set((r.tools ?? []).map((t) => t.name))]));
  const gaps = [];
  const hostedLabels = ["/mcp", "/mcp/claude", "all"].filter((l) => byLabel.has(l));
  if (hostedLabels.length && hosted) {
    const union = new Set();
    for (const label of hostedLabels) for (const name of byLabel.get(label)) union.add(name);
    for (const name of hosted) if (!union.has(name)) gaps.push({ server: "hosted", name });
  }
  if (byLabel.has("local") && local) {
    const listed = byLabel.get("local");
    for (const name of local) if (!listed.has(name)) gaps.push({ server: "local", name });
  }
  return gaps.sort((a, b) => a.server.localeCompare(b.server) || a.name.localeCompare(b.name));
}

export function catalogFor(label, listedNames, expected, live = liveCallSet()) {
  const listed = [...listedNames];
  const empty = listed.length === 0;
  if (!expected) {
    return { expected: null, missing: [], extra_retired: [], empty };
  }
  const have = new Set(listed);
  const missing = expected.filter((name) => !have.has(name)).sort();
  const extra_retired = extraRetired(listed, live);
  // /mcp and /mcp/claude may omit calls past the direct-list cap. `all` and
  // `local` must still name every live call. Coverage across the run is checked
  // separately by coverageGaps.
  const strict = label === "all" || label === "local";
  return {
    expected: [...expected],
    missing: strict ? missing : [],
    unlisted: strict ? [] : missing,
    extra_retired,
    empty,
  };
}

export function catalogFails(entry) {
  return Boolean(entry.empty || entry.missing?.length || entry.extra_retired?.length);
}
