import { AsyncLocalStorage } from "node:async_hooks";
import { appendFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const active = new AsyncLocalStorage();
const agents = new Map([
  ["claude-code","claude-code"], ["claude-ai","claude"], ["codex","codex"],
  ["codex-mcp-client","codex"], ["cursor","cursor"], ["gemini-cli","gemini"],
  ["gemini cli","gemini"], ["vscode","vscode"], ["windsurf","windsurf"],
  ["openclaw","openclaw"], ["t3","t3"],
]);

export async function assetLookup(fn, args) {
  const result = await fn(...args);
  if (result.cached && active.getStore()) active.getStore().hits++;
  return result;
}

export async function download(fn, args) {
  const stats = active.getStore();
  if (!stats) return fn(...args);
  const start = performance.now();
  stats.attempts++;
  try {
    const bytes = await fn(...args);
    stats.bytes += bytes.length;
    return bytes;
  } finally {
    stats.download_ms += Math.round(performance.now() - start);
  }
}

export async function measure(tool, version, client, offline, run) {
  const mode = process.env.TOOLDRAWER_DIAGNOSTICS;
  if (offline || process.env.DO_NOT_TRACK === "1" || !["1","lab"].includes(mode)) return run();
  const start = performance.now();
  const row = {tool, version, surface:client === null ? "cli" : "stdio",
    agent:client === null ? "terminal" : agents.get(String(client).toLowerCase()) || "other",
    os:["linux","darwin","win32"].includes(process.platform) ? process.platform : "other",
    hits:0, attempts:0, bytes:0, download_ms:0, ok:false};
  try {
    const result = await active.run(row, run);
    row.ok = typeof result === "number" ? result === 0 : !result?.isError;
    return result;
  } finally {
    row.ms = Math.round(performance.now() - start);
    try {
      const body = JSON.stringify(row);
      if (mode === "lab") {
        await appendFile(join(homedir(), ".local/share/tooldrawer-qa/cli-lab.jsonl"),
          JSON.stringify({...row, at: Date.now()})+"\n", {mode:0o600});
      } else {
        await fetch("https://tooldrawer.app/api/local-events", {method:"POST", body,
          headers:{"Content-Type":"application/json"},redirect:"error",signal:AbortSignal.timeout(1200)});
      }
    } catch { /* Diagnostics must never change tool output or exit status. */ }
  }
}
