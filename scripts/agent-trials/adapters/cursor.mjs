// Cursor adapter (first version; workstream F owns further work): `cursor-agent -p
// --output-format stream-json`. MCP servers go in the work folder's .cursor/mcp.json and HOME
// points at a throwaway folder, so the person's global ~/.cursor/mcp.json stays out.
// The stream parser follows Cursor's documented event names and has not yet been checked
// against a recorded run.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOSTED_SERVER, LOCAL_SERVER, baseEnv, headlessCheck, jsonLines, runAgent } from "./common.mjs";

export const cli = "cursor";

let cachedVersion;
export function version() {
  if (cachedVersion !== undefined) return cachedVersion;
  try { cachedVersion = execFileSync("cursor-agent", ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 20000 }).trim(); }
  catch { cachedVersion = null; }
  return cachedVersion;
}

export function build({ prompt, cwd, setup, mcpUrl, localMcpCommand, env, home, model }) {
  mkdirSync(join(cwd, ".cursor"), { recursive: true });
  mkdirSync(home, { recursive: true });
  const servers = setup === "remote" ? { [HOSTED_SERVER]: { url: mcpUrl } }
    : setup === "local" ? { [LOCAL_SERVER]: { command: localMcpCommand[0], args: localMcpCommand.slice(1), env } } : {};
  writeFileSync(join(cwd, ".cursor/mcp.json"), JSON.stringify({ mcpServers: servers }));
  const args = ["-p", "--output-format", "stream-json", "--approve-mcps", "--trust", "--force", ...(model ? ["--model", model] : []), prompt];
  return { cmd: "cursor-agent", args, env: baseEnv({ HOME: home, ...env }), model };
}

export function parse(text) {
  const out = { model: null, toolCalls: [], shellCommands: [], finalText: "" };
  const texts = [];
  for (const ev of jsonLines(text)) {
    if (ev.type === "system" && ev.model) out.model = ev.model;
    if (ev.type === "assistant") for (const c of ev.message?.content || []) if (c.type === "text") texts.push(c.text);
    if (ev.type === "tool_call" && ev.subtype === "completed") {
      const tc = ev.tool_call || {};
      if (tc.mcpToolCall) {
        const a = tc.mcpToolCall.args || {};
        out.toolCalls.push({ server: a.providerIdentifier || a.serverName || "", name: a.toolName || a.name || "", args: a.args || {}, error: Boolean(tc.mcpToolCall.result?.error) });
      }
      if (tc.shellToolCall?.args?.command) out.shellCommands.push(tc.shellToolCall.args.command);
    }
    if (ev.type === "result" && typeof ev.result === "string") out.finalText = ev.result;
  }
  out.finalText ||= texts.at(-1) || "";
  return out;
}

export const run = opts => runAgent({ cli, version, build, parse }, opts);
export const available = () => headlessCheck({ cli, version, run });
