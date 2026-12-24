#!/usr/bin/env node
// MCP performance harness: server latency/bytes, module init, app boot in a simulated host,
// and (opt-in) Read Aloud / Transcribe timings. Writes JSON and prints a table.
//
//   node scripts/bench/mcp-perf.mjs [--out file.json] [--runs 3] [--iterations 200]
//        [--cold-reps 3] [--rates 1,4] [--only server|app|init] [--voice] [--transcribe]
//   node scripts/bench/mcp-perf.mjs --compare baseline.json candidate.json [--min-pct 5] [--all] [--allow-missing]
//
// --compare exits 1 when a value grew by at least --min-pct beyond the noise floor (every metric
// here is lower-is-better) or a value the baseline had is gone (unless --allow-missing), 2 on bad input.
//
// Run `npm run build:ui` first: the Worker imports src/worker/html.generated.js.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { cpus, platform, release } from "node:os";
import { fileURLToPath } from "node:url";
import { guardArgs } from "../args.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
guardArgs(null, import.meta);
const argv = process.argv.slice(2);
const flag = name => argv.includes("--" + name);
const opt = (name, fallback) => { const i = argv.indexOf("--" + name); return i < 0 ? fallback : argv[i + 1]; };
const f = (n, d = 1) => n == null || !Number.isFinite(n) ? "-" : n.toFixed(d);
const kb = n => n == null ? "-" : (n / 1024).toFixed(1);
const pad = (s, n) => String(s).padEnd(n);
const lpad = (s, n) => String(s).padStart(n);

if (flag("compare")) {
  const [a, b] = argv.slice(argv.indexOf("--compare") + 1).filter(x => !x.startsWith("--"));
  const minPct = Number(opt("min-pct", 5));
  if (!a || !b || !(minPct >= 0)) { console.error("usage: --compare a.json b.json [--min-pct 5] [--all] [--allow-missing]"); process.exit(2); }
  let reports;
  try { reports = [a, b].map(file => JSON.parse(readFileSync(file, "utf8"))); if (!reports.every(r => r?.meta)) throw Error("not an mcp-perf report"); }
  catch (e) { console.error(`Cannot read reports: ${e.message}`); process.exit(2); }
  const { regressed, gone } = compare(reports[0], reports[1], minPct, flag("all"));
  const failGone = gone.length && !flag("allow-missing");
  if (regressed.length || failGone) {
    console.log(`\nFAIL: ${regressed.length} value(s) regressed by ${minPct}% or more` + (failGone ? `, ${gone.length} value(s) missing from the candidate (--allow-missing to ignore)` : ""));
    for (const k of [...regressed, ...(failGone ? gone : [])]) console.log("  " + k);
  }
  process.exit(regressed.length || failGone ? 1 : 0);
}

const git = (...args) => { try { return execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim(); } catch { return ""; } };
const sha = git("rev-parse", "--short=10", "HEAD") || "nogit";
const dirty = git("status", "--porcelain", "--", "src", "scripts", "public").length > 0;
const only = opt("only", "");
const want = part => !only || only.split(",").includes(part);
const runs = Number(opt("runs", 3));
const iterations = Number(opt("iterations", 200));
const coldReps = Number(opt("cold-reps", 3));
const rates = opt("rates", "1,4").split(",").map(Number);
const out = resolve(opt("out", ROOT + `dist/mcp-perf/${sha}${dirty ? "-dirty" : ""}.json`));
const log = (...a) => { if (flag("verbose")) console.error(...a.map(x => typeof x === "string" ? x : JSON.stringify(x))); };

if (!existsSync(ROOT + "src/worker/html.generated.js")) { console.error("Run `npm run build:ui` first."); process.exit(1); }

const report = {
  schema: 1,
  meta: {
    sha, dirty, branch: git("rev-parse", "--abbrev-ref", "HEAD"), date: new Date().toISOString(),
    node: process.version, os: platform() + " " + release(), cpu: cpus()[0]?.model, cores: cpus().length,
    config: { runs, iterations, coldReps, rates, only: only || "all", voice: flag("voice"), transcribe: flag("transcribe") },
  },
};
const started = Date.now();
const phase = async (name, fn) => { const t = Date.now(); process.stderr.write(`[${((Date.now() - started) / 1000).toFixed(0)}s] ${name}... `); const r = await fn(); process.stderr.write(`${((Date.now() - t) / 1000).toFixed(1)}s\n`); return r; };

const server = await import("./mcp-perf-server.mjs");
if (want("init")) report.moduleInit = await phase("module init", () => server.measureModuleInit(7));
let worker;
if (want("server")) {
  worker = await server.loadWorker();
  const cases = await server.buildCases(worker);
  const warm = await phase(`server warm (${cases.length} cases x ${iterations})`, () => server.measureWarm(worker, cases, { iterations, warmup: 20 }));
  const cold = await phase(`server cold (${cases.length} cases x ${coldReps} fresh processes)`, () => server.measureCold(cases, coldReps));
  report.server = {};
  for (const c of cases) {
    const [path, name] = c.key.split("|");
    (report.server[path] ||= {})[name] = { ...warm[c.key], coldMs: cold[c.key] };
  }
}
if (want("app")) {
  const app = await import("./mcp-perf-app.mjs");
  worker ||= await server.loadWorker();
  const cases = await app.buildAppCases(worker);
  report.app = await phase(`app boot (${cases.length} cases x ${runs} runs x rates ${rates.join("/")})`, () => app.measureApps(cases, { runs, rates, log }));
}
if (flag("voice") || flag("transcribe")) {
  const v = await import("./mcp-perf-voice.mjs");
  if (flag("voice")) report.voice = await phase("voice (cold/warm/reload)", () => v.measureVoice({ log }));
  if (flag("transcribe")) report.transcribe = await phase("transcribe (cold/warm)", () => v.measureTranscribe({ log }));
}
report.meta.wallSeconds = Math.round((Date.now() - started) / 1000);

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(report, null, 1) + "\n");
print(report);
console.log(`\nWrote ${out}`);
// Score records (docs/agent-loop.md) at the full commit this measured.
{
  const { fromMcpPerf } = await import("../loop/collect.mjs");
  const { writeGateScores } = await import("../loop/gate-scores.mjs");
  writeGateScores("mcp-perf", fromMcpPerf(report, { commit: git("rev-parse", "HEAD") || undefined }), { log: console.log });
}

function print(r) {
  console.log(`MCP perf  ${r.meta.sha}${r.meta.dirty ? " (dirty)" : ""}  ${r.meta.branch}  ${r.meta.date}  node ${r.meta.node}  ${r.meta.cpu}`);
  if (r.moduleInit) console.log(`\nModule init (fresh process import of worker): median ${f(r.moduleInit.medianMs)} ms, min ${f(r.moduleInit.minMs)} ms`);
  if (r.server) {
    for (const [path, cases] of Object.entries(r.server)) {
      console.log(`\nServer ${path}   (ms: warm median / p95 / cold-first-call; bytes: raw / gzip / brotli)`);
      console.log(pad("method", 44) + lpad("med", 8) + lpad("p95", 8) + lpad("cold", 8) + lpad("raw", 10) + lpad("gzip", 9) + lpad("br", 9));
      const tools = Object.entries(cases).filter(([k]) => k.startsWith("tools/call:") && !k.startsWith("tools/call:find_tool") && !k.startsWith("tools/call:open_tool"));
      for (const [k, v] of Object.entries(cases)) {
        if (tools.some(([t]) => t === k) && !k.endsWith("read_aloud:args") && !k.endsWith("transcribe_audio:noargs")) continue; // summarized below
        console.log(pad(k, 44) + lpad(f(v.medianMs, 3), 8) + lpad(f(v.p95Ms, 3), 8) + lpad(f(v.coldMs, 2), 8) + lpad(v.bytes.raw, 10) + lpad(v.bytes.gzip, 9) + lpad(v.bytes.brotli, 9) + (v.rpcError ? "  (error reply)" : ""));
      }
      const ms = tools.map(([, v]) => v.medianMs), cold = tools.map(([, v]) => v.coldMs).filter(x => x != null), raw = tools.map(([, v]) => v.bytes.raw);
      console.log(pad(`tools/call x${tools.length} (all tools, noargs+args)`, 44) + lpad(`max ${f(Math.max(...ms), 3)}`, 12) + lpad(`cold max ${f(Math.max(...cold), 2)}`, 20) + lpad(`raw max ${Math.max(...raw)}`, 18));
    }
  }
  if (r.app) {
    console.log(`\nApp boot in simulated host iframe (ms unless noted; medians of ${r.meta.config.runs}; host-to-ready = iframe start to tool panel visible)`);
    const rs = r.meta.config.rates;
    let head = pad("case", 34) + lpad("htmlKB", 8);
    for (const rate of rs) head += lpad(`FCP@${rate}x`, 9) + lpad(`ready@${rate}x`, 10) + lpad(`longT@${rate}x`, 10);
    head += lpad("heapMB", 8) + lpad("reqs", 6) + lpad("reqKB", 7);
    console.log(head);
    for (const [key, c] of Object.entries(r.app)) {
      let line = pad(key, 34) + lpad(kb(c.htmlBytes), 8);
      for (const rate of rs) { const s = c[rate + "x"]; line += lpad(f(s?.fcpMs, 0), 9) + lpad(f(s?.readyMs, 0) + (s?.notReady ? "!" : ""), 10) + lpad(f(s?.longTaskMs, 0), 10); }
      const base = c[rs[0] + "x"];
      line += lpad(f(base?.heapMB), 8) + lpad(f(base?.reqs, 0), 6) + lpad(kb(base?.reqBytes), 7);
      console.log(line);
    }
    for (const rate of rs) {
      for (const app of ["app", "directory"]) {
        const rows = Object.entries(r.app).filter(([k]) => k.startsWith(app + "|")).map(([, c]) => c[rate + "x"]).filter(Boolean);
        const med = k => { const s = rows.map(x => x[k]).filter(Number.isFinite).sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
        console.log(`  ${app}@${rate}x median across ${rows.length} cases: FCP ${f(med("fcpMs"), 0)}  ready ${f(med("readyMs"), 0)}  longTask ${f(med("longTaskMs"), 0)}  heap ${f(med("heapMB"))} MB`);
      }
    }
  }
  for (const k of ["voice", "transcribe"]) {
    if (!r[k]) continue;
    console.log(`\n${k} (ms)${r[k].modelsFromLocalCache ? "  weights from dist/qa-models" : "  weights over network"}`);
    for (const run of ["cold", "reload", "warm"]) {
      const v = r[k][run];
      if (!v) continue;
      console.log("  " + pad(run, 8) + Object.entries(v).map(([n, x]) => `${n}=${typeof x === "number" ? f(x, 0) : x}`).join("  "));
    }
  }
}

// Flatten to dotted numeric leaves for comparison.
function leaves(value, path = [], acc = {}) {
  const skip = new Set(["samples", "origins", "runs", "scriptChars", "meta", "schema", "wallSeconds", "pageErrors", "p95Ms", "longTasks", "nodes", "blocked", "minMs"]);
  if (typeof value === "number") acc[path.join(" > ")] = value;
  else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) if (!skip.has(k)) leaves(v, [...path, k], acc);
  return acc;
}

function compare(a, b, minPct, all) {
  const A = leaves(a), B = leaves(b);
  console.log(`A ${a.meta.sha}${a.meta.dirty ? "+dirty" : ""} (${a.meta.branch})   B ${b.meta.sha}${b.meta.dirty ? "+dirty" : ""} (${b.meta.branch})`);
  console.log(`Showing metrics that moved at least ${minPct}% (use --all for everything). Negative is smaller/faster.`);
  const rows = [], regressed = [], gone = [];
  for (const k of new Set([...Object.keys(A), ...Object.keys(B)])) {
    // A count of cases that never became ready is absent when zero.
    const x = A[k] ?? (k.endsWith("notReady") ? 0 : undefined), y = B[k] ?? (k.endsWith("notReady") ? 0 : undefined);
    if (x == null || y == null) { rows.push({ k, x, y, pct: null }); if (y == null) gone.push(k); continue; }
    const pct = x === 0 ? (y === 0 ? 0 : Infinity) : (y - x) / Math.abs(x) * 100;
    // Differences below the measurement noise floor are hidden unless --all.
    const floor = / > (?:app|directory)\|/.test(k) ? 8 : /coldMs$/.test(k) ? 1.5 : 0.02;
    const tiny = /Ms$/.test(k) && Math.abs(y - x) < floor;
    if (all || (Math.abs(pct) >= minPct && !tiny)) rows.push({ k, x, y, pct });
    // Every metric here is lower-is-better: growth past the threshold and noise floor is a regression.
    if (pct >= minPct && pct > 0 && !tiny) regressed.push(k);
  }
  let last = "";
  for (const { k, x, y, pct } of rows) {
    const top = k.split(" > ").slice(0, 2).join(" > ");
    if (top !== last) { console.log("\n" + top); last = top; }
    const name = k.split(" > ").slice(2).join(" > ") || k;
    const d = x == null || y == null ? "n/a" : (y - x >= 0 ? "+" : "") + (Math.abs(y - x) >= 100 ? (y - x).toFixed(0) : (y - x).toFixed(3).replace(/\.?0+$/, ""));
    console.log("  " + pad(name, 62) + lpad(x == null ? "-" : +x.toFixed(3), 12) + lpad(y == null ? "-" : +y.toFixed(3), 12) + lpad(d, 11) + lpad(pct == null ? "new/gone" : (Number.isFinite(pct) ? (pct >= 0 ? "+" : "") + pct.toFixed(1) + "%" : "+inf"), 10));
  }
  if (!rows.length) console.log("\nNo differences beyond the threshold.");
  // Headline numbers.
  const head = [["moduleInit > medianMs"], ["server > /mcp > resources/read > bytes > gzip"], ["server > /mcp/claude > resources/read > bytes > gzip"],
    ["server > /mcp > tools/list > bytes > gzip"], ["server > /mcp > resources/read > coldMs"], ["server > /mcp > resources/read > medianMs"]];
  console.log("\nHeadlines");
  for (const [k] of head) if (A[k] != null && B[k] != null) console.log("  " + pad(k, 62) + lpad(+A[k].toFixed(3), 12) + lpad(+B[k].toFixed(3), 12) + lpad(((B[k] - A[k]) / A[k] * 100).toFixed(1) + "%", 10));
  for (const rate of ["1x", "4x"]) for (const m of ["fcpMs", "readyMs"]) {
    const ks = Object.keys(A).filter(k => k.startsWith("app > ") && k.endsWith(` > ${rate} > ${m}`) && B[k] != null);
    if (!ks.length) continue;
    const med = xs => [...xs].sort((p, q) => p - q)[Math.floor(xs.length / 2)];
    const ma = med(ks.map(k => A[k])), mb = med(ks.map(k => B[k]));
    console.log("  " + pad(`app boot median across ${ks.length} cases ${m}@${rate}`, 62) + lpad(+ma.toFixed(1), 12) + lpad(+mb.toFixed(1), 12) + lpad(((mb - ma) / ma * 100).toFixed(1) + "%", 10));
  }
  return { regressed, gone };
}
