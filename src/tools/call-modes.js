// Seven tools share a hosted MCP call with a close sibling, picked by an optional
// `mode` argument. Each panel and web page stays as it is; only tools/list is
// shorter. The absorbed call names stay callable as aliases, so a host with an
// older cached tool list still opens the same panel. docs/mcp-tools.md explains it.
//
// Keys are listed call names. The first mode is the default and opens the call's
// own panel; every other mode opens the tool id it maps to.
export const CALL_MODES = Object.freeze({
  clip: { excerpt: "clip", context: "clip-proof" },
  cutout: { subject: "cutout", object: "grab" },
  extract: { printed: "extract", handwriting: "handwriting" },
  compare: { versions: "compare", estimates: "compare-estimates" },
  cluster: { topics: "cluster", feedback: "feedback" },
  find_source: { documents: "find-source", screenshots: "find-screenshot" },
  edit_audio: { cut: "edit-audio", mute: "bleep" },
});

// Absorbed tool id → the listed call and the mode that opens it.
export const MERGED_INTO = Object.freeze(Object.fromEntries(
  Object.entries(CALL_MODES).flatMap(([call, modes]) =>
    Object.entries(modes).slice(1).map(([mode, id]) => [id, Object.freeze({ call, mode })]))
));

// The call that tools/list offers for a catalog tool, with the arguments that
// open its panel: {name: "cutout", args: {mode: "object"}} for grab.
export function listedCall(tool) {
  const merged = MERGED_INTO[tool?.id];
  if (merged) return { name: merged.call, args: { mode: merged.mode } };
  return tool?.mcpToolName ? { name: tool.mcpToolName, args: {} } : null;
}

// The tool id a call with this mode opens, or undefined when the call has no
// modes or the mode is not one of its values.
export function modeToolId(call, mode) {
  const modes = CALL_MODES[call];
  return modes && typeof mode === "string" && Object.hasOwn(modes, mode) ? modes[mode] : undefined;
}
