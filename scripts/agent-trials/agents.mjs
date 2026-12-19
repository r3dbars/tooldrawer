// Trial setups: which agent CLI, and which ToolDrawer surface it gets. Each CLI has an adapter
// in ./adapters with the shape described in adapters/common.mjs.
import { join } from "node:path";
import * as claude from "./adapters/claude.mjs";
import * as codex from "./adapters/codex.mjs";
import * as opencode from "./adapters/opencode.mjs";
import * as cursor from "./adapters/cursor.mjs";
import { ROOT } from "./adapters/common.mjs";

export { ROOT };
export const ADAPTERS = { claude, codex, opencode, cursor };
// remote: hosted /mcp only. local: the local stdio MCP. cli: no MCP, the shell and the skill.
export const KINDS = { remote: "hosted", local: "local", cli: "local" };
export const SETUPS = [
  "claude-remote", "claude-local", "claude-cli",
  "codex-remote", "codex-local", "codex-cli",
  "opencode-remote", "opencode-local", "opencode-cli",
  "cursor-remote", "cursor-local", "cursor-cli",
];
export const DEFAULT_SETUPS = ["claude-remote", "claude-local", "claude-cli"];

export function parseSetup(id) {
  const [agent, kind] = String(id).split("-");
  if (!ADAPTERS[agent] || !KINDS[kind]) throw Error(`Unknown setup ${id}. Choose from ${SETUPS.join(", ")}.`);
  return { id, agent, kind, surface: KINDS[kind], adapter: ADAPTERS[agent] };
}

// The local stdio server: the checkout by default, or the published package through npx.
export function localMcpCommand(kind = "checkout") {
  return kind === "npx" ? ["npx", "-y", "tooldrawer", "mcp"] : [process.execPath, join(ROOT, "packages/tooldrawer/bin/tooldrawer.mjs"), "mcp"];
}
