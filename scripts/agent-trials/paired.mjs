// node scripts/agent-trials/paired.mjs --agent claude --dir /private/results
// Run fresh, counterbalanced file tasks against the shell alone and with local MCP.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, resolve } from "node:path";
import { isMain, readArgs } from "../args.mjs";
import { buildVideoFixture, VIDEO } from "./fixtures.mjs";
import { currentQaRun } from "../loop/qa-run.mjs";
import { ADAPTERS, ROOT, localMcpCommand } from "./agents.mjs";

const controls = [
  ["revenue", "Save total sales revenue from orders.csv as just a number in revenue.txt.", "69"],
  ["units", "Save total units sold from orders.csv as just a number in units.txt.", "6"],
  ["catalog", "Save the unique SKUs from orders.csv in alphabetical order, one per line, in catalog.txt.", "A\nB"],
  ["stock", "How many units of SKU B sold in orders.csv? Save just the number in stock.txt.", "3"],
].map(([id, prompt, expected]) => ({ id, prompt, expected, fixtures: ["orders.csv"], tool: [], check: { file: id + ".txt" } }));

export function suite() {
  const local = JSON.parse(readFileSync(join(ROOT, "tests/agent-trials/tasks-local.json"))).tasks;
  const ids = [
    "transcribe-interview-txt", "upscale-logo-3x", "revenue", "cutout-mug-transparent",
    "clean-call-hiss", "transcribe-lecture-srt", "video-vertical-whole", "units",
    "upscale-icon-alpha", "cutout-sneaker-nobg", "transcribe-memo-vtt", "clean-kitchen-podcast",
    "catalog", "video-ums-and-pauses", "upscale-thumbnail-slide", "cutout-mug-white",
    "transcribe-noisy-call-txt", "stock", "clean-podcast-pauses", "video-captions-classic",
  ];
  return ids.map(id => {
    const task = [...local, ...controls].find(t => t.id === id);
    const file = task.check.file || "voice-memo.vtt";
    const prompt = task.prompt + (task.check.file ? "" : " Name it " + file + ".") +
      " Keep the original unchanged. Work locally in this folder with available tools. No installs, uploads, web access or paid services. End with SAVED if complete or BLOCKED otherwise.";
    return { ...task, prompt, check: { ...task.check, file } };
  });
}

async function run(agent, dir, limit) {
  const adapter = ADAPTERS[agent];
  const base = join(dir, agent);

  const inputs = join(dir, "inputs");
  const tasks = suite().slice(0, limit);
  const save = (p, data) => writeFileSync(p, JSON.stringify(data, null, 2));
  const hashes = {};
  for (const file of new Set(tasks.flatMap(task => task.fixtures))) {
    hashes[file] = createHash("sha256").update(readFileSync(join(inputs, file))).digest("hex");
  }
  mkdirSync(base, { mode: 0o700 });
  save(join(base, "run.json"), { hashes, agent, version: adapter.version(), qa: currentQaRun(), tasks,
    commit: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim() });
  const bin = mkdtempSync(join(tmpdir(), "bin-"));
  try {
    // The user's Node bin directory may also contain a global installation.
    symlinkSync(process.execPath, join(bin, "node"));
    const command = agent === "cursor" ? "cursor-agent" : adapter.cli;
    const exe = execFileSync("/usr/bin/which", [command], { encoding: "utf8" }).trim();
    symlinkSync(exe, join(bin, command));
    process.env.PATH = [bin, "/opt/homebrew/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":");
    if (process.env.PATH.split(":").some(p => existsSync(join(p, "tooldrawer")))) throw Error("Global CLI visible");
    for (const [index, task] of tasks.entries()) {
      for (const setup of index % 2 ? ["local", "baseline"] : ["baseline", "local"]) {
        const dest = join(base, task.id, setup);
        mkdirSync(dest, { recursive: true });
        const scratch = mkdtempSync(join(tmpdir(), "job-"));
        try {
          const cwd = join(scratch, "work");
          mkdirSync(cwd);
          for (const file of task.fixtures) copyFileSync(join(inputs, file), join(cwd, file));
          const result = await adapter.run({ setup, cwd, home: join(scratch, "home"), prompt: task.prompt,
            localMcpCommand: localMcpCommand(), timeoutMs: 90000, transcriptPath: join(dest, "events.jsonl"),
            env: setup === "baseline" ? {} : { TOOLDRAWER_CACHE_DIR: join(homedir(), ".cache/tooldrawer"), TD_SPEECH_DIR: cwd } });
          save(join(dest, "result.json"), result);
          cpSync(cwd, join(dest, "work"), { recursive: true, filter: p => !p.endsWith("/.git") });
          console.log(task.id, setup, result.model, result.durationMs, result.error, result.toolCalls.map(c => c.name));
          if ((result.error && !result.timedOut) || (result.exitCode !== 0 && !result.timedOut)) return;
        } finally { rmSync(scratch, { recursive: true, force: true }); }
      }
    }
  } finally { rmSync(bin, { recursive: true, force: true }); }
}

function prepare(dir, source) {
  const inputs = join(dir, "inputs");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  mkdirSync(inputs);
  for (const file of new Set(suite().flatMap(task => task.fixtures))) {
    if (file === "orders.csv") writeFileSync(join(inputs, file), "sku,qty,price\nB,2,15\nA,3,8\nB,1,15\n");
    else if (file === VIDEO) buildVideoFixture(inputs);
    else copyFileSync(join(source, file), join(inputs, file));
  }
}

if (isMain(import.meta)) {
  const help = "node scripts/agent-trials/paired.mjs (--prepare FIXTURES | --agent claude|codex|opencode|cursor) --dir DIR [--limit N]  Run up to 20 pairs using DIR/inputs.";
  const args = readArgs("agents:paired", help, { prepare: { type: "string" }, agent: { type: "string" }, dir: { type: "string" }, limit: { type: "string", default: "20" } });
  if (args.prepare && args.dir && !args.agent) prepare(resolve(args.dir), resolve(args.prepare));
  else if (!Object.hasOwn(ADAPTERS, args.agent) || !args.dir || !/^([1-9]|1[0-9]|20)$/.test(args.limit)) throw Error(help);
  else await run(args.agent, resolve(args.dir), Number(args.limit));
}
