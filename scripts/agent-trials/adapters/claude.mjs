// Claude Code adapter: `claude -p --output-format stream-json`, isolated by a throwaway home and
// CLAUDE_CONFIG_DIR, --strict-mcp-config, a clean environment and a write sandbox (./isolate.mjs).
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOSTED_SERVER, LOCAL_SERVER, baseEnv, headlessCheck, installSkill, jsonLines, mcpFailed, noteShell, runAgent } from "./common.mjs";
import { sandboxed, scratchTmp } from "./isolate.mjs";

export const cli = "claude";

let cachedVersion;
export function version() {
  if (cachedVersion !== undefined) return cachedVersion;
  try { cachedVersion = execFileSync("claude", ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 20000 }).trim().replace(/\s*\(.*\)$/, ""); }
  catch { cachedVersion = null; }
  return cachedVersion;
}

// The person's saved login, read once from the macOS Keychain and passed only in the child's
// environment. Never written to disk or printed.
let savedToken;
function oauthToken() {
  if (savedToken !== undefined) return savedToken;
  try {
    const raw = execFileSync("security", ["find-generic-password", "-s", "Claude Code-credentials", "-w"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    savedToken = JSON.parse(raw).claudeAiOauth?.accessToken || null;
  } catch { savedToken = null; }
  return savedToken;
}

// Tests pass a fake token, so they never read the person's login.
export function build({ prompt, cwd, setup, mcpUrl, localMcpCommand, env = {}, home, model, token = oauthToken() }) {
  const servers = setup === "remote" ? { [HOSTED_SERVER]: { type: "http", url: mcpUrl } }
    : setup === "local" ? { [LOCAL_SERVER]: { type: "stdio", command: localMcpCommand[0], args: localMcpCommand.slice(1), env } }
      : {};
  mkdirSync(home, { recursive: true });
  const mcpFile = join(home, "mcp.json");
  writeFileSync(mcpFile, JSON.stringify({ mcpServers: servers }));
  // Installed the way a person would: a user skill in Claude's config folder (~/.claude/skills).
  if (setup === "cli") installSkill(join(home, "skills"));
  const args = ["-p", prompt, "--output-format", "stream-json", "--verbose", "--no-session-persistence", "--strict-mcp-config", "--mcp-config", mcpFile];
  if (model) args.push("--model", model);
  // Hosted is tried like a chat app: no shell or file tools, only the connector.
  if (setup === "organic") args.push("--tools", "WebSearch", "--allowedTools", "WebSearch");
  else if (setup === "remote") args.push("--tools", "", "--allowedTools", `mcp__${HOSTED_SERVER}`);
  else args.push("--allowedTools", ...(setup === "local" ? [`mcp__${LOCAL_SERVER}`] : []), "Bash", "Read", "Write", "Edit", "Glob", "Grep", "Skill");
  // Claude keeps its own temp files under /tmp unless CLAUDE_CODE_TMPDIR names another folder.
  const tmp = scratchTmp(home);
  const command = { cmd: "claude", args, model, env: baseEnv({ HOME: home, CLAUDE_CONFIG_DIR: home, TMPDIR: tmp, CLAUDE_CODE_TMPDIR: tmp, DISABLE_AUTOUPDATER: "1", ...env,
    ENABLE_CLAUDEAI_MCP_SERVERS: "false", ...(token && { CLAUDE_CODE_OAUTH_TOKEN: token }) }) };
  return sandboxed(command, { home, writable: [cwd, home, env.TOOLDRAWER_CACHE_DIR] });
}

export function parse(text) {
  const out = { model: null, toolCalls: [], shellCommands: [], finalText: "" };
  const texts = [], byId = new Map(), shells = new Map();
  for (const ev of jsonLines(text)) {
    if (ev.type === "system" && ev.subtype === "init") out.model = ev.model || null;
    // A rate-limited turn can still end with subtype "success". Only trust
    // the structured provider error, never a phrase in the user's task.
    if (ev.type === "assistant" && ev.error === "rate_limit") out.error = "provider: rate limit reached";
    if (ev.type === "assistant") {
      for (const c of ev.message?.content || []) {
        if (c.type === "text") texts.push(c.text);
        if (c.type !== "tool_use") continue;
        if (c.name === "WebSearch") {
          out.searched = true;
          if (typeof c.input?.query === "string") (out.queries ??= []).push(c.input.query);
        }
        const m = /^mcp__(.+?)__(.+)$/.exec(c.name || "");
        if (m) {
          // A request alone records a pick. A hosted hand-off needs its matching result.
          const call = { server: m[1], name: m[2], args: c.input || {}, error: m[1] === HOSTED_SERVER };
          out.toolCalls.push(call);
          if (c.id) byId.set(c.id, call);
        } else if (c.name === "Bash" && c.input?.command) { shells.set(c.id, out.shellCommands.length); out.shellCommands.push(c.input.command); }
      }
    }
    if (ev.type === "user") {
      for (const c of ev.message?.content || []) {
        if (c?.type !== "tool_result") continue;
        const call = byId.get(c.tool_use_id);
        if (call) {
          const result = ev.message.content.length === 1 ? ev.tool_use_result : null;
          const structured = result?.structuredContent || result?.structured_content;
          call.error = Boolean(c.is_error || c.isError || result?.isError || result?.is_error) ||
            (structured ? mcpFailed(call, result, c) : mcpFailed(call, c.content, c, result));
          byId.delete(c.tool_use_id);
        }
        const i = shells.get(c.tool_use_id);
        if (i !== undefined) noteShell(out, i, c.content, c.is_error);
      }
    }
    if (ev.type === "result" && typeof ev.result === "string") out.finalText = ev.result;
  }
  out.finalText ||= texts.at(-1) || "";
  return out;
}

export const run = opts => runAgent({ cli, version, build, parse }, opts);
export const available = () => headlessCheck({ cli, version, run });
