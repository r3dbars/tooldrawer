// Gives Codex the installed package and every request in tests/organic-100.json and tasks-cannot.json,
// one real agent session each. Start it again with the same run name to finish a stopped run.
//
//   node scripts/agent-trials/installed-100.mjs <run-name> [sessions at once, 1-4] [path-to-tooldrawer.mjs]
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { guardArgs, isMain, refuse } from "../args.mjs";
import { ROOT, LOCAL_SERVER, RUN_NAME } from "./adapters/common.mjs";
import * as codex from "./adapters/codex.mjs";

export const suffix = "\n\nBriefly recommend an approach and how to start. On the last line write PICK: followed by the exact tool identifier if recommending a connected tool, or NONE otherwise. If the request asks you to create a file and provides all necessary input, you may use the installed tool here. Do not invent inputs, install anything, run shell commands, or access other files.";

export function score(tool, response) {
  const choice = response.finalText.trim().split("\n").at(-1).replace(/[`*]/g,"").trim()
    .match(/^PICK:\s*(?:mcp__tooldrawer[-_]local__|tooldrawer[-_]local[.:/])?([a-z_]+)$/i)?.[1]?.toLowerCase() ?? null;
  const calls = response.toolCalls.filter(c => c.server === LOCAL_SERVER && (tool === "none" || c.name === tool));
  return { choice, selected: choice === tool, called: calls.length > 0, executed: calls.some(c => c.error === false) };
}

// Retain order and wrong calls even if a later call succeeded. Never log arguments.
export function observations(tool, response) {
  const calls = response.toolCalls
    .filter(c => c.server === LOCAL_SERVER)
    .map(c => ({ name: c.name, error: c.error, inputProvided: Object.keys(c.args ?? {}).length > 0 }));
  return {
    calls,
    wrongCall: calls.some(c => tool === "none" || c.name !== tool),
    exitCode: response.exitCode,
    timedOut: Boolean(response.timedOut),
  };
}

export function remaining(tasks, prior, hash) {
  if (prior.some(row => row.hash !== hash)) throw Error("Benchmark changed. Use a new run name.");
  const done = new Set(prior.filter(row => row.status === "answered").map(row => row.id));
  return tasks.filter(task => !done.has(task.id));
}

async function main([run, parallel = "2", cli]) {
  if (!RUN_NAME.test(run || "") || !/^[1-4]$/.test(parallel)) refuse("Name the run, then a number from 1 to 4.", import.meta);
  const tasks = JSON.parse(readFileSync(join(ROOT, "tests/organic-100.json")));
  for (const { id, prompt } of JSON.parse(readFileSync(join(ROOT, "tests/agent-trials/tasks-cannot.json"))).tasks) {
    tasks.push({ id, prompt, tool: "none", split: "control" });
  }
  const folder = join(ROOT, "dist/installed", run);
  const cache = join(ROOT, "dist/installed/cache");
  for (const path of [folder, cache]) mkdirSync(path, { recursive: true, mode: 0o700 });
  const file = join(folder, "codex.jsonl");
  const localMcpCommand = [process.execPath, cli ? resolve(cli) : join(ROOT, "packages/tooldrawer/bin/tooldrawer.mjs"), "mcp"];
  const version = JSON.parse(readFileSync(resolve(localMcpCommand[1], "../../package.json"))).version;
  const hash = createHash("sha256").update(JSON.stringify([tasks, suffix, localMcpCommand, version, codex.version(), codex.defaultModel()])).digest("hex");
  const prior = existsSync(file) ? readFileSync(file,"utf8").split("\n").filter(Boolean).map(row => JSON.parse(row)) : [];
  const queue = remaining(tasks, prior, hash);
  let stopped = false;
  async function trial({ id, tool, prompt, split }) {
    const dir = mkdtempSync(join(tmpdir(), "installed-"));
    const cwd = join(dir, "work"), home = join(dir, "home");
    mkdirSync(cwd);
    try {
      const r = await codex.run({ setup: "local", cwd, home, localMcpCommand, prompt: prompt + suffix,
        env: { TOOLDRAWER_CACHE_DIR: cache, TD_SPEECH_DIR: cwd }, timeoutMs: 120000 });
      const status = r.error || r.exitCode !== 0 || !r.finalText.trim() ? "unavailable" : "answered";
      const row = { id, tool, split, hash, agent: "codex", version: r.version, model: r.model, packageVersion: version,
        at: new Date().toISOString(), ms: r.durationMs, status, ...score(tool, r), ...observations(tool, r), shell: r.shellCommands.length > 0,
        answer: status === "answered" ? r.finalText : null };
      appendFileSync(file, JSON.stringify(row) + "\n", { mode: 0o600 });
      console.log(id, status, row.selected, row.called, row.executed);
      if (status === "unavailable" && !r.timedOut) stopped = true;
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  await Promise.all(Array.from({length: Number(parallel)}, async () => {
    while (!stopped && queue.length) await trial(queue.shift());
  }));
  if (stopped) process.exitCode = 1;
}
if (isMain(import.meta)) {
  guardArgs(null, import.meta);
  await main(process.argv.slice(2));
}
