// Unmodified requests. Do not mention available tools or request a structured choice. Codex gets the
// package's MCP server (local) or a local Worker's (remote), and one real session for each request.
//
//   node scripts/agent-trials/spontaneous.mjs <local|remote> <run-name> <absolute-cli-path|worker-url> [sessions at once, 1-6] [--skill]
import { writeFileSync, appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, isAbsolute, dirname } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { guardArgs, refuse } from "../args.mjs";
import { ROOT, HOSTED_SERVER, LOCAL_SERVER, RUN_NAME, installSkill, SKILL_FILE } from "./adapters/common.mjs";
import { cliCommands, CLI_INFO, CLI_TO_MCP } from "./score.mjs";
import * as codex from "./adapters/codex.mjs";

guardArgs(null, import.meta);
const [setup, run, target, parallel = "3", extra] = process.argv.slice(2);
if (
  !["local", "remote"].includes(setup) ||
  !RUN_NAME.test(run || "") ||
  !target ||
  (extra !== undefined && extra !== "--skill") ||
  !/^[1-6]$/.test(parallel)
)
  refuse("Name the setup, the run and its target, then a number from 1 to 6.", import.meta);
const local = setup === "local";
if (local && (!isAbsolute(target) || !existsSync(target))) throw Error("Missing CLI");
if (!local && !/^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(target))
  throw Error("Use a local worker to keep evaluation traffic out of production");
const read = (path) => JSON.parse(readFileSync(join(ROOT, path)));
const tasks = [
  ...read("tests/organic-100.json"),
  ...read("tests/agent-trials/tasks-cannot.json").tasks.map((t) => ({ ...t, tool: null, split: "control" })),
];
const dir = join(ROOT, "dist/installed", run);
const cache = join(ROOT, "dist/installed/cache");
for (const d of [dir, cache]) mkdirSync(d, { recursive: true, mode: 0o700 });
const file = join(dir, setup + "-ordinary.jsonl");
const fingerprint = createHash("sha256").update(readFileSync(new URL(import.meta.url)));
if (extra) fingerprint.update(readFileSync(SKILL_FILE));
if (local) {
  for (const path of [
    target,
    join(dirname(target), "../src/mcp-server.mjs"),
    join(dirname(target), "../package.json"),
  ])
    fingerprint.update(readFileSync(path));
} else {
  for (const method of ["initialize", "tools/list"]) {
    const params =
      method === "initialize"
        ? { protocolVersion: "2025-06-18", clientInfo: { name: "benchmark", version: "1" }, capabilities: {} }
        : {};
    const res = await fetch(target, {
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    const body = await res.text();
    const result = JSON.parse(
      body.startsWith("event:") || body.startsWith("data:") ? body.match(/^data: (.*)$/m)[1] : body,
    ).result;
    if (!res.ok || !result) throw Error("Cannot inspect local Worker");
    fingerprint.update(JSON.stringify(result));
  }
}
const hash = createHash("sha256")
  .update(JSON.stringify([tasks, target, fingerprint.digest("hex"), codex.version(), codex.defaultModel()]))
  .digest("hex");
const prior = existsSync(file)
  ? readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((s) => JSON.parse(s))
  : [];
if (prior.some((r) => r.hash !== hash)) throw Error("Choose a fresh run name");
const done = new Set(prior.filter((r) => r.status === "answered").map((r) => r.id));
const queue = tasks.filter((t) => !done.has(t.id));
let stop = false;
async function ask({ id, tool, split, prompt, fixtures }) {
  const temp = mkdtempSync(join(tmpdir(), "request-"));
  const cwd = join(temp, "work"),
    home = join(temp, "home");
  mkdirSync(cwd);
  try {
    if (extra) installSkill(join(home, "skills"));
    if (fixtures?.includes("draft.txt"))
      writeFileSync(join(cwd, "draft.txt"), "Remote work has changed how small teams plan their week.\n");
    const response = await codex.run({
      setup,
      home,
      cwd,
      prompt,
      timeoutMs: 90000,
      ...(local
        ? {
            localMcpCommand: [process.execPath, target, "mcp"],
            env: { TOOLDRAWER_CACHE_DIR: cache, TD_SPEECH_DIR: cwd },
          }
        : { mcpUrl: target }),
    });
    const { model, version, finalText, exitCode, error, durationMs, toolCalls, shellCommands } = response;
    const status = error || exitCode !== 0 || !finalText.trim() ? "unavailable" : "answered";
    const expected = local ? tool : { speak: "voice", clean_audio: "clean-audio" }[tool] || tool;
    const calls = toolCalls
      .filter((c) => c.server === (local ? LOCAL_SERVER : HOSTED_SERVER))
      .map((c) => {
        const name = local
          ? c.name
          : c.name === "open_tool"
            ? c.args?.tool_id
            : c.name === "cutout" && c.args?.mode === "object"
              ? "grab"
              : c.name;
        return {
          name: local
            ? name
            : { read_aloud: "voice", transcribe_audio: "transcribe", clean_audio: "clean-audio", edit_video: "edit-video", add_captions: "add-captions", reframe_video: "reframe-video" }[name] || name,
          error: c.error,
          inputProvided: local && Object.keys(c.args ?? {}).length > 0,
        };
      });
    const correct = Boolean(expected && calls.some((c) => c.name === expected && !c.error));
    const mention = /\btool[ -]?drawer\b/i.test(finalText);
    const row = {
      id,
      tool,
      split,
      hash,
      skill: Boolean(extra),
      model,
      version,
      status,
      ms: durationMs,
      at: new Date().toISOString(),
      calls,
      correct,
      mention,
      exitCode,
      timedOut: Boolean(response.timedOut),
      inputProvided: calls.some((c) => c.inputProvided),
      cli: shellCommands
        .flatMap((shell) => cliCommands(shell))
        .filter((sub) => !CLI_INFO.has(sub) && Object.hasOwn(CLI_TO_MCP, sub)),
      shell: shellCommands.length > 0,
      answer: status === "answered" ? finalText : null,
    };
    appendFileSync(file, JSON.stringify(row) + "\n", { mode: 0o600 });
    console.log(id, status, correct, mention);
    if (status === "unavailable" && !response.timedOut) stop = true;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
await Promise.all(
  Array.from({ length: Number(parallel) }, async () => {
    while (queue.length && !stop) await ask(queue.shift());
  }),
);
if (stop) process.exitCode = 1;
