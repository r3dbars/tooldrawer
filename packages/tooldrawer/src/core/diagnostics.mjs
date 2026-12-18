import { AsyncLocalStorage } from "node:async_hooks";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { getCacheDir } from "./assets.mjs";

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

// Coarse return band, as on the website's opted-in reports. Only the UTC day
// number of the last reported run is kept, in the cache directory. No ID.
const DAY_MS = 86400000;
export const REPORT_DAY_FILE = "report-day";
export async function returnBand(dir = getCacheDir(), now = Date.now()) {
  const today = Math.floor(now / DAY_MS);
  const file = join(dir, REPORT_DAY_FILE);
  let band;
  try {
    const raw = (await readFile(file, "utf8")).trim();
    const gap = /^\d{1,9}$/.test(raw) ? today - Number(raw) : NaN;
    band = !(gap >= 0) ? "unknown" : gap === 0 ? "same_day" : gap <= 7 ? "week" : gap <= 30 ? "month" : "later";
  } catch (err) {
    band = err?.code === "ENOENT" ? "first" : "unknown";
  }
  try {
    await mkdir(dir, {recursive:true});
    await writeFile(file, String(today), {mode:0o600});
  } catch { /* A read-only cache only loses the band. */ }
  return band;
}

// QA audit mode: a test runner that turns diagnostics on and sets QA_RUN to a
// run id in this exact format (src/telemetry/qa-run.js in the ToolDrawer repo)
// sends its reports as audit rows for that run, kept out of usage counts.
const QA_RUN_RE = /^[a-z0-9]{10}(?:-[a-z0-9]{2,16})?$/;
export const qaRun = () => QA_RUN_RE.test(process.env.QA_RUN || "") ? process.env.QA_RUN : undefined;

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
      row.return_band = await returnBand().catch(() => "unknown");
      const body = JSON.stringify(row);
      const audit = qaRun();
      if (mode === "lab") {
        await appendFile(join(homedir(), ".local/share/tooldrawer-qa/cli-lab.jsonl"),
          JSON.stringify({...row, at: Date.now(), ...(audit ? {qa_run: audit} : {})})+"\n", {mode:0o600});
      } else {
        await fetch("https://tooldrawer.app/api/local-events", {method:"POST", body,
          headers:{"Content-Type":"application/json",
            ...(audit ? {"X-ToolDrawer-Probe":"audit", "X-ToolDrawer-QA-Run":audit} : {})},
          redirect:"error",signal:AbortSignal.timeout(1200)});
      }
    } catch { /* Diagnostics must never change tool output or exit status. */ }
  }
}
