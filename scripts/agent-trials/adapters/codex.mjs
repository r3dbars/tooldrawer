// Codex adapter: `codex exec --json` in a throwaway CODEX_HOME and HOME.
//
// Isolation, checked by a run that lists the MCP tools (docs/agent-trials.md#codex):
// - CODEX_HOME holds only our config.toml and a copy of the person's auth.json. The person's
//   config, AGENTS.md, skills, rules, hooks and MCP servers never load.
// - `--disable apps --disable plugins --disable remote_plugin`: without these, a ChatGPT login
//   brings the account's connected apps (about 30 MCP namespaces) into every run.
// - `default_tools_approval_mode = "approve"` on our one server, as a person who added it and
//   allowed its tools. Under the default ("auto") with approval_policy "never", `codex exec`
//   rejects every local tool that writes a file: "MCP tool call requires approval, but approval
//   policy is never".
// - `-s workspace-write` with `--add-dir` for the model cache: the agent's shell writes only to
//   the work folder, the throwaway home and the cache. Network stays on so `tooldrawer youtube`
//   and model downloads work, as they would for a person.
// - The login: Codex refreshes a ChatGPT login in place and the old refresh token stops working.
//   A refresh inside the scratch copy would sign the person out, so run() refuses when the
//   login is near its refresh date, and fails the task if the copy changed. Nothing is ever
//   written back to ~/.codex.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { HOSTED_SERVER, LOCAL_SERVER, addShell, baseEnv, headlessCheck, installSkill, jsonLines, panelFailed, runAgent } from "./common.mjs";
import { scratchTmp } from "./isolate.mjs";

export const cli = "codex";
export const AUTH_FILE = join(homedir(), ".codex/auth.json");
// Codex refreshes a ChatGPT login when it is about eight days old or the access token is close
// to expiring. Stop a day early on both.
const REFRESH_AFTER_DAYS = 7;
const MIN_TOKEN_HOURS = 24;
export const DISABLED_FEATURES = ["apps", "plugins", "remote_plugin"];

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

function jwtExp(token) {
  try { return JSON.parse(Buffer.from(String(token).split(".")[1], "base64url").toString("utf8")).exp * 1000 || null; }
  catch { return null; }
}

// Is the saved login safe to copy for a run? Reads dates only; never prints the file.
// auth: the parsed auth.json (tests pass a fake one). now: ms.
export function loginCheck(auth = readAuth(), now = Date.now()) {
  if (!auth) return { ok: false, reason: "no Codex login: ~/.codex/auth.json is missing. The owner can run `codex login`." };
  if (auth.OPENAI_API_KEY && !auth.tokens) return { ok: true, mode: "api_key" };
  if (!auth.tokens?.access_token) return { ok: false, reason: "the Codex login in ~/.codex/auth.json has no tokens. The owner can run `codex login`." };
  const ageDays = auth.last_refresh ? (now - Date.parse(auth.last_refresh)) / 86400000 : Infinity;
  const exp = jwtExp(auth.tokens.access_token);
  const hoursLeft = exp ? (exp - now) / 3600000 : 0;
  if (ageDays >= REFRESH_AFTER_DAYS || hoursLeft < MIN_TOKEN_HOURS) {
    return { ok: false, reason: `the Codex login is due to refresh (last refresh ${Math.floor(ageDays)} days ago, token ${Math.max(0, Math.floor(hoursLeft))} h left). A refresh in a scratch copy would sign the owner out. Run any codex command in your own terminal so it refreshes in place, then retry.` };
  }
  return { ok: true, mode: "chatgpt" };
}

function readAuth() {
  try { return JSON.parse(readFileSync(AUTH_FILE, "utf8")); } catch { return null; }
}

const tomlString = v => JSON.stringify(String(v));

export function configToml({ setup, mcpUrl, localMcpCommand, env = {} }) {
  const toml = [`approval_policy = "never"`, `sandbox_mode = "workspace-write"`, "", "[sandbox_workspace_write]", "network_access = true", ""];
  if (setup === "remote") toml.push(`[mcp_servers.${HOSTED_SERVER}]`, `url = ${tomlString(mcpUrl)}`, `default_tools_approval_mode = "approve"`, "");
  if (setup === "local") {
    const name = tomlString(LOCAL_SERVER);
    toml.push(`[mcp_servers.${name}]`, `command = ${tomlString(localMcpCommand[0])}`, `args = [${localMcpCommand.slice(1).map(tomlString).join(", ")}]`, `startup_timeout_sec = 60`, `tool_timeout_sec = 300`, `default_tools_approval_mode = "approve"`);
    toml.push(`[mcp_servers.${name}.env]`, ...Object.entries(env).map(([k, v]) => `${k} = ${tomlString(v)}`), "");
  }
  return toml.join("\n");
}

// Tests pass a fake authFile, so they never copy the person's login.
export function build({ prompt, cwd, setup, mcpUrl, localMcpCommand, env = {}, home, model, authFile = AUTH_FILE }) {
  mkdirSync(home, { recursive: true });
  const auth = join(home, "auth.json");
  if (existsSync(authFile)) { copyFileSync(authFile, auth); chmodSync(auth, 0o600); }
  writeFileSync(join(home, "config.toml"), configToml({ setup, mcpUrl, localMcpCommand, env }));
  // A user skill in Codex's own folder ($CODEX_HOME/skills), as its docs tell a person to add one.
  if (setup === "cli") installSkill(join(home, "skills"));
  const m = model || defaultModel();
  const addDirs = env.TOOLDRAWER_CACHE_DIR ? ["--add-dir", env.TOOLDRAWER_CACHE_DIR] : [];
  const args = [...(setup === "organic-web" ? ["--search"] : []), "exec", "--json", "--skip-git-repo-check", "--ephemeral", ...DISABLED_FEATURES.flatMap(f => ["--disable", f]),
    "-s", "workspace-write", ...addDirs, "-C", cwd, ...(m ? ["-m", m] : []), prompt];
  return { cmd: "codex", args, env: baseEnv({ HOME: home, CODEX_HOME: home, TMPDIR: scratchTmp(home), ...env }), model: m };
}

function isError(it) {
  const r = it.result || {};
  return Boolean(it.error) || it.status === "failed" || Boolean(r.isError || r.is_error || r.structured_content?.ok === false);
}

// The first error the agent itself reported (lost connection, rate limit), if any.
export function agentError(text) {
  for (const ev of jsonLines(text)) {
    if (ev.type === "error" || ev.type === "turn.failed") return String(ev.message || ev.error?.message || ev.type).slice(0, 300);
    if (ev.type === "item.completed" && ev.item?.type === "error" && ev.item.message) return String(ev.item.message).slice(0, 300);
  }
  return null;
}

export function parse(text) {
  const out = { model: null, toolCalls: [], shellCommands: [], finalText: "" };
  const texts = [];
  for (const ev of jsonLines(text)) {
    if (ev.type !== "item.completed" || !ev.item) continue;
    const it = ev.item;
    if (it.type === "web_search") {
      out.searched = true;
      const query = it.query || it.action?.query;
      if (typeof query === "string") (out.queries ??= []).push(query);
    }
    if (it.type === "mcp_tool_call") {
      const call = { server: it.server, name: it.tool, args: it.arguments || {} };
      out.toolCalls.push({ ...call, error: isError(it) || it.status === "declined" || panelFailed(call, it.result) });
    }
    if (it.type === "command_execution" && it.command) addShell(out, it.command, it.aggregated_output, ["failed", "declined"].includes(it.status) || it.exit_code);
    if (it.type === "agent_message" && it.text) texts.push(it.text);
  }
  out.finalText = texts.at(-1) || "";
  return out;
}

export async function run(opts) {
  const login = loginCheck();
  if (!login.ok) {
    return { cli, version: version(), model: opts.model || defaultModel(), toolCalls: [], shellCommands: [], finalText: "", exitCode: null, timedOut: false, durationMs: 0, transcriptPath: opts.transcriptPath || null, error: "login: " + login.reason };
  }
  const original = readFileSync(AUTH_FILE);
  const r = await runAgent({ cli, version, build, parse }, opts);
  const copy = opts.home && join(opts.home, "auth.json");
  if (copy && existsSync(copy)) {
    const changed = !readFileSync(copy).equals(original);
    rmSync(copy, { force: true });
    if (changed) r.error = "login: codex refreshed the login inside the scratch copy. Nothing was written back; check that `codex` still works in your own terminal.";
  }
  const failure = agentError(r.transcriptPath && existsSync(r.transcriptPath) ? readFileSync(r.transcriptPath, "utf8") : "");
  if (!r.error && failure && !r.toolCalls.length && !r.finalText) r.error = failure;
  return r;
}

export async function available() {
  const v = version();
  if (!v) return { ok: false, version: null, reason: "codex is not installed" };
  const login = loginCheck();
  if (!login.ok) return { ok: false, version: v, reason: login.reason };
  return headlessCheck({ cli, version, run });
}
