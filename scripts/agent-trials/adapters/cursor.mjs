// Cursor adapter: `cursor-agent -p --output-format stream-json`.
//
// Isolation (docs/agent-trials.md#cursor):
// - HOME, CURSOR_CONFIG_DIR and CURSOR_DATA_DIR point into the throwaway home, so the person's
//   ~/.cursor/mcp.json, rules, skills, plugins and chats never load. Our only MCP server goes
//   in that config dir's mcp.json.
// - Writes are limited by sandbox-exec to the work folder, the throwaway home and the model
//   cache (./isolate.mjs).
// - Login: the headless path Cursor documents is CURSOR_API_KEY. When it is set in the
//   environment of the trial, it is passed to the agent only. Without it, the agent falls back
//   to its saved login.
//
// Status on 2026-12-18 with cursor-agent 2026.09.02: every `-p` run fails with "Authentication
// required. Please run 'agent login' first", with the real HOME and with a throwaway one, while
// `cursor-agent status` still prints "Login successful! Logged in (unable to fetch user details)".
// The owner has to run `cursor-agent login` (or provide CURSOR_API_KEY). Until then available()
// returns that reason and the parser below is tested only on samples written from the event
// names in Cursor's docs, not on a recorded run.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOSTED_SERVER, LOCAL_SERVER, addShell, authError, baseEnv, contradictsReceipt, headlessCheck, jsonLines, mcpFailed, negativeOutcome, runAgent } from "./common.mjs";
import { sandboxed, scratchTmp, writeSkillInstructions } from "./isolate.mjs";

export const cli = "cursor";
export const LOGIN_HINT = "The owner has to run `cursor-agent login` in a terminal, or set CURSOR_API_KEY for the trial.";

let cachedVersion;
export function version() {
  if (cachedVersion !== undefined) return cachedVersion;
  try { cachedVersion = execFileSync("cursor-agent", ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 20000 }).trim(); }
  catch { cachedVersion = null; }
  return cachedVersion;
}

export function mcpConfig({ setup, mcpUrl, localMcpCommand, env = {} }) {
  const servers = setup === "remote" ? { [HOSTED_SERVER]: { url: mcpUrl } }
    : setup === "local" ? { [LOCAL_SERVER]: { command: localMcpCommand[0], args: localMcpCommand.slice(1), env } } : {};
  return { mcpServers: servers };
}

export function build({ prompt, cwd, setup, mcpUrl, localMcpCommand, env = {}, home, model }) {
  const config = join(home, ".cursor");
  mkdirSync(config, { recursive: true });
  writeFileSync(join(config, "mcp.json"), JSON.stringify(mcpConfig({ setup, mcpUrl, localMcpCommand, env }), null, 2));
  if (setup === "cli") writeSkillInstructions(cwd);
  const args = ["-p", "--output-format", "stream-json", "--approve-mcps", "--trust", "--force", "--workspace", cwd, ...(model ? ["--model", model] : []), prompt];
  const key = process.env.CURSOR_API_KEY ? { CURSOR_API_KEY: process.env.CURSOR_API_KEY } : {};
  const command = { cmd: "cursor-agent", args, model, env: baseEnv({ HOME: home, CURSOR_CONFIG_DIR: config, CURSOR_DATA_DIR: config, TMPDIR: scratchTmp(home), ...env, ...key }) };
  return sandboxed(command, { home, writable: [cwd, home, env.TOOLDRAWER_CACHE_DIR] });
}

// MCP calls appear as tool_call events. The documented key is mcpToolCall; the field names
// inside vary by version, so several are read.
function mcpCall(tc) {
  const m = tc.mcpToolCall || tc.mcp_tool_call;
  if (!m) return null;
  const a = m.args || {};
  let server = a.providerIdentifier || a.serverName || a.server || m.server || "";
  let name = a.toolName || a.name || m.toolName || m.tool || "";
  const full = /^mcp_(.+?)_(.+)$/.exec(name);
  if (!server && full) [server, name] = [full[1], full[2]];
  const result = m.result || {};
  const call = { server, name, args: a.args || a.arguments || a.input || {} };
  // Empty success records a transport success, but provides no panel evidence.
  const receipt = result.success ?? result;
  const failed = negativeOutcome(result) || negativeOutcome(m) || Boolean(receipt.isError);
  const envelopeOnly = result.success && Object.keys(receipt).length === 0;
  const verify = envelopeOnly ? contradictsReceipt : mcpFailed;
  return {
    call: { ...call, error: failed || verify(call, receipt, result) },
    unconfirmed: server === HOSTED_SERVER && envelopeOnly,
  };
}

// The error a failed run reported in its result event, if any.
export function agentError(text) {
  const ev = jsonLines(text).find(e => e.type === "result" && (e.is_error || e.subtype === "error"));
  return ev ? String(ev.result || ev.error || "error").slice(0, 300) : null;
}

export function parse(text) {
  const out = { model: null, toolCalls: [], shellCommands: [], finalText: "" };
  const texts = [];
  for (const ev of jsonLines(text)) {
    if (ev.type === "system" && ev.model) out.model = ev.model;
    if (ev.type === "assistant") for (const c of ev.message?.content || []) if (c.type === "text") texts.push(c.text);
    if (ev.type === "tool_call" && ev.subtype === "completed") {
      const tc = ev.tool_call || {};
      const mcp = mcpCall(tc);
      if (mcp?.unconfirmed) (out.unconfirmedPanels ??= []).push(out.toolCalls.length);
      if (mcp) out.toolCalls.push(mcp.call);
      const shell = tc.shellToolCall || tc.terminalToolCall, result = shell?.result || {};
      if (shell?.args?.command) addShell(out, shell.args.command, result, result.failure || result.error || result.rejected || result.exitCode || result.success?.exitCode);
    }
    if (ev.type === "result" && typeof ev.result === "string") out.finalText = ev.result;
  }
  out.finalText ||= texts.at(-1) || "";
  return out;
}

export async function run(opts) {
  const r = await runAgent({ cli, version, build, parse }, opts);
  if (r.error && authError(r.error)) r.error = `${r.error} ${LOGIN_HINT}`;
  return r;
}

export async function available() {
  const r = await headlessCheck({ cli, version, run });
  if (!r.ok && /authentication|login/i.test(r.reason || "") && !r.reason.includes(LOGIN_HINT)) r.reason += " " + LOGIN_HINT;
  return r;
}
