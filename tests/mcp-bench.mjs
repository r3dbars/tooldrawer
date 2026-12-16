#!/usr/bin/env node
// Local MCP server-path benchmark. Run `npm run build:ui` first.
//   node tests/mcp-bench.mjs                 warm per-method timings, metrics off
//   node tests/mcp-bench.mjs --analytics     warm timings with metrics and analytics on (stubbed sinks)
//   node tests/mcp-bench.mjs --cold          fresh-process import and first-request timings
//   node tests/mcp-bench.mjs --cold --bundle dist/bench/index.js
//       compile and evaluate a Wrangler bundle, as an isolate does at startup. Make one with
//       `wrangler deploy --dry-run --outdir dist/bench`.
//   node tests/mcp-bench.mjs --json          machine-readable output
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: opts } = parseArgs({
  options: {
    analytics: { type: "boolean", default: false },
    cold: { type: "boolean", default: false },
    child: { type: "boolean", default: false },
    json: { type: "boolean", default: false },
    runs: { type: "string", default: "" },
    bundle: { type: "string", default: "" },
    iterations: { type: "string", default: "" },
  },
});

const ORIGIN = "https://tooldrawer.app";
const workerUrl = new URL("../src/worker/index.js", import.meta.url).href;

export const CASES = [
  ["initialize", { method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-ai", version: "0.1.0" } } }],
  ["tools/list", { method: "tools/list", params: {} }],
  ["resources/list", { method: "resources/list", params: {} }],
  ["resources/read", { method: "resources/read", params: { uri: "@canonical" } }],
  ["call read_aloud", { method: "tools/call", params: { name: "read_aloud", arguments: { text: "Hello from a synthetic script.", voice: "af_bella" } } }],
  ["call transcribe_audio", { method: "tools/call", params: { name: "transcribe_audio", arguments: {} } }],
  ["call open_tool home", { method: "tools/call", params: { name: "open_tool", arguments: { tool_id: "home" } } }],
  ["call find_tool query", { method: "tools/call", params: { name: "find_tool", arguments: { query: "remove background" } } }],
  ["ping", { method: "ping" }],
  ["notification", { method: "notifications/initialized", noId: true }],
  ["batch(3)", { batch: true }],
];

function message(spec, id, canonicalUri) {
  const msg = { jsonrpc: "2.0", id, method: spec.method };
  if (spec.noId) delete msg.id;
  if (spec.params) {
    msg.params = spec.params.uri === "@canonical" ? { uri: canonicalUri } : spec.params;
  }
  return msg;
}

function bodyFor(spec, id, canonicalUri) {
  if (spec.batch) {
    return JSON.stringify([
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: id + "a", method: "tools/list" },
      { jsonrpc: "2.0", id: id + "b", method: "tools/call", params: { name: "open_tool", arguments: { tool_id: "home" } } },
    ]);
  }
  return JSON.stringify(message(spec, id, canonicalUri));
}

function makeRequest(path, body, sessionId) {
  const headers = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "user-agent": "Claude-User",
    "mcp-protocol-version": "2025-06-18",
  };
  if (!opts.analytics) headers["x-tooldrawer-probe"] = "smoke";
  if (sessionId) headers["mcp-session-id"] = sessionId;
  return new Request(ORIGIN + path, { method: "POST", headers, body });
}

function analyticsEnv() {
  const points = [];
  return {
    env: {
      MCP_METRICS: "on",
      MCP_POSTHOG: "on",
      MCP_USAGE: { writeDataPoint: (p) => points.push(p) },
      MCP_SESSION_KEY: "k".repeat(48),
      POSTHOG_REGION: "us",
      POSTHOG_PROJECT_TOKEN: "phc_synthetic",
      RELEASE_SHA: "bench",
    },
    points,
  };
}

function stubFetch() {
  globalThis.fetch = async () => new Response("{}", { status: 200 });
}

function quantile(sorted, q) {
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}

async function warm() {
  const iterations = Number(opts.iterations) || 3000;
  stubFetch();
  const { default: worker } = await import(workerUrl);
  const { env } = opts.analytics ? analyticsEnv() : { env: {} };
  const pending = [];
  const ctx = { waitUntil: (p) => pending.push(p), passThroughOnException() {} };
  const results = [];
  for (const path of ["/mcp", "/mcp/claude"]) {
    // Discover the canonical resource URI and a session id once.
    const list = await (await worker.fetch(makeRequest(path, bodyFor(CASES[2][1], 1)), env, ctx)).json();
    const canonicalUri = list.result.resources[0].uri;
    const initRes = await worker.fetch(makeRequest(path, bodyFor(CASES[0][1], 1)), env, ctx);
    const sessionId = initRes.headers.get("mcp-session-id");
    await initRes.arrayBuffer();
    for (const [label, spec] of CASES) {
      if (path === "/mcp/claude" && label === "call read_aloud") continue;
      const n = label === "resources/read" ? Math.max(200, iterations / 10) : iterations;
      const samples = new Float64Array(n);
      let bytes = 0;
      for (let i = -Math.min(200, n); i < n; i++) {
        const req = makeRequest(path, bodyFor(spec, i + 10, canonicalUri), sessionId);
        const t0 = performance.now();
        const res = await worker.fetch(req, env, ctx);
        const buf = await res.arrayBuffer();
        const t1 = performance.now();
        if (i >= 0) samples[i] = (t1 - t0) * 1000;
        bytes = buf.byteLength;
        if (pending.length > 64) await Promise.all(pending.splice(0));
      }
      await Promise.all(pending.splice(0));
      const sorted = Array.from(samples).sort((a, b) => a - b);
      results.push({ path, label, median: quantile(sorted, 0.5), p95: quantile(sorted, 0.95), bytes });
    }
  }
  return results;
}

async function coldChild() {
  stubFetch();
  // Load Node's lazily initialized web platform classes first. Workers have them built in.
  new TextDecoder();
  new Headers({ a: "b" });
  await new Request("https://warm.example/", { method: "POST", body: "{}" }).json();
  await new Response(new Uint8Array(1)).arrayBuffer();
  await crypto.subtle.digest("SHA-256", new Uint8Array(1));
  crypto.randomUUID();
  const out = { first: {} };
  let worker;
  if (opts.bundle) {
    const vm = await import("node:vm");
    const source = readFileSync(opts.bundle, "utf8");
    const t0 = performance.now();
    const mod = new vm.SourceTextModule(source, { identifier: "worker.js" });
    const t1 = performance.now();
    await mod.link(() => {
      throw new Error("Bundle has unresolved imports");
    });
    await mod.evaluate();
    out.compileMs = t1 - t0;
    out.evaluateMs = performance.now() - t1;
    worker = mod.namespace.default;
  } else {
    const t0 = performance.now();
    worker = (await import(workerUrl)).default;
    out.importMs = performance.now() - t0;
  }
  const { env } = opts.analytics ? analyticsEnv() : { env: {} };
  const ctx = { waitUntil() {}, passThroughOnException() {} };
  const path = process.env.BENCH_PATH || "/mcp";
  // Production order: initialize, tools/list, resources/list, resources/read.
  let canonicalUri;
  for (const [label, spec] of CASES.slice(0, 4)) {
    const req = makeRequest(path, bodyFor(spec, 1, canonicalUri));
    const s = performance.now();
    const res = await worker.fetch(req, env, ctx);
    const buf = await res.arrayBuffer();
    out.first[label] = performance.now() - s;
    if (label === "resources/list") canonicalUri = JSON.parse(new TextDecoder().decode(buf)).result.resources[0].uri;
  }
  process.stdout.write(JSON.stringify(out));
}

function cold() {
  const runs = Number(opts.runs) || 21;
  const self = fileURLToPath(import.meta.url);
  const rows = [];
  for (const path of ["/mcp", "/mcp/claude"]) {
    const samples = [];
    for (let i = 0; i < runs; i++) {
      const args = [self, "--child"];
      if (opts.analytics) args.push("--analytics");
      if (opts.bundle) args.unshift("--experimental-vm-modules", "--no-warnings");
      if (opts.bundle) args.push("--bundle", opts.bundle);
      const r = spawnSync(process.execPath, args, { encoding: "utf8", env: { ...process.env, BENCH_PATH: path } });
      if (r.status !== 0) throw new Error(r.stderr);
      samples.push(JSON.parse(r.stdout));
    }
    const med = (xs) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];
    for (const key of ["importMs", "compileMs", "evaluateMs"]) {
      if (samples[0][key] !== undefined) rows.push({ path, label: "module " + key.slice(0, -2), ms: med(samples.map((s) => s[key])) });
    }
    for (const label of Object.keys(samples[0].first)) {
      rows.push({ path, label: "first " + label, ms: med(samples.map((s) => s.first[label])) });
    }
  }
  return rows;
}

if (opts.child) {
  await coldChild();
} else if (opts.cold) {
  const rows = cold();
  if (opts.json) console.log(JSON.stringify(rows));
  else for (const r of rows) console.log(`${r.path.padEnd(12)} ${r.label.padEnd(24)} ${r.ms.toFixed(2).padStart(8)} ms`);
} else {
  const rows = await warm();
  if (opts.json) console.log(JSON.stringify(rows));
  else {
    console.log(`${"path".padEnd(12)} ${"case".padEnd(24)} ${"median µs".padStart(10)} ${"p95 µs".padStart(10)} ${"bytes".padStart(9)}`);
    for (const r of rows) {
      console.log(`${r.path.padEnd(12)} ${r.label.padEnd(24)} ${r.median.toFixed(1).padStart(10)} ${r.p95.toFixed(1).padStart(10)} ${String(r.bytes).padStart(9)}`);
    }
  }
}
