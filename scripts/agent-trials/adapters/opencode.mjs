// opencode adapter (first version; workstream F owns further work): `opencode run --format json`
// with its own config file and throwaway XDG config and data folders. The default model is the
// free opencode/big-pickle, which needs no login.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOSTED_SERVER, LOCAL_SERVER, baseEnv, headlessCheck, jsonLines, runAgent } from "./common.mjs";

export const cli = "opencode";
export const DEFAULT_MODEL = "opencode/big-pickle";

let cachedVersion;
export function version() {
  if (cachedVersion !== undefined) return cachedVersion;
  try { cachedVersion = execFileSync("opencode", ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 20000 }).trim(); }
  catch { cachedVersion = null; }
  return cachedVersion;
}

export function build({ prompt, setup, mcpUrl, localMcpCommand, env, home, model }) {
  mkdirSync(home, { recursive: true });
  const mcp = setup === "remote" ? { [HOSTED_SERVER]: { type: "remote", url: mcpUrl, enabled: true } }
    : setup === "local" ? { [LOCAL_SERVER]: { type: "local", command: localMcpCommand, environment: env, enabled: true } } : {};
  const file = join(home, "opencode.json");
  writeFileSync(file, JSON.stringify({ $schema: "https://opencode.ai/config.json", mcp, permission: { edit: "allow", bash: "allow", webfetch: "deny" } }));
  const m = model || DEFAULT_MODEL;
  return { cmd: "opencode", args: ["run", "--format", "json", "-m", m, prompt], env: baseEnv({ OPENCODE_CONFIG: file, XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"), ...env }), model: m };
}

export function parse(text, servers = [HOSTED_SERVER, LOCAL_SERVER]) {
  const out = { model: null, toolCalls: [], shellCommands: [], finalText: "" };
  const texts = [], known = [...servers].sort((a, b) => b.length - a.length);
  for (const ev of jsonLines(text)) {
    const p = ev.part;
    if (ev.type === "text" && p?.text) texts.push(p.text);
    if (ev.type !== "tool_use" || !p) continue;
    const input = p.state?.input || {};
    if (p.tool === "bash" && input.command) { out.shellCommands.push(input.command); continue; }
    const server = known.find(s => p.tool?.startsWith(s + "_"));
    if (server) out.toolCalls.push({ server, name: p.tool.slice(server.length + 1), args: input, error: p.state?.status === "error" });
  }
  out.finalText = texts.join("\n");
  return out;
}

export const run = opts => runAgent({ cli, version, build, parse }, opts);
export const available = () => headlessCheck({ cli, version, run });
