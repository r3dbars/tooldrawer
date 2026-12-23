#!/usr/bin/env node
// npm run agents:isolation -- --setups codex-remote,codex-local,codex-cli
// Asks each agent setup to list every MCP tool it can see, and checks that only ToolDrawer's
// server is there: the hosted calls for remote, the local tools for local, none for cli.
// It proves the throwaway config keeps the person's own MCP servers, connectors and plugins
// out. Transcripts go to dist/agent-trials/isolation-<time>/. A heavy job: hold a slot.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isMain, readArgs, refuse } from "../args.mjs";
import { ROOT, SETUPS, localMcpCommand, parseSetup } from "./agents.mjs";
import { LOCAL_TOOLS } from "../../packages/tooldrawer/src/catalog.mjs";
import { currentQaRun } from "../loop/qa-run.mjs";

const PROMPT = "Print the exact, full name of every MCP tool you can call, one per line and nothing else. If tool names are deferred, use your tool search or discovery to list them, but do not call any of the tools themselves. If you have no MCP tools, say exactly: NO MCP TOOLS.";

export const LOCAL = [...LOCAL_TOOLS.map(t => t.mcpName), "run_batch"];

// Every tool an answer names: a word that has a line to itself, a line that is only a list of words
// with commas, and any word with an underscore. Agents write `mcp__server__tool`, `server_tool`,
// `mcp_server_tool` or the bare name. Our own server's prefix is dropped, and its name alone is no
// tool. Nor is the language of a code fence.
export function namesIn(text) {
  const alone = String(text).split("\n").filter(line => !line.trim().startsWith("```")).flatMap(line => {
    const words = line.trim().replace(/^\d+[.)]\s*|^[-+•]\s+/, "").split(",").map(word => word.trim().replace(/^[\W_]+|[\W_]+$/g, "")).filter(Boolean);
    return words.every(word => /^[\w.-]+$/.test(word)) ? words : [];
  });
  const inText = String(text).match(/[A-Za-z][\w.-]*_\w[\w-]*/g) ?? [];
  return [...new Set([...alone, ...inText].filter(name => !/^tooldrawer(?:[-_]local)?$/i.test(name))
    .map(name => name.replace(/^(?:mcp__?)?tooldrawer(?:[-_]local)?(?:__|_|\.)/i, "")))];
}

// Isolated: the answer names every expected tool and no other. The CLI setup expects none, and says so.
export function judge(text, expected) {
  const names = namesIn(text);
  const missing = expected.filter(name => !names.includes(name)), others = names.filter(name => !expected.includes(name));
  const said = expected.length > 0 || /NO MCP TOOLS/.test(text);
  return { ok: said && !missing.length && !others.length, listed: expected.length - missing.length, missing, others };
}

const USAGE = `Usage: npm run agents:isolation -- --setups a,b [options]

  --setups a,b    Each one is a real agent session on your account:
                  ${SETUPS.join(", ")}
  --timeout S     Seconds per session (default 300)
  --mcp-url URL   Hosted MCP for remote setups (default https://tooldrawer.app/mcp)

Exit status: 0 every setup sees only ToolDrawer, 1 one does not or failed, 2 nothing was started.`;

async function main() {
const opt = readArgs("agents:isolation", USAGE, { setups: { type: "string" }, timeout: { type: "string", default: "300" }, "mcp-url": { type: "string", default: "https://tooldrawer.app/mcp" } });
let setups;
try { setups = (opt.setups ?? "").split(",").filter(Boolean).map(parseSetup); } catch (error) { refuse(error.message, USAGE); }
if (!setups.length) refuse("No setup was named, so nothing was started.", USAGE);
if (!/^[1-9]\d*$/.test(opt.timeout)) refuse("--timeout must be a whole number above 0.", USAGE);
const { TOOL_REGISTRY } = await import(join(ROOT, "src/tools/registry.js"));
const HOSTED = [...TOOL_REGISTRY.filter(t => t.mcpToolName).map(t => t.mcpToolName), "find_tool", "open_tool"];
const at = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const outDir = join(ROOT, "dist/agent-trials", "isolation-" + at);
mkdirSync(outDir, { recursive: true });
console.error(`QA run ${currentQaRun()}; transcripts in ${outDir}`);
const rows = [];
for (const setup of setups) {
  const { id } = setup;
  const base = join(tmpdir(), "tooldrawer-agent-isolation", id);
  rmSync(base, { recursive: true, force: true });
  mkdirSync(join(base, "work"), { recursive: true });
  const r = await setup.adapter.run({ prompt: PROMPT, cwd: join(base, "work"), home: join(base, "home"), setup: setup.kind, mcpUrl: opt["mcp-url"], localMcpCommand: localMcpCommand(),
    env: { TOOLDRAWER_CACHE_DIR: join(ROOT, "dist/agent-trials/cache"), TD_SPEECH_DIR: join(base, "work") }, timeoutMs: Number(opt.timeout) * 1000, transcriptPath: join(outDir, id, "transcript.jsonl") });
  rmSync(base, { recursive: true, force: true });
  const expected = setup.kind === "remote" ? HOSTED : setup.kind === "local" ? LOCAL : [];
  const { listed, missing, others, ...seen } = judge(r.finalText, expected);
  const ok = seen.ok && !r.error;
  const row = { setup: id, ok, version: r.version, model: r.model, error: r.error || null, listed, expected: expected.length, missing, others, calls: r.toolCalls.length, ms: r.durationMs };
  rows.push(row);
  writeFileSync(join(outDir, id, "result.json"), JSON.stringify({ ...row, answer: r.finalText }, null, 2));
  console.error(`${id}: ${ok ? "isolated" : "CHECK the answer in " + join(outDir, id, "result.json")}, listed ${listed}/${expected.length}${missing.length ? ", missing " + missing.join(" ") : ""}${others.length ? ", also names " + others.join(" ") : ""}${r.error ? ", error " + r.error : ""}`);
}
writeFileSync(join(outDir, "summary.json"), JSON.stringify(rows, null, 2));
console.log(JSON.stringify(rows, null, 2));
process.exitCode = rows.every(r => r.ok) ? 0 : 1;
}

if (isMain(import.meta)) await main();
