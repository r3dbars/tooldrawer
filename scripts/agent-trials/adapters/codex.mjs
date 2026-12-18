// Codex adapter (first version; workstream F owns further work): `codex exec --json` with a
// throwaway CODEX_HOME that holds only a link to the person's login and our config.
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, symlinkSync, writeFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { HOSTED_SERVER, LOCAL_SERVER, baseEnv, headlessCheck, jsonLines, runAgent } from "./common.mjs";

export const cli = "codex";

let cachedVersion;
export function version() {
  if (cachedVersion !== undefined) return cachedVersion;
  try { cachedVersion = execFileSync("codex", ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 20000 }).trim().replace(/^codex-cli\s+/, ""); }
  catch { cachedVersion = null; }
  return cachedVersion;
}

// The model the person's own Codex uses, so the trial matches it. Only the name is read.
export function defaultModel() {
  try { return readFileSync(join(homedir(), ".codex/config.toml"), "utf8").match(/^model\s*=\s*"([^"]+)"/m)?.[1] || null; }
  catch { return null; }
}

// Codex refreshes its login in place. The link must stay a link; if it became a copy, stop so
// the login is never split across two files.
export function authIntact(home) {
  const link = join(home, "auth.json");
  return !existsSync(link) || lstatSync(link).isSymbolicLink();
}

export function build({ prompt, cwd, setup, mcpUrl, localMcpCommand, env, home, model }) {
  mkdirSync(home, { recursive: true });
  const auth = join(homedir(), ".codex/auth.json"), link = join(home, "auth.json");
  if (!existsSync(link) && existsSync(auth)) symlinkSync(auth, link);
  const toml = [`approval_policy = "never"`];
  if (setup === "remote") toml.push(`[mcp_servers.${HOSTED_SERVER}]`, `url = ${JSON.stringify(mcpUrl)}`);
  if (setup === "local") {
    const name = JSON.stringify(LOCAL_SERVER);
    toml.push(`[mcp_servers.${name}]`, `command = ${JSON.stringify(localMcpCommand[0])}`, `args = ${JSON.stringify(localMcpCommand.slice(1))}`, `startup_timeout_sec = 60`, `tool_timeout_sec = 300`);
    toml.push(`[mcp_servers.${name}.env]`, ...Object.entries(env).map(([k, v]) => `${k} = ${JSON.stringify(v)}`));
  }
  writeFileSync(join(home, "config.toml"), toml.join("\n") + "\n");
  const m = model || defaultModel();
  const args = ["exec", "--json", "--skip-git-repo-check", "--ephemeral", "-s", "workspace-write", "-C", cwd, ...(m ? ["-m", m] : []), prompt];
  return { cmd: "codex", args, env: baseEnv({ CODEX_HOME: home, ...env }), model: m };
}

export function parse(text) {
  const out = { model: null, toolCalls: [], shellCommands: [], finalText: "" };
  const texts = [];
  for (const ev of jsonLines(text)) {
    if (ev.type !== "item.completed" || !ev.item) continue;
    const it = ev.item;
    if (it.type === "mcp_tool_call") out.toolCalls.push({ server: it.server, name: it.tool, args: it.arguments || {}, error: Boolean(it.error) || it.status === "failed" || Boolean(it.result?.isError || it.result?.is_error) });
    if (it.type === "command_execution" && it.command) out.shellCommands.push(it.command);
    if (it.type === "agent_message" && it.text) texts.push(it.text);
  }
  out.finalText = texts.at(-1) || "";
  return out;
}

export async function run(opts) {
  const r = await runAgent({ cli, version, build, parse }, opts);
  if (opts.home && !authIntact(opts.home)) r.error = "codex replaced the linked login with a copy; stop and check ~/.codex/auth.json";
  return r;
}
export const available = () => headlessCheck({ cli, version, run });
