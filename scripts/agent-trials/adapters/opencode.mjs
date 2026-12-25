// opencode adapter: `opencode run --format json` with its free default model, which needs no
// login.
//
// Isolation, checked by a run that lists the MCP tools (docs/agent-trials.md#opencode):
// - HOME, XDG_CONFIG_HOME, XDG_DATA_HOME, XDG_CACHE_HOME and XDG_STATE_HOME point into the
//   throwaway home, and OPENCODE_CONFIG names our config file. The person's config, global
//   AGENTS.md, plugins, sessions and saved logins never load.
// - OPENCODE_DISABLE_CLAUDE_CODE=1: opencode otherwise reads ~/.claude/CLAUDE.md and Claude skills.
// - opencode has no write sandbox of its own, so the run is wrapped in sandbox-exec: writes only
//   to the work folder, the throwaway home and the model cache (./isolate.mjs).
// - Tools: shell and file edits allowed, web fetch denied, the same as the Claude setups.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOSTED_SERVER, LOCAL_SERVER, addShell, baseEnv, headlessCheck, installSkill, jsonLines, mcpFailed, runAgent } from "./common.mjs";
import { sandboxed, scratchTmp } from "./isolate.mjs";

export const cli = "opencode";
export const DEFAULT_MODEL = "opencode/big-pickle";

let cachedVersion;
export function version() {
  if (cachedVersion !== undefined) return cachedVersion;
  try { cachedVersion = execFileSync("opencode", ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 20000 }).trim(); }
  catch { cachedVersion = null; }
  return cachedVersion;
}

export function config({ setup, mcpUrl, localMcpCommand, env = {} }) {
  const mcp = setup === "remote" ? { [HOSTED_SERVER]: { type: "remote", url: mcpUrl, enabled: true } }
    : setup === "local" ? { [LOCAL_SERVER]: { type: "local", command: localMcpCommand, environment: env, enabled: true, timeout: 60000 } } : {};
  return { $schema: "https://opencode.ai/config.json", mcp, autoupdate: false, share: "disabled",
    permission: { edit: "allow", bash: "allow", webfetch: "deny", external_directory: "allow" } };
}

export function build({ prompt, cwd, setup, mcpUrl, localMcpCommand, env = {}, home, model }) {
  mkdirSync(home, { recursive: true });
  const file = join(home, "opencode.json");
  writeFileSync(file, JSON.stringify(config({ setup, mcpUrl, localMcpCommand, env }), null, 2));
  const m = model || DEFAULT_MODEL;
  const xdg = { XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"), XDG_CACHE_HOME: join(home, "cache"), XDG_STATE_HOME: join(home, "state") };
  // A user skill in opencode's global skills folder (~/.config/opencode/skills). `opencode debug
  // skill` lists it from there.
  if (setup === "cli") installSkill(join(xdg.XDG_CONFIG_HOME, "opencode/skills"));
  const command = {
    cmd: "opencode", args: ["run", "--format", "json", "-m", m, prompt], model: m,
    env: baseEnv({ HOME: home, TMPDIR: scratchTmp(home), ...xdg, OPENCODE_CONFIG: file, OPENCODE_DISABLE_CLAUDE_CODE: "1", OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_SHARE: "1", ...env }),
  };
  return { ...sandboxed(command, { home, writable: [cwd, home, env.TOOLDRAWER_CACHE_DIR] }), watch: () => providerStop(join(xdg.XDG_DATA_HOME, "opencode/log")) };
}

// opencode writes provider errors only to its log and then keeps retrying until the timeout.
// A free-model limit can't clear within a task, so the run stops at once with the reason.
const PROVIDER_STOP = [/Free usage limit reached/i, /insufficient (?:balance|credits?|quota)/i, /rate limit(?:ed)? exceeded/i];

export function providerError(logText) {
  for (const line of String(logText).split("\n")) {
    if (!/level=ERROR/.test(line)) continue;
    const m = PROVIDER_STOP.find(re => re.test(line));
    if (m) return "provider: " + line.match(m)[0] + " (opencode free model; the limit is the provider's, not ToolDrawer's)";
  }
  return null;
}

function providerStop(logDir) {
  if (!existsSync(logDir)) return null;
  for (const f of readdirSync(logDir)) {
    const reason = providerError(readFileSync(join(logDir, f), "utf8"));
    if (reason) return reason;
  }
  return null;
}

// opencode names an MCP tool `<server>_<tool>`, with characters other than letters, digits, `_`
// and `-` changed to `_`.
const SERVER_NAMES = [HOSTED_SERVER, LOCAL_SERVER].flatMap(s => [s, s.replace(/[^\w-]/g, "_"), s.replace(/-/g, "_")]);

// The first error the agent itself reported (provider error, rate limit), if any.
export function agentError(text) {
  const ev = jsonLines(text).find(e => e.type === "error");
  return ev ? String(ev.error?.data?.message || ev.error?.message || ev.error?.name || "error").slice(0, 300) : null;
}

export function parse(text, servers = SERVER_NAMES) {
  const out = { model: null, toolCalls: [], shellCommands: [], finalText: "" };
  const texts = [], known = [...new Set(servers)].sort((a, b) => b.length - a.length);
  for (const ev of jsonLines(text)) {
    const p = ev.part;
    if (p?.modelID && !out.model) out.model = p.providerID ? `${p.providerID}/${p.modelID}` : p.modelID;
    if (ev.type === "text" && p?.text) texts.push(p.text);
    if (ev.type !== "tool_use" || !p) continue;
    const input = p.state?.input || {};
    if (p.tool === "bash" && input.command) { addShell(out, input.command, p.state.output, p.state.status === "error" || p.state.metadata?.exit); continue; }
    const server = known.find(s => p.tool?.startsWith(s + "_"));
    if (server) {
      const call = { server: server.replace(/_/g, "-") === LOCAL_SERVER ? LOCAL_SERVER : server, name: p.tool.slice(server.length + 1), args: input };
      out.toolCalls.push({ ...call, error: p.state?.status === "error" || (server === HOSTED_SERVER && p.state?.status !== "completed") || mcpFailed(call, p.state?.output, p.state) });
    }
  }
  out.finalText = texts.join("\n");
  return out;
}

export async function run(opts) {
  const r = await runAgent({ cli, version, build, parse }, opts);
  if (!r.error && !r.toolCalls.length && !r.finalText && !r.shellCommands.length) {
    const failure = r.transcriptPath && existsSync(r.transcriptPath) ? agentError(readFileSync(r.transcriptPath, "utf8")) : null;
    r.error = failure || `opencode gave no answer (exit ${r.exitCode})`;
  }
  return r;
}
export const available = () => headlessCheck({ cli, version, run });
