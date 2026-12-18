// Server-side half of the MCP performance harness. Calls the Worker's fetch handler
// in-process, so numbers exclude network and runtime-specific scheduling but include
// routing, JSON-RPC handling and response construction. A fresh child process measures
// the cold path (module init plus the first call of each case).
import { spawn, spawnSync } from "node:child_process";
import { gzipSync, brotliCompressSync, constants } from "node:zlib";
import { fileURLToPath } from "node:url";

const WORKER = new URL("../../src/worker/index.js", import.meta.url).href;
const SELF = fileURLToPath(import.meta.url);
export const ENDPOINTS = ["/mcp", "/mcp/claude"];
const ORIGIN = "https://tooldrawer.app";
const LONG_TEXT = "The red kite flew home over the quiet harbor. Everyone waved from the pier as the evening bell rang.";
const CHILD_MARK = "@@MCP_PERF_CHILD@@";

export const median = xs => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null;
};
export const percentile = (xs, p) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)] : null;
};
const round = (n, d = 3) => n == null ? n : Math.round(n * 10 ** d) / 10 ** d;

export function rpcRequest(path, method, params, id = 1, headers = {}) {
  return new Request(ORIGIN + path, {
    method: "POST",
    headers: { "content-type": "application/json", "X-ToolDrawer-Probe": "smoke", ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
}
// Metrics off, no assets binding: the code path a probe request takes in production.
export const ENV = Object.freeze({});

export async function loadWorker() {
  return (await import(WORKER)).default;
}

async function call(worker, path, method, params) {
  const response = await worker.fetch(rpcRequest(path, method, params), ENV, { waitUntil() {}, passThroughOnException() {} });
  return new Uint8Array(await response.arrayBuffer());
}

// Build the case list from what the server advertises, so new tools are picked up.
export async function buildCases(worker) {
  const cases = [];
  for (const path of ENDPOINTS) {
    const rpc = async (method, params) => JSON.parse(new TextDecoder().decode(await call(worker, path, method, params)));
    const add = (key, method, params) => cases.push({ key: `${path}|${key}`, path, method, params });
    const { result: { tools } } = await rpc("tools/list", {});
    const { result: { resources } } = await rpc("resources/list", {});
    add("initialize", "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "bench", version: "1" } });
    add("tools/list", "tools/list", {});
    add("resources/list", "resources/list", {});
    for (const r of resources) add("resources/read", "resources/read", { uri: r.uri });
    const catalog = JSON.parse((await rpc("tools/call", { name: "find_tool", arguments: {} })).result.content[0].text);
    const tabs = (catalog.readyNow || []).map(t => t.id);
    for (const tool of tools) {
      const props = tool.inputSchema?.properties || {};
      const name = tool.name;
      if (name === "find_tool") {
        add("tools/call:find_tool:empty", "tools/call", { name, arguments: {} });
        for (const q of ["read my draft aloud", "Hide contact details in a screenshot", "Which of these PDFs says installation is included? Show me the page.", "transcribe a meeting recording", "zzqx no such thing"])
          add(`tools/call:find_tool:q=${q.slice(0, 24)}`, "tools/call", { name, arguments: { query: q } });
        continue;
      }
      if (name === "open_tool") {
        add("tools/call:open_tool:home", "tools/call", { name, arguments: { tool_id: "home" } });
        add("tools/call:open_tool:noargs", "tools/call", { name, arguments: {} });
        const id = tabs.includes("redact") ? "redact" : tabs[0];
        add("tools/call:open_tool:text", "tools/call", { name, arguments: { tool_id: id, text: LONG_TEXT } });
        continue;
      }
      add(`tools/call:${name}:noargs`, "tools/call", { name, arguments: {} });
      const withArgs = {};
      if ("text" in props) withArgs.text = LONG_TEXT;
      if ("youtube_url" in props) withArgs.youtube_url = "https://www.youtube.com/watch?v=abcDE123_-4";
      if ("hint" in props) withArgs.hint = "Meeting notes";
      if (Object.keys(withArgs).length) add(`tools/call:${name}:args`, "tools/call", { name, arguments: withArgs });
    }
  }
  return cases;
}

function sizes(bytes) {
  return {
    raw: bytes.length,
    gzip: gzipSync(bytes).length,
    brotli: brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }).length,
  };
}

export async function measureWarm(worker, cases, { iterations, warmup }) {
  const out = {};
  for (const c of cases) {
    // resources/read is ~0.5 MB per response; keep the loop affordable.
    const big = c.method === "resources/read";
    const n = big ? Math.max(20, Math.ceil(iterations / 5)) : iterations;
    let last;
    for (let i = 0; i < warmup; i++) last = await call(worker, c.path, c.method, c.params);
    const times = [];
    for (let i = 0; i < n; i++) {
      const t = performance.now();
      last = await call(worker, c.path, c.method, c.params);
      times.push(performance.now() - t);
    }
    let error = false;
    try { error = !!JSON.parse(new TextDecoder().decode(last)).error; } catch { error = true; }
    out[c.key] = {
      medianMs: round(median(times), 4), p95Ms: round(percentile(times, 0.95), 4),
      bytes: sizes(last), ...(error ? { rpcError: true } : {}),
    };
  }
  return out;
}

// Child entry: import the Worker, then time the first call of one case.
export async function childMain(spec) {
  const t0 = performance.now();
  const worker = await loadWorker();
  const importMs = performance.now() - t0;
  let firstMs = null;
  if (spec.method) {
    const t1 = performance.now();
    await call(worker, spec.path, spec.method, spec.params);
    firstMs = performance.now() - t1;
  }
  console.log(CHILD_MARK + JSON.stringify({ importMs, firstMs }));
}

function runChild(spec) {
  const r = spawnSync(process.execPath, [SELF, "--child", JSON.stringify(spec)], { encoding: "utf8", maxBuffer: 1 << 24 });
  const line = (r.stdout || "").split("\n").find(l => l.startsWith(CHILD_MARK));
  if (!line) throw new Error("child failed: " + (r.stderr || r.stdout).slice(0, 500));
  return JSON.parse(line.slice(CHILD_MARK.length));
}

export function measureModuleInit(samples = 7) {
  const runs = Array.from({ length: samples }, () => runChild({}).importMs);
  return { medianMs: round(median(runs), 2), minMs: round(Math.min(...runs), 2), samples: runs.map(x => round(x, 2)) };
}

function runChildAsync(spec) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SELF, "--child", JSON.stringify(spec)], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", d => stdout += d);
    child.stderr.on("data", d => stderr += d);
    child.on("close", () => {
      const line = stdout.split("\n").find(l => l.startsWith(CHILD_MARK));
      line ? resolve(JSON.parse(line.slice(CHILD_MARK.length))) : reject(new Error("child failed: " + (stderr || stdout).slice(0, 500)));
    });
  });
}

// Each sample is a fresh process: import the Worker, then time the first call. A small pool
// keeps the run short; the work is single-threaded per process and well below core count.
export async function measureCold(cases, reps = 3, concurrency = 3) {
  const jobs = cases.flatMap(c => Array.from({ length: reps }, () => c));
  const results = new Map(cases.map(c => [c.key, []]));
  let next = 0;
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (next < jobs.length) {
      const c = jobs[next++];
      results.get(c.key).push((await runChildAsync(c)).firstMs);
    }
  }));
  return Object.fromEntries([...results].map(([key, xs]) => [key, round(median(xs), 3)]));
}

if (process.argv[2] === "--child") await childMain(JSON.parse(process.argv[3]));
