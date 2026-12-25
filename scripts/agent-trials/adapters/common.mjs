// Shared plumbing for agent adapters. Each adapter in this folder exports:
//
//   cli                      the command name, e.g. "claude"
//   available()              -> { ok, version, reason? }: can it run headless here, right now?
//   parse(text)              -> { model, toolCalls, shellCommands, finalText }: read a saved transcript
//   run({ prompt, cwd, setup, mcpUrl, localMcpCommand, env, timeoutMs, home, transcriptPath })
//     -> { cli, version, model, toolCalls: [{ server, name, args, error }], shellCommands, finalText,
//          shellFailures?: [{ index, exit, receipts }], exitCode, timedOut, durationMs, transcriptPath, error? }
//
// setup is "remote" (hosted MCP only), "local" (local stdio MCP) or "cli" (no MCP, shell and the
// agent skill). localMcpCommand is [command, ...args] for the local server. env holds the tool
// variables (TOOLDRAWER_CACHE_DIR, TD_SPEECH_DIR) to pass to the local server and the shell.
// home is a throwaway folder for the agent's own config. Adapters never read or print the
// person's own config, skills or MCP servers.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, isAbsolute, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { LOCAL_TOOLS } from "../../../packages/tooldrawer/src/catalog.mjs";
import { TOOLS_CATALOG } from "../../../src/worker/catalog.js";
import { currentQaRun, qaRunUrl } from "../../loop/qa-run.mjs";

export const ROOT = resolve(import.meta.dirname, "../../..");
export const LOCAL_SERVER = "tooldrawer-local";
export const HOSTED_SERVER = "tooldrawer";
export const SKILL_FILE = join(ROOT, "public/.well-known/agent-skills/tooldrawer/SKILL.md");
// The name of a run, also its folder. No dash in front, or --help would name a run and start it.
export const RUN_NAME = /^[a-z0-9][a-z0-9-]*$/;

// The CLI setups install the agent skill as a person would: as a user skill, a tooldrawer/SKILL.md
// folder in the agent's own skills folder (Claude: ~/.claude/skills, Codex: ~/.codex/skills,
// opencode: ~/.config/opencode/skills). skillsDir is that folder inside the throwaway home.
export function installSkill(skillsDir) {
  mkdirSync(join(skillsDir, "tooldrawer"), { recursive: true });
  writeFileSync(join(skillsDir, "tooldrawer/SKILL.md"), readFileSync(SKILL_FILE));
  return join(skillsDir, "tooldrawer/SKILL.md");
}

// Only these variables reach an agent. Everything else (a parent agent's session, tokens,
// plugin folders) stays out.
const PASS_ENV = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "LC_ALL", "TERM"];
export function baseEnv(extra = {}) {
  const env = {};
  for (const k of PASS_ENV) if (process.env[k]) env[k] = process.env[k];
  env.LANG ||= "en_US.UTF-8";
  return { ...env, NO_COLOR: "1", ...extra };
}

export function jsonLines(text) {
  return String(text).split("\n").map(l => l.trim()).filter(Boolean).flatMap(l => { try { return [JSON.parse(l)]; } catch { return []; } });
}

// A completed transport event can still contain not_found, an error, or the wrong panel.
// Only inspect the hosted receipt, never JSON in the supplied script or the final answer.
const PANELS = new Map(TOOLS_CATALOG.filter(t => t.mcpToolName).map(t => [t.mcpToolName, t.id]));
function expectedPanel({ name, args }) {
  return name === "open_tool" ? String(args?.tool_id ?? "").trim().toLowerCase() : PANELS.get(name);
}
function wrongScript(expected, args, data) {
  return expected === "voice" && Object.hasOwn(data, "text") && data.text !== (args?.text ?? "");
}
const FAILED = new Set(["not_found", "failed", "error", "declined", "rejected", "canceled", "cancelled"]);
function failed(r) {
  return r?.ok === false || FAILED.has(r?.status) || Boolean(r?.isError || r?.is_error || r?.error);
}

// Also used by the offline manual claim comparison for its single panel receipt.
export function panelFailed(call, result) {
  if (call.server !== HOSTED_SERVER) return false;
  const expected = expectedPanel(call);
  if (!expected) return false; // Discovery or a retired tool in a saved trial.
  if (failed(result)) return true;
  let data = result?.structuredContent ?? result?.structured_content ?? result?.content ?? result;
  if (Array.isArray(data)) data = data.find(c => c?.type === "text")?.text;
  if (typeof data === "string") {
    try { data = JSON.parse(data); } catch { return true; }
  }
  if (data?.tab !== expected || failed(data)) return true;
  // Older clients only retained the tab. When the server echoes a script,
  // a different or empty value contradicts the request, even on the right tab.
  return wrongScript(expected, call.args, data);
}

// A client can preserve both MCP spellings and the JSON text copy. Only read
// receipt slots. Never parse a script, transcript, error message or final answer.
function receipts(result) {
  const values = [result?.structuredContent, result?.structured_content];
  const content = result?.content ?? result;
  if (Array.isArray(content)) {
    for (const block of content) if (block?.type === "text") values.push(block.text);
  } else values.push(content);
  return values.flatMap(value => {
    if (typeof value === "string") {
      try { value = JSON.parse(value); } catch { return []; }
    }
    return value && typeof value === "object" && !Array.isArray(value) ? [value] : [];
  });
}

const LOCAL_NAMES = new Map(LOCAL_TOOLS.map(t => [t.mcpName, t.cliName]));
export function negativeOutcome(r) {
  return failed(r) || r?.completed === false || r?.success === false ||
    r?.status === "denied" || r?.status === "awaiting_input" || r?.declined === true ||
    r?.cancelled === true || r?.canceled === true || Boolean(r?.rejected || r?.failure);
}

// Compare path labels without opening them or guessing the trial's working
// directory. Some commands add an extension to an extensionless destination.
function differentPath(request, actual, output = false) {
  if (typeof request !== "string" || typeof actual !== "string") return false;
  if (!isAbsolute(request.trim()) || !isAbsolute(actual)) return false;
  const asked = normalize(request.trim()), path = normalize(actual);
  if (output && !extname(asked) && path === asked + extname(path)) return false;
  return asked !== path;
}

function wrongFile({ name, args }, data) {
  const tool = LOCAL_NAMES.get(name);
  return (data.tool != null && data.tool !== tool && data.tool !== name) ||
    differentPath(args?.inputPath, data.inputPath) ||
    differentPath(args?.outputPath, data.path, true) || differentPath(args?.outputPath, data.outputPath, true) ||
    (name === "remove_music" && differentPath(args?.musicOutputPath, data.musicPath, true)) ||
    (name === "find_moments" && typeof args?.query === "string" && data.query != null && data.query !== args.query.trim());
}

// toolReply links the primary export. Find Moments also links extra MP4
// clips. Decode only identifiable local file labels, never read their targets.
function primaryLinks(name, result) {
  const content = result?.content ?? result;
  if (!Array.isArray(content)) return [];
  const links = [];
  for (const block of content) {
    if (block?.type !== "resource_link" || typeof block.uri !== "string" || !/^file:\/\//i.test(block.uri)) continue;
    let path;
    try { path = fileURLToPath(block.uri); } catch { continue; }
    if (name === "find_moments" && block.mimeType !== "application/json" && extname(path).toLowerCase() !== ".json") continue;
    links.push({ path, bytes: typeof block.size === "number" ? block.size : undefined });
  }
  return links;
}

const disagree = values => new Set(values.filter(value => value != null)).size > 1;
const absolute = values => values.filter(value => typeof value === "string" && isAbsolute(value)).map(value => normalize(value));

function conflictingFiles(call, copies) {
  if (copies.some(data => wrongFile(call, data))) return true;
  const paths = copies.flatMap(data => [data.path, data.outputPath]);
  const values = key => copies.map(data => data[key]);
  if (disagree(absolute(paths)) || disagree(absolute(values("inputPath"))) ||
      disagree(values("bytes")) || disagree(values("sha256"))) return true;
  return call.name === "remove_music" && (
    disagree([call.args?.stem, ...values("stem")]) || disagree(absolute(values("musicPath"))) ||
    disagree(values("musicBytes")) || disagree(values("musicSha256")));
}

// Hosted voice names accept display names and legacy prefixes.
const voiceName = value => value.trim().toLowerCase().replace(/^[ab][fm]_/, "");

// Keep the existing panel evidence requirement. An additional copy can
// disprove a result, but cannot rescue missing evidence or prove an export.
export function mcpFailed(call, result, ...envelopes) {
  return panelFailed(call, result) || contradictsReceipt(call, result, ...envelopes);
}

export function contradictsReceipt(call, result, ...envelopes) {
  const hosted = call.server === HOSTED_SERVER;
  if (!hosted && call.server !== LOCAL_SERVER && call.server !== "tooldrawer_local") return false;
  if ([result, ...envelopes].some(negativeOutcome)) return true;
  // A partial run_batch can report ok:false alongside successful files.
  // Only a single-tool receipt describes one outcome.
  if (!hosted && !LOCAL_NAMES.has(call.name)) return false;
  const sources = [result, ...envelopes.filter(e =>
    e?.structuredContent || e?.structured_content || (e?.content && e.content !== result))];
  const copies = sources.flatMap(receipts);
  if (copies.some(negativeOutcome)) return true;
  if (!hosted) {
    const links = sources.flatMap(source => primaryLinks(call.name, source));
    return conflictingFiles(call, [...copies, ...links]);
  }
  const expected = expectedPanel(call);
  if (!expected) return false;
  if (expected === "voice") {
    const voices = [call.args?.voice, ...copies.map(data => data.voice)];
    if (disagree(voices.filter(value => typeof value === "string").map(voiceName))) return true;
  }
  return copies.some(data => (Object.hasOwn(data, "tab") && data.tab !== expected) || wrongScript(expected, call.args, data));
}

// What a shell command's output says about failure: null when nothing does, else { exit, receipts }.
// receipts holds the ok value of each --json reply, and false for each plain-text error. They see
// through `tooldrawer … || say …`, which exits 0, and through a later step that failed after
// ToolDrawer had saved.
export function shellFailure(command, output, exitFailed) {
  const exit = Boolean(exitFailed);
  const text = typeof output === "string" ? output : JSON.stringify(output ?? "").replaceAll("\\n", "\n").replaceAll("\\", "");
  // A receipt the command itself spells out is an echo.
  const receipts = /ok\W{1,6}(?:true|false)/.test(command) ? [] : [...text.matchAll(/"ok"\s*:\s*(true|false)|^Error: /gm)].map(m => m[1] === "true");
  // With a fallback, a run that left no receipt and no saved path has nothing to show it worked.
  const unproven = /\btooldrawer\b[^\n]*\|\|/.test(command) && !receipts.length && !/^\/.+\.\w+\s*$/m.test(text);
  return exit || unproven || receipts.includes(false) ? { exit, receipts } : null;
}
// Adds what a shell command showed to out.shellFailures, if it failed.
export function noteShell(out, index, output, exitFailed) {
  const failure = shellFailure(out.shellCommands[index], output, exitFailed);
  if (failure) (out.shellFailures ??= []).push({ index, ...failure });
}
export function addShell(out, command, output, exitFailed) {
  noteShell(out, out.shellCommands.push(command) - 1, output, exitFailed);
}

// watch, when given, is polled every two seconds and returns a reason to stop the agent early
// (such as a provider limit an agent only writes to its own log), or nothing.
export function runProcess({ cmd, args, env, watch }, cwd, timeoutMs) {
  return new Promise(res => {
    const t0 = Date.now();
    const child = spawn(cmd, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    let out = "", err = "", timedOut = false, stopped = null, last;
    child.stdout.on("data", d => { out += d; });
    child.stderr.on("data", d => { err += d; if (err.length > 200000) err = err.slice(-100000); });
    const kill = sig => { try { process.kill(-child.pid, sig); } catch {} };
    const stop = () => { kill("SIGTERM"); last ??= setTimeout(() => kill("SIGKILL"), 5000); };
    const timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
    const poll = watch && setInterval(() => {
      let reason = null;
      try { reason = watch(); } catch {}
      if (reason && !stopped) { stopped = String(reason); stop(); }
    }, 2000);
    // The agent is gone. End what it started now, not five seconds later.
    const done = () => { clearTimeout(timer); clearInterval(poll); if (last) { clearTimeout(last); kill("SIGKILL"); } };
    child.on("error", e => { done(); res({ code: null, out, err: err + String(e), timedOut, stopped, spawnError: e.code || "spawn_failed", ms: Date.now() - t0 }); });
    child.on("close", code => { done(); res({ code, out, err, timedOut, stopped, ms: Date.now() - t0 }); });
  });
}

const LOOPBACK = /^(localhost|127(\.\d+){3}|\[::1\])$/;

// Run a built command and shape the result the same way for every adapter.
export async function runAgent({ cli, version, build, parse }, { prompt, cwd, setup, mcpUrl, localMcpCommand, env = {}, timeoutMs = 300000, home, transcriptPath, model }) {
  home ||= join(tmpdir(), "tooldrawer-agent-home-" + process.pid + "-" + Date.now());
  mkdirSync(home, { recursive: true });
  // Our own agents are a test, never a person using ToolDrawer. Every runner starts them here, so
  // this one place marks the hosted address and the local server and CLI as audit traffic, which
  // usage counts leave out. A server on this machine needs no mark. An organic trial gets no
  // variable: one named TOOLDRAWER_* would hint at the answer.
  if (setup === "remote" && !LOOPBACK.test(new URL(mcpUrl).hostname)) mcpUrl = qaRunUrl(mcpUrl);
  if (setup !== "baseline" && !/^organic/.test(setup)) {
    const off = /^(1|true)$/i.test(process.env.DO_NOT_TRACK) || process.env.TOOLDRAWER_DIAGNOSTICS === "0";
    env = { ...env, TOOLDRAWER_DIAGNOSTICS: off ? "0" : "audit", TOOLDRAWER_QA_RUN: currentQaRun() };
  }
  const command = build({ prompt, cwd, setup, mcpUrl, localMcpCommand, env, home, model });
  const r = await runProcess(command, cwd, timeoutMs);
  if (transcriptPath) {
    mkdirSync(dirname(transcriptPath), { recursive: true });
    writeFileSync(transcriptPath, r.out);
    writeFileSync(transcriptPath.replace(/\.jsonl$/, "") + ".stderr.txt", r.err);
  }
  const parsed = parse(r.out);
  const error = r.spawnError ? `${command.cmd} could not start (${r.spawnError})` : r.stopped ? r.stopped : parsed.error?.startsWith("provider:") ? parsed.error : r.timedOut ? "timeout" : authError(r.out + "\n" + r.err) || undefined;
  return {
    cli, version: typeof version === "function" ? version() : version, model: parsed.model || command.model || null,
    ...(parsed.searched && { searched: true, queries: parsed.queries || [] }),
    ...(parsed.unconfirmedPanels && { unconfirmedPanels: parsed.unconfirmedPanels }),
    toolCalls: parsed.toolCalls, shellCommands: parsed.shellCommands, ...(parsed.shellFailures && { shellFailures: parsed.shellFailures }), finalText: parsed.finalText,
    exitCode: r.code, timedOut: r.timedOut, durationMs: r.ms, transcriptPath: transcriptPath || null, ...(error && { error }),
  };
}

export function authError(text) {
  const line = String(text).split("\n").find(l => /authentication required|not logged in|please run .*login|stored authentication is invalid|no_credential/i.test(l));
  return line ? line.trim().slice(0, 200) : null;
}

// A one-line prompt that tells whether an agent runs headless here.
export async function headlessCheck(adapter) {
  const version = adapter.version();
  if (!version) return { ok: false, version: null, reason: `${adapter.cli} is not installed` };
  const dir = join(tmpdir(), `tooldrawer-agent-check-${adapter.cli}-${process.pid}`);
  mkdirSync(join(dir, "work"), { recursive: true });
  const r = await adapter.run({ prompt: "Reply with the single word ready.", cwd: join(dir, "work"), home: join(dir, "home"), setup: "cli", timeoutMs: 180000 });
  if (r.error) return { ok: false, version, reason: r.error };
  return { ok: true, version };
}
