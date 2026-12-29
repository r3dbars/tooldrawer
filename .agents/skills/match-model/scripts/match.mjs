#!/usr/bin/env node
// Compare a converted model with the original model's saved answers, on the processor and
// on the graphics card, inside the browser runtime that ToolDrawer ships.
//
//   node match.mjs --model model.onnx --cases cases --out match.json [--host chrome | node]
//        [--backends wasm,webgpu] [--scorer score.mjs] [--changed-weights] [--headed]
//   node match.mjs --model tapped.onnx --cases cases --trace [--out trace.json]
//
// --host chrome (default) opens the installed Chrome and is the proof that counts. --host
// node runs the same runtime without a browser. For WebGPU there, set TD_WEBGPU to the
// folder of an installed "webgpu" npm package. It never counts as a browser pass.
// --scorer is a module whose score({ name, got, want }) returns { pass, ... } for the job
// the tool does. A model whose weights changed needs one.
// --trace takes a file from convert-model's graph.py tap and names the first wrong layer.
// Exit 0: pass or review. Exit 1: the processor path does not match. Read "next".
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isMain, readArgs, refuse } from "../../../../scripts/args.mjs";
import { softwareGpu } from "../../../../src/tools/reframe-video/accelerate.js";
import { advise } from "../../convert-model/scripts/failures.mjs";
import { runBackend } from "./runner.js";
import { firstWrong, judge, verdict } from "./score.mjs";

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const exactBuffer = b => b.buffer.slice(b.byteOffset, b.byteOffset + b.length);
const RUNTIMES = { jspi: "ort-wasm-simd-threaded.jspi", asyncify: "ort-wasm-simd-threaded.asyncify" };

export function readCases(folder) {
  const data = JSON.parse(readFileSync(join(folder, "cases.json"), "utf8"));
  if (data.version !== 1 || !data.cases?.length) throw Error("Unknown or empty case folder " + folder);
  for (const c of data.cases) for (const side of [c.inputs, c.outputs]) for (const t of Object.values(side)) {
    if (!/^[\w-]+\.bin$/.test(t.file)) throw Error("Unexpected case file " + t.file);
    t.buffer = exactBuffer(readFileSync(join(folder, t.file)));
  }
  return data;
}

function runtimeFolder() {
  const dist = resolve(process.env.TD_ORT_WEB ?? join(ROOT, "node_modules/onnxruntime-web"));
  if (!existsSync(join(dist, "package.json"))) throw Error("onnxruntime-web is missing. Run npm ci, or set TD_ORT_WEB to its folder.");
  return { dist: join(dist, "dist"), version: JSON.parse(readFileSync(join(dist, "package.json"), "utf8")).version };
}

const canWait = () => typeof WebAssembly.promising === "function";

async function inNode({ model, cases, backends }, { dist }) {
  let adapter = null;
  if (backends.includes("webgpu")) {
    const folder = process.env.TD_WEBGPU;
    if (!folder) throw Error("no graphics card: set TD_WEBGPU to a webgpu npm package, or use --host chrome");
    const { create, globals } = await import(pathToFileURL(join(resolve(folder), "index.js")).href);
    Object.assign(globalThis, globals);
    const gpu = create([]);
    Object.defineProperty(globalThis, "navigator", { value: { gpu, userAgent: "node", hardwareConcurrency: 4 }, configurable: true });
    adapter = await gpu.requestAdapter();
  }
  const ort = await import(pathToFileURL(join(dist, "ort.webgpu.min.mjs")).href);
  const kind = RUNTIMES[canWait() ? "jspi" : "asyncify"];
  Object.assign(ort.env, { logLevel: "error" });
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = { mjs: pathToFileURL(join(dist, kind + ".mjs")).href, wasm: pathToFileURL(join(dist, kind + ".wasm")).href };
  ort.env.wasm.wasmBinary = readFileSync(join(dist, kind + ".wasm"));
  const reports = [];
  for (const backend of backends) reports.push(await runBackend(ort, { model, cases, backend }));
  return { reports, software: softwareGpu(adapter), runtime: kind };
}

// Same-origin files only: the page, the shared runner, the runtime, the model and the cases.
async function serve(files) {
  const server = createServer((req, res) => {
    const file = files.get(req.url.split("?")[0]);
    res.writeHead(file ? 200 : 404, { "content-type": file?.type ?? "text/plain", "cache-control": "no-store",
      "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" });
    res.end(file ? file.body() : "");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { base: "http://127.0.0.1:" + server.address().port, close: () => server.close() };
}

export function pageFiles({ modelPath, folder, cases }, { dist }) {
  const files = new Map(), add = (url, type, body) => files.set(url, { type, body });
  add("/", "text/html", () => "<!doctype html><title>Match</title>");
  add("/runner.js", "text/javascript", () => readFileSync(new URL("./runner.js", import.meta.url)));
  add("/model.onnx", "application/octet-stream", () => readFileSync(modelPath));
  for (const name of ["ort.webgpu.min.mjs", ...Object.values(RUNTIMES).flatMap(n => [n + ".mjs", n + ".wasm"])])
    add("/ort/" + name, name.endsWith(".wasm") ? "application/wasm" : "text/javascript", () => readFileSync(join(dist, name)));
  for (const c of cases) for (const t of Object.values(c.inputs)) add("/cases/" + t.file, "application/octet-stream", () => readFileSync(join(folder, t.file)));
  return files;
}

/* node:coverage disable */
async function inPage({ cases, backends, runtimes }) {
  const { runBackend } = await import("/runner.js");
  const ort = await import("/ort/ort.webgpu.min.mjs");
  const kind = runtimes[typeof WebAssembly.promising === "function" ? "jspi" : "asyncify"];
  ort.env.logLevel = "error";
  ort.env.wasm.wasmPaths = { mjs: location.origin + "/ort/" + kind + ".mjs", wasm: location.origin + "/ort/" + kind + ".wasm" };
  ort.env.wasm.numThreads = Math.min(4, navigator.hardwareConcurrency || 1);
  const get = async url => { const r = await fetch(url); if (!r.ok) throw Error("fetch failed " + url); return r.arrayBuffer(); };
  const model = new Uint8Array(await get("/model.onnx"));
  for (const c of cases) for (const t of Object.values(c.inputs)) t.buffer = await get("/cases/" + t.file);
  const adapter = await navigator.gpu?.requestAdapter().catch(() => null);
  const info = adapter?.info ?? {};
  const reports = [];
  for (const backend of backends) reports.push(await runBackend(ort, { model, cases, backend }));
  const text = buffer => { let s = ""; const b = new Uint8Array(buffer); for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode(...b.subarray(i, i + 32768)); return btoa(s); };
  for (const r of reports) for (const run of r.runs) for (const t of Object.values(run.outputs)) t.buffer = text(t.buffer);
  return { reports, runtime: kind, agent: navigator.userAgent,
    adapter: adapter && { isFallbackAdapter: adapter.isFallbackAdapter, info: { vendor: info.vendor, architecture: info.architecture, device: info.device, description: info.description, isFallbackAdapter: info.isFallbackAdapter } } };
}
/* node:coverage enable */

async function inChrome(job, runtime, headed) {
  const { chromium } = await import("@playwright/test");
  const site = await serve(pageFiles(job, runtime));
  const browser = await chromium.launch({ channel: "chrome", headless: !headed, args: ["--mute-audio"] });
  try {
    const page = await browser.newPage();
    await page.goto(site.base + "/");
    const plain = job.cases.map(({ name, inputs }) => ({ name, inputs: Object.fromEntries(Object.entries(inputs).map(([k, { dtype, dims, file }]) => [k, { dtype, dims, file }])) }));
    const result = await page.evaluate(inPage, { cases: plain, backends: job.backends, runtimes: RUNTIMES });
    for (const r of result.reports) for (const run of r.runs) for (const t of Object.values(run.outputs)) t.buffer = exactBuffer(Buffer.from(t.buffer, "base64"));
    return { ...result, software: !result.adapter || softwareGpu(result.adapter), browser: browser.version() };
  } finally {
    await browser.close();
    site.close();
  }
}

export async function match(options) {
  const { model: modelPath, cases: folder, host = "chrome", backends = ["wasm", "webgpu"], scorer, changedWeights = false, headed = false, trace = false } = options;
  const data = readCases(folder), runtime = runtimeFolder(), bytes = readFileSync(modelPath);
  const cases = trace ? data.cases.slice(0, 1) : data.cases;
  const job = { modelPath, folder, cases, backends, model: new Uint8Array(exactBuffer(bytes)) };
  const ran = host === "node" ? await inNode(job, runtime) : await inChrome(job, runtime, headed);
  const of = name => ran.reports.find(r => r.backend === name);
  const about = { host: { kind: host, node: process.version, browser: ran.browser, agent: ran.agent, card: of("webgpu")?.card, software: ran.software },
    runtime: { package: "onnxruntime-web@" + runtime.version, build: ran.runtime }, onnx: { sha256: sha256(bytes), bytes: bytes.length } };
  if (trace) {
    const [cpu, gpu] = ["wasm", "webgpu"].map(of);
    if (cpu?.error || gpu?.error) throw Error(cpu?.error ?? gpu?.error);
    return { ...about, ...firstWrong(cpu.runs[0], gpu.runs[0], Object.keys(cpu.runs[0].outputs).filter(n => !(n in cases[0].outputs))) };
  }
  const score = scorer ? (await import(pathToFileURL(resolve(scorer)).href)).score : undefined;
  if (scorer && typeof score !== "function") throw Error("The scorer module must export score()");
  const judged = name => of(name) && { loadMs: of(name).loadMs, ...judge(of(name), cases, { scorer: score }) };
  const cpu = judged("wasm"), gpu = judged("webgpu");
  if (gpu) Object.assign(gpu, { wholeOnCard: of("webgpu").wholeOnCard, ...(of("webgpu").leftBehind && { leftBehind: of("webgpu").leftBehind }) });
  const outcome = verdict({ cpu, gpu, host, software: ran.software, wholeOnCard: gpu?.wholeOnCard, changedWeights, scored: Boolean(score) });
  const trouble = [cpu && !cpu.pass && cpu.reason,
    gpu && !gpu.pass && (cpu?.pass && !of("webgpu").error ? "graphics card gives different numbers: " + gpu.reason : gpu.reason),
    gpu?.wholeOnCard === false && "not fully on the graphics card: " + gpu.leftBehind].filter(Boolean);
  return { model: data.model, revision: data.revision, ...about, changedWeights, ...outcome, backends: { wasm: cpu, webgpu: gpu },
    next: [...new Set(trouble.flatMap(text => advise("match", text)))] };
}

if (isMain(import.meta)) {
  const flag = { type: "string" }, on = { type: "boolean", default: false };
  const o = readArgs(null, import.meta, { model: flag, cases: flag, out: flag, host: { type: "string", default: "chrome" },
    backends: { type: "string", default: "wasm,webgpu" }, scorer: flag, "changed-weights": on, headed: on, trace: on });
  if (!o.model || !o.cases) refuse("Name --model and --cases.", import.meta);
  if (!["chrome", "node"].includes(o.host)) refuse("--host is chrome or node.", import.meta);
  const backends = o.backends.split(",");
  if (!backends.every(b => ["wasm", "webgpu"].includes(b))) refuse("--backends takes wasm and webgpu.", import.meta);
  let report;
  try {
    report = await match({ ...o, backends, changedWeights: o["changed-weights"] });
  } catch (error) {
    report = { verdict: "blocked", error: error.message, next: advise("match", error.message) };
  }
  const text = JSON.stringify(report, (_, v) => (v === Infinity ? "infinite" : v), 2);
  if (o.out) writeFileSync(o.out, text + "\n");
  console.log(text);
  // Dawn keeps Node alive after its last run.
  process.exit(report.verdict === "blocked" ? 1 : 0);
}
