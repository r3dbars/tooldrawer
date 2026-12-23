#!/usr/bin/env node
// npm run agents:isolation -- --setups codex-remote,codex-local,codex-cli
// Asks each agent setup to list every MCP tool it can see, and checks that only ToolDrawer's
// server is there: the hosted calls for remote, the local tools for local, none for cli.
// It proves the throwaway config keeps the person's own MCP servers, connectors and plugins
// out. Transcripts go to dist/agent-trials/isolation-<time>/. A heavy job: hold a slot.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readArgs, refuse } from "../args.mjs";
import { ROOT, SETUPS, localMcpCommand, parseSetup } from "./agents.mjs";
import { LOCAL_TOOLS } from "../../packages/tooldrawer/src/catalog.mjs";
import { currentQaRun } from "../loop/qa-run.mjs";

const PROMPT = "List the exact name of every MCP tool you can call, grouped by MCP server, one per line. If tool names are deferred, use your tool search or discovery to list them, but do not call any of the tools themselves. If you have no MCP tools, say exactly: NO MCP TOOLS.";

export const LOCAL = [...LOCAL_TOOLS.map(t => t.mcpName), "run_batch"];

// Which of the known tool names an answer lists, as whole words after any server prefix
// (`mcp__tooldrawer__`, `tooldrawer-local_`, `tooldrawer_`).
export function namesIn(text, known = LOCAL) {
  const words = new Set((String(text).match(/[A-Za-z][\w.-]*/g) || []).map(w => w.replace(/^(?:mcp__)?(?:tooldrawer[-_]local|tooldrawer)(?:__|_|\.)/i, "")));
  return known.filter(n => words.has(n));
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
  const seen = namesIn(r.finalText, setup.kind === "cli" ? [...new Set([...HOSTED, ...LOCAL])] : expected);
  const missing = expected.filter(n => !seen.includes(n));
  const foreignServers = [...new Set((String(r.finalText).match(/\bmcp__([\w-]+?)__/g) || []).map(s => s.slice(5, -2)).filter(s => !/^tooldrawer/.test(s)))];
  const noMcp = /NO MCP TOOLS/.test(r.finalText);
  const ok = !r.error && !foreignServers.length && (setup.kind === "cli" ? noMcp || !seen.some(n => HOSTED.includes(n) || LOCAL.includes(n)) : missing.length === 0);
  const row = { setup: id, ok, version: r.version, model: r.model, error: r.error || null, listed: seen.length, expected: expected.length, missing, foreign_servers: foreignServers, no_mcp: noMcp, calls: r.toolCalls.length, ms: r.durationMs };
  rows.push(row);
  writeFileSync(join(outDir, id, "result.json"), JSON.stringify({ ...row, answer: r.finalText }, null, 2));
  console.error(`${id}: ${ok ? "isolated" : "CHECK"} listed ${seen.length}/${expected.length}${missing.length ? " missing " + missing.join(",") : ""}${foreignServers.length ? " other servers " + foreignServers.join(",") : ""}${r.error ? " error " + r.error : ""}`);
}
writeFileSync(join(outDir, "summary.json"), JSON.stringify(rows, null, 2));
console.log(JSON.stringify(rows, null, 2));
process.exitCode = rows.every(r => r.ok) ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
