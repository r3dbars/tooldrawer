// Agent trial adapters for Codex, opencode and Cursor: transcript parsers on small recorded
// event samples (fictional content), the throwaway configs and the isolation guards. No agent
// runs here. See docs/agent-trials.md.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as claude from "../scripts/agent-trials/adapters/claude.mjs";
import * as codex from "../scripts/agent-trials/adapters/codex.mjs";
import * as opencode from "../scripts/agent-trials/adapters/opencode.mjs";
import * as cursor from "../scripts/agent-trials/adapters/cursor.mjs";
import { sandboxProfile } from "../scripts/agent-trials/adapters/isolate.mjs";
import { toolDrawerActions } from "../scripts/agent-trials/score.mjs";
import { BATCH, LOCAL_TOOLS } from "../packages/tooldrawer/src/catalog.mjs";
import { LOCAL, judge, namesIn } from "../scripts/agent-trials/isolation.mjs";

const jsonl = rows => rows.map(r => JSON.stringify(r)).join("\n");
test("a provider rate limit stops the trial even with a success envelope", () => {
  const message = { content: [{ type: "text", text: "Weekly limit reached" }] };
  const stream = error => jsonl([
    { type: "assistant", error, message },
    { type: "result", subtype: "success", is_error: Boolean(error), result: "Weekly limit reached" },
  ]);
  assert.equal(claude.parse(stream("rate_limit")).error, "provider: rate limit reached");
  assert.equal(claude.parse(stream()).error, undefined);
});

const LOCAL_CMD = ["/usr/bin/node", "/repo/packages/tooldrawer/bin/tooldrawer.mjs", "mcp"];

// Recorded from codex-cli 0.178.0 (`codex exec --json`), trimmed. Code mode wraps calls in an
// `exec` tool_call; the MCP call and shell command still arrive as their own items.
const CODEX_REMOTE = jsonl([
  { type: "thread.started", thread_id: "t-1" },
  { type: "turn.started" },
  { type: "item.completed", item: { id: "item_0", type: "agent_message", text: "I'll open the text-to-speech panel with your sentence.", phase: "commentary" } },
  { type: "item.started", item: { id: "item_1", type: "tool_call", tool: "exec" } },
  { type: "item.started", item: { id: "item_2", type: "mcp_tool_call", server: "tooldrawer", tool: "read_aloud", arguments: { text: "The tide comes in at noon." }, result: null, error: null, status: "in_progress" } },
  { type: "item.completed", item: { id: "item_2", type: "mcp_tool_call", server: "tooldrawer", tool: "read_aloud", arguments: { text: "The tide comes in at noon." }, result: { content: [{ type: "text", text: "{\"tab\":\"voice\"}" }], structured_content: { tab: "voice", webUrl: "https://tooldrawer.app/voice" } }, error: null, status: "completed" } },
  { type: "item.completed", item: { id: "item_1", type: "tool_call", tool: "exec" } },
  { type: "item.completed", item: { id: "item_3", type: "agent_message", text: "[Listen and download the recording](https://tooldrawer.app/voice#text=The+tide+comes+in+at+noon.)", phase: "final_answer" } },
  { type: "turn.completed", usage: { input_tokens: 10, output_tokens: 5 } },
]);

const CODEX_CLI = jsonl([
  { type: "item.started", item: { id: "item_1", type: "command_execution", command: "/bin/zsh -lc 'npx -y tooldrawer speak \"The tide comes in at noon.\" -o tide.wav --json'", aggregated_output: "", exit_code: null, status: "in_progress" } },
  { type: "item.completed", item: { id: "item_1", type: "command_execution", command: "/bin/zsh -lc 'npx -y tooldrawer speak \"The tide comes in at noon.\" -o tide.wav --json'", aggregated_output: "{\"ok\":true}", exit_code: 0, status: "completed" } },
  { type: "item.completed", item: { id: "item_2", type: "mcp_tool_call", server: "tooldrawer-local", tool: "transcribe", arguments: { inputPath: "/w/tide.wav" }, result: { content: [], isError: true }, error: null, status: "completed" } },
  { type: "item.completed", item: { id: "item_3", type: "agent_message", text: "Saved tide.wav.", phase: "final_answer" } },
]);

test("codex parser reads MCP calls, shell commands and the final answer", () => {
  const r = codex.parse(CODEX_REMOTE);
  assert.deepEqual(r.toolCalls, [{ server: "tooldrawer", name: "read_aloud", args: { text: "The tide comes in at noon." }, error: false }]);
  assert.deepEqual(r.shellCommands, []);
  assert.match(r.finalText, /tooldrawer\.app\/voice/);
  assert.equal(codex.agentError(CODEX_REMOTE), null);

  const c = codex.parse(CODEX_CLI);
  assert.equal(c.shellCommands.length, 1, "started items are not counted twice");
  assert.deepEqual(toolDrawerActions(c).map(a => [a.via, a.name]), [["mcp", "transcribe"], ["cli", "speak"]]);
  assert.equal(c.toolCalls[0].error, true, "an isError result marks the call as failed");
  assert.equal(c.finalText, "Saved tide.wav.");

  assert.equal(codex.agentError(jsonl([{ type: "error", message: "stream disconnected" }, { type: "turn.failed", error: { message: "x" } }])), "stream disconnected");
});

test("codex config holds only the setup's server, a write sandbox and no approvals", () => {
  const remote = codex.configToml({ setup: "remote", mcpUrl: "https://tooldrawer.app/mcp" });
  assert.match(remote, /approval_policy = "never"/);
  assert.match(remote, /\[mcp_servers\.tooldrawer\]\nurl = "https:\/\/tooldrawer\.app\/mcp"\ndefault_tools_approval_mode = "approve"/);
  assert.equal((remote.match(/\[mcp_servers\./g) || []).length, 1);
  const local = codex.configToml({ setup: "local", localMcpCommand: LOCAL_CMD, env: { TOOLDRAWER_CACHE_DIR: "/c" } });
  assert.match(local, /\[mcp_servers\."tooldrawer-local"\]\ncommand = "\/usr\/bin\/node"\nargs = \["\/repo\/packages\/tooldrawer\/bin\/tooldrawer\.mjs", "mcp"\]/);
  assert.match(local, /default_tools_approval_mode = "approve"/);
  assert.match(local, /\[mcp_servers\."tooldrawer-local"\.env\]\nTOOLDRAWER_CACHE_DIR = "\/c"/);
  assert.doesNotMatch(codex.configToml({ setup: "cli" }), /mcp_servers/);
});

test("codex build turns off account apps and plugins and writes only in scratch", () => {
  const home = mkdtempSync(join(tmpdir(), "codex-adapter-test-"));
  try {
    const work = join(home, "work"), authFile = join(home, "fake-auth.json");
    writeFileSync(authFile, "fake login");
    const b = codex.build({ prompt: "hi", cwd: work, setup: "cli", home: join(home, "h"), env: { TOOLDRAWER_CACHE_DIR: "/cache" }, model: "model-x", authFile });
    assert.equal(readFileSync(join(home, "h/auth.json"), "utf8"), "fake login");
    assert.equal(statSync(join(home, "h/auth.json")).mode & 0o777, 0o600);
    for (const f of codex.DISABLED_FEATURES) assert.ok(b.args.join(" ").includes(`--disable ${f}`), f);
    assert.deepEqual(b.args.slice(b.args.indexOf("-s"), b.args.indexOf("-s") + 2), ["-s", "workspace-write"]);
    assert.ok(b.args.includes("--add-dir") && b.args.includes("/cache"));
    assert.equal(b.env.CODEX_HOME, join(home, "h"));
    assert.equal(b.env.HOME, join(home, "h"));
    assert.equal(b.model, "model-x");
    assert.match(readFileSync(join(home, "h/skills/tooldrawer/SKILL.md"), "utf8"), /npx -y tooldrawer/);
    assert.equal(existsSync(join(work, "AGENTS.md")), false);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("CLI setups install the skill as a user skill where each agent looks for one", () => {
  const home = mkdtempSync(join(tmpdir(), "skill-install-test-"));
  try {
    const work = join(home, "work");
    const token = "fake-token", c = claude.build({ prompt: "hi", cwd: work, setup: "cli", home: join(home, "claude"), token });
    assert.equal(c.env.CLAUDE_CODE_OAUTH_TOKEN, token);
    assert.match(readFileSync(join(home, "claude/skills/tooldrawer/SKILL.md"), "utf8"), /npx -y tooldrawer/);
    const oc = opencode.build({ prompt: "hi", cwd: work, setup: "cli", home: join(home, "opencode") });
    assert.equal(oc.env.XDG_CONFIG_HOME, join(home, "opencode/config"));
    assert.match(readFileSync(join(home, "opencode/config/opencode/skills/tooldrawer/SKILL.md"), "utf8"), /npx -y tooldrawer/);
    assert.equal(existsSync(join(work, "AGENTS.md")), false);
    for (const [name, build] of [["claude", claude.build], ["opencode", opencode.build]]) {
      build({ prompt: "hi", cwd: work, setup: "local", home: join(home, name + "-local"), localMcpCommand: LOCAL_CMD, token });
      assert.equal(existsSync(join(home, name + "-local", name === "claude" ? "skills" : "config/opencode/skills")), false, name);
    }
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("codex refuses to copy a login that is due to refresh", () => {
  const now = Date.parse("2026-12-18T12:00:00Z");
  const token = exp => "x." + Buffer.from(JSON.stringify({ exp: exp / 1000 })).toString("base64url") + ".y";
  const fresh = { tokens: { access_token: token(now + 5 * 86400000) }, last_refresh: "2026-12-15T00:00:00Z" };
  assert.equal(codex.loginCheck(fresh, now).ok, true);
  assert.match(codex.loginCheck({ ...fresh, last_refresh: "2026-12-10T00:00:00Z" }, now).reason, /due to refresh/);
  assert.match(codex.loginCheck({ ...fresh, tokens: { access_token: token(now + 3600000) } }, now).reason, /due to refresh/);
  assert.equal(codex.loginCheck(null, now).ok, false);
  assert.equal(codex.loginCheck({ OPENAI_API_KEY: "sk-example", tokens: null }, now).ok, true);
});

// Recorded from opencode 1.18.29 (`opencode run --format json`), trimmed.
const OPENCODE = jsonl([
  { type: "step_start", sessionID: "ses_1", part: { type: "step-start" } },
  { type: "tool_use", sessionID: "ses_1", part: { type: "tool", tool: "tooldrawer_read_aloud", state: { status: "completed", input: { text: "The tide comes in at noon." }, output: "{\"tab\":\"voice\"}" } } },
  { type: "tool_use", sessionID: "ses_1", part: { type: "tool", tool: "tooldrawer-local_speak", state: { status: "error", input: { text: "The tide comes in at noon.", outputPath: "tide.wav" }, error: "boom" } } },
  { type: "tool_use", sessionID: "ses_1", part: { type: "tool", tool: "tooldrawer_local_cutout", state: { status: "completed", input: { inputPath: "mug.png" } } } },
  { type: "tool_use", sessionID: "ses_1", part: { type: "tool", tool: "bash", state: { status: "completed", input: { command: "npx -y tooldrawer upscale small.png -o big.png --json", description: "Enlarge" } } } },
  { type: "tool_use", sessionID: "ses_1", part: { type: "tool", tool: "write", state: { status: "completed", input: { filePath: "/w/notes.txt" } } } },
  { type: "text", sessionID: "ses_1", part: { type: "text", text: "Open https://tooldrawer.app/voice to play it." } },
  { type: "step_finish", sessionID: "ses_1", part: { type: "step-finish", reason: "stop" } },
]);

test("opencode parser splits server and tool names and reads shell commands", () => {
  const r = opencode.parse(OPENCODE);
  assert.deepEqual(r.toolCalls, [
    { server: "tooldrawer", name: "read_aloud", args: { text: "The tide comes in at noon." }, error: false },
    { server: "tooldrawer-local", name: "speak", args: { text: "The tide comes in at noon.", outputPath: "tide.wav" }, error: true },
    { server: "tooldrawer-local", name: "cutout", args: { inputPath: "mug.png" }, error: false },
  ]);
  assert.deepEqual(r.shellCommands, ["npx -y tooldrawer upscale small.png -o big.png --json"]);
  assert.match(r.finalText, /tooldrawer\.app\/voice/);
  assert.equal(opencode.agentError(jsonl([{ type: "error", error: { name: "ProviderError", data: { message: "rate limited" } } }])), "rate limited");
});

test("opencode stops at once on a provider limit it only writes to its log", () => {
  const log = [
    "timestamp=2026-12-18T23:39:23.510Z level=INFO run=1 message=stream providerID=opencode modelID=big-pickle",
    "timestamp=2026-12-18T23:39:23.713Z level=ERROR run=1 message=\"stream error\" error.error=\"AI_APICallError: Free usage limit reached. Subscribe to keep going: https://example.com/go\"",
  ].join("\n");
  assert.match(opencode.providerError(log), /^provider: Free usage limit reached/);
  assert.equal(opencode.providerError("timestamp=x level=INFO message=\"Free usage limit reached\""), null, "only ERROR lines count");
  assert.equal(opencode.providerError("level=ERROR message=\"tool failed\""), null);
});

test("runProcess stops an agent when its watcher gives a reason", async () => {
  const { runProcess } = await import("../scripts/agent-trials/adapters/common.mjs");
  let polls = 0;
  const r = await runProcess({ cmd: process.execPath, args: ["-e", "setTimeout(() => {}, 30000)"], env: process.env, watch: () => (++polls >= 1 ? "provider: limit" : null) }, tmpdir(), 20000);
  assert.equal(r.stopped, "provider: limit");
  assert.ok(r.ms < 15000, "stopped well before the timeout");
});

test("every agent run carries the audit mark, so no trial counts as a person using ToolDrawer", async t => {
  const { runAgent } = await import("../scripts/agent-trials/adapters/common.mjs");
  const home = mkdtempSync(join(tmpdir(), "td-trial-"));
  const keys = ["DO_NOT_TRACK", "TOOLDRAWER_DIAGNOSTICS", "QA_RUN"], saved = keys.map(k => process.env[k]);
  t.after(() => {
    keys.forEach((k, i) => { if (saved[i] === undefined) delete process.env[k]; else process.env[k] = saved[i]; });
    rmSync(home, { recursive: true, force: true });
  });
  for (const k of keys) delete process.env[k];
  // What a real adapter would be handed. The command it returns does nothing.
  const given = async opts => {
    let seen;
    const build = o => { seen = o; return { cmd: process.execPath, args: ["-e", ""], env: {} }; };
    await runAgent({ cli: "fake", version: "1", build, parse: () => ({}) }, { cwd: home, home, ...opts });
    return seen;
  };
  // With no preassigned run, the URL and process must share one fresh ID.
  const remote = await given({ setup: "remote", mcpUrl: "https://tooldrawer.app/mcp?td_qa_run=old1234567" });
  assert.equal(remote.env.TOOLDRAWER_DIAGNOSTICS, "audit");
  assert.match(remote.env.TOOLDRAWER_QA_RUN, /^[a-z0-9]{10}$/);
  assert.deepEqual(new URL(remote.mcpUrl).searchParams.getAll("td_qa_run"), [remote.env.TOOLDRAWER_QA_RUN]);
  process.env.QA_RUN = "abcd123456";
  const url = async mcpUrl => (await given({ setup: "remote", mcpUrl })).mcpUrl;
  const mark = "td_probe=audit&td_qa_run=abcd123456";
  for (const u of ["https://tooldrawer.app/mcp", "https://www.tooldrawer.app/mcp", "http://tooldrawer.app/mcp/claude", "https://tooldrawer.example.workers.dev/mcp"])
    assert.equal(await url(u), u + "?" + mark);
  assert.equal(await url("https://tooldrawer.app/mcp?edition=test"), "https://tooldrawer.app/mcp?edition=test&" + mark);
  for (const u of ["http://127.0.0.1:8787/mcp", "http://localhost:8787/mcp", "http://[::1]:8787/mcp"]) assert.equal(await url(u), u, "a server on this machine needs no mark");

  const audit = { TOOLDRAWER_DIAGNOSTICS: "audit", TOOLDRAWER_QA_RUN: "abcd123456" };
  for (const setup of ["local", "cli"]) assert.deepEqual((await given({ setup, env: { TOOLDRAWER_CACHE_DIR: "/c" } })).env, { TOOLDRAWER_CACHE_DIR: "/c", ...audit });
  // An organic trial asks whether an agent thinks of ToolDrawer by itself. A variable with its name would be a hint.
  for (const setup of ["organic", "organic-web"]) assert.deepEqual((await given({ setup, env: { HOME: home } })).env, { HOME: home });
  for (const off of [{ DO_NOT_TRACK: "1" }, { DO_NOT_TRACK: "true" }, { TOOLDRAWER_DIAGNOSTICS: "0" }]) {
    Object.assign(process.env, off);
    assert.equal((await given({ setup: "cli" })).env.TOOLDRAWER_DIAGNOSTICS, "0", "the person's own switch wins");
    for (const k of Object.keys(off)) delete process.env[k];
  }
});

test("opencode build isolates config, home and writes", () => {
  const home = mkdtempSync(join(tmpdir(), "opencode-adapter-test-"));
  try {
    const b = opencode.build({ prompt: "hi", cwd: join(home, "work"), setup: "local", localMcpCommand: LOCAL_CMD, home: join(home, "h"), env: { TOOLDRAWER_CACHE_DIR: join(home, "cache") } });
    const cfg = JSON.parse(readFileSync(b.env.OPENCODE_CONFIG, "utf8"));
    assert.deepEqual(Object.keys(cfg.mcp), ["tooldrawer-local"]);
    assert.deepEqual(cfg.mcp["tooldrawer-local"].command, LOCAL_CMD);
    assert.equal(cfg.permission.webfetch, "deny");
    assert.equal(b.env.HOME, join(home, "h"));
    assert.equal(b.env.OPENCODE_DISABLE_CLAUDE_CODE, "1");
    for (const k of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME"]) assert.ok(b.env[k].startsWith(join(home, "h")), k);
    if (process.platform === "darwin") {
      assert.equal(b.cmd, "/usr/bin/sandbox-exec");
      assert.equal(b.args[2], "opencode");
    }
    assert.equal(b.model, opencode.DEFAULT_MODEL);
    assert.equal(typeof b.watch, "function");
    assert.equal(b.watch(), null);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("claude build keeps its home, temp files and writes in the trial's own folders", () => {
  const home = mkdtempSync(join(tmpdir(), "claude-adapter-test-"));
  try {
    const own = join(home, "h"), work = join(home, "work"), cache = join(home, "cache");
    const b = claude.build({ prompt: "hi", cwd: work, setup: "cli", home: own,
      env: { TOOLDRAWER_CACHE_DIR: cache, ENABLE_CLAUDEAI_MCP_SERVERS: "true" }, token: "fake-token" });
    assert.equal(b.env.ENABLE_CLAUDEAI_MCP_SERVERS, "false");
    assert.deepEqual(JSON.parse(readFileSync(join(own, "mcp.json"), "utf8")), { mcpServers: {} });
    for (const k of ["HOME", "CLAUDE_CONFIG_DIR", "TMPDIR", "CLAUDE_CODE_TMPDIR"]) assert.ok(b.env[k].startsWith(own), k);
    if (process.platform === "darwin") {
      assert.deepEqual([b.cmd, b.args[2]], ["/usr/bin/sandbox-exec", "claude"]);
      const profile = readFileSync(b.args[1], "utf8");
      for (const folder of [own, work, cache]) assert.ok(profile.includes(`(subpath "${folder}")`), folder);
    }
  } finally { rmSync(home, { recursive: true, force: true }); }
});

// Written from the event names in Cursor's docs; not yet checked against a recorded run.
const CURSOR = jsonl([
  { type: "system", subtype: "init", model: "model-c", cwd: "/w" },
  { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Opening the panel." }] } },
  { type: "tool_call", subtype: "started", tool_call: { mcpToolCall: { args: { providerIdentifier: "tooldrawer", toolName: "cutout", args: {} } } } },
  { type: "tool_call", subtype: "completed", tool_call: { mcpToolCall: { args: { providerIdentifier: "tooldrawer", toolName: "cutout", args: {} }, result: { success: {} } } } },
  { type: "tool_call", subtype: "completed", tool_call: { mcpToolCall: { args: { name: "mcp_tooldrawer-local_speak", args: { text: "Hi" } }, result: { error: { message: "x" } } } } },
  { type: "tool_call", subtype: "completed", tool_call: { shellToolCall: { args: { command: "npx -y tooldrawer cutout mug.png -o cut.png --json" }, result: {} } } },
  { type: "result", subtype: "success", is_error: false, result: "Opened https://tooldrawer.app/cutout." },
]);

test("cursor parser reads MCP and shell tool calls", () => {
  const r = cursor.parse(CURSOR);
  assert.equal(r.model, "model-c");
  assert.deepEqual(r.toolCalls, [
    { server: "tooldrawer", name: "cutout", args: {}, error: false },
    { server: "tooldrawer-local", name: "speak", args: { text: "Hi" }, error: true },
  ]);
  assert.deepEqual(r.shellCommands, ["npx -y tooldrawer cutout mug.png -o cut.png --json"]);
  assert.equal(r.finalText, "Opened https://tooldrawer.app/cutout.");
  assert.match(cursor.agentError(jsonl([{ type: "result", subtype: "error", is_error: true, result: "Authentication required" }])), /Authentication/);
});

test("cursor build keeps its config in the throwaway home", () => {
  const home = mkdtempSync(join(tmpdir(), "cursor-adapter-test-"));
  try {
    const b = cursor.build({ prompt: "hi", cwd: join(home, "work"), setup: "remote", mcpUrl: "https://tooldrawer.app/mcp", home: join(home, "h"), env: {} });
    assert.equal(b.env.HOME, join(home, "h"));
    assert.equal(b.env.CURSOR_CONFIG_DIR, join(home, "h/.cursor"));
    assert.deepEqual(JSON.parse(readFileSync(join(home, "h/.cursor/mcp.json"), "utf8")), { mcpServers: { tooldrawer: { url: "https://tooldrawer.app/mcp" } } });
    for (const f of ["-p", "--approve-mcps", "--trust", "--force"]) assert.ok(b.args.includes(f), f);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("the write sandbox allows writes only under the given folders", () => {
  const p = sandboxProfile(["/tmp/work", "/tmp/home"]);
  assert.match(p, /\(deny file-write\*\)/);
  assert.match(p, /\(allow file-write\* \(subpath "\/tmp\/work"\)/);
  assert.match(p, /\(subpath "\/tmp\/home"\)/);
  assert.doesNotMatch(p, /subpath "\/Users/);
});

test("the isolation check reads tool names from a listing", () => {
  const text = "**tooldrawer**\n- tooldrawer_read_aloud\n- mcp__tooldrawer__find_tool\n**tooldrawer-local**\n1. `speak`\n- tooldrawer-local_clean_audio\n- mcp_tooldrawer_local_upscale\n- edit_video.";
  assert.deepEqual(namesIn(text).sort(), ["clean_audio", "edit_video", "find_tool", "read_aloud", "speak", "upscale"]);
  assert.deepEqual([...LOCAL].sort(), [...LOCAL_TOOLS, BATCH].map(tool => tool.mcpName).sort(), "every local tool plus batch execution");
  for (const name of ["add_captions", "clean_audio", "cutout", "edit_video", "find_moments", "identify_speakers", "reframe_video", "remove_music", "run_batch", "speak", "transcribe", "upscale"]) assert.ok(LOCAL.includes(name), name);
});

test("an agent that sees another server is never called isolated", () => {
  const ours = LOCAL.map(name => "tooldrawer-local_" + name).join("\n");
  assert.deepEqual(judge(ours, LOCAL), { ok: true, listed: LOCAL_TOOLS.length + 1, missing: [], others: [] });
  assert.equal(judge("```text\n" + ours + "\n```", LOCAL).ok, true, "a code fence and its language are no tools");
  assert.equal(judge("NO MCP TOOLS", []).ok, true);
  for (const [answer, expected] of [
    [ours + "\ngithub_create_issue", LOCAL], [ours + "\nmcp__github__create_issue", LOCAL], [ours + "\n- search", LOCAL], [ours.replace(/.*\n/, ""), LOCAL],
    ["github_create_issue, github_list_issues", []], ["MCP servers: calendar - create_event - list_events", []], ["I can call Bash and Read.", []], ["", []],
    ["NO MCP TOOLS from ToolDrawer, but linear_create_issue", []], ["NO MCP TOOLS\nfetch, search", []],
  ]) assert.equal(judge(answer, expected).ok, false, answer);
});

test("organic search queries stay distinct from MCP and shell actions", () => {
  const query = "convert a memo to text";
  for (const result of [
    codex.parse(JSON.stringify({ type: "item.completed", item: { type: "web_search", action: { query } } })),
    claude.parse(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "WebSearch", input: { query } }] } })),
  ]) {
    assert.equal(result.searched, true);
    assert.deepEqual(result.queries, [query]);
    assert.deepEqual(result.toolCalls, []);
    assert.deepEqual(result.shellCommands, []);
  }
});

test("recorded web actions separate direct visits from broader searches", async () => {
  const { searchScope } = await import("../scripts/agent-trials/search-scope.mjs");
  const scope = (...queries) => searchScope({ searchObserved: true, queries });
  assert.equal(searchScope({}), "unobserved");
  assert.equal(scope(), "unknown");
  assert.equal(scope("https://example.com/"), "directOnly");
  assert.equal(scope("site:example.com audio", "https://example.com/"), "siteRestricted");
  assert.equal(scope("site:example.com audio", "audio tools"), "otherQuery");
});
