#!/usr/bin/env node
// Change-aware fast check for agent loops. Finds the files changed against the merge base with
// origin/dev plus the working tree, maps them to the unit tests and checks that cover them and
// runs only those. `npm run check` stays the final gate before handoff.
//
//   npm run check:fast                     changed files against origin/dev
//   npm run check:fast -- --dry-run        list the plan and why, run nothing
//   npm run check:fast -- --files a,b      pretend only these files changed
//   npm run check:fast -- --all            every unit test and every mapped check
//   npm run check:fast -- --base <ref>     compare with another ref
//   npm run check:fast -- --json           print the plan (and results) as JSON
//
// Coverage comes mostly from a static scan: a test covers a file when it imports it or names
// its path in a string, directly or through other files. The scan is cached in dist/check-fast.
// CHECKS below adds the coverage an import scan cannot see. See docs/agent-loop.md.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "acorn";
import { score } from "./loop/contracts.mjs";
import { writeGateScores } from "./loop/gate-scores.mjs";

const posix = path.posix;
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const OUT_DIR = "dist/check-fast";
const CACHE_VERSION = 1;
const SCAN = /\.(mjs|cjs|js|ts)$/;
const MAX_SCAN_BYTES = 2_000_000;

// Must match the "test" script in package.json (a unit test checks this).
export const UNIT_TESTS = [/^tests\/[^/]+\.test\.mjs$/, /^tests\/voice-loop\/[^/]+\.test\.mjs$/];
export const isUnitTest = f => UNIT_TESTS.some(r => r.test(f));
export const ALWAYS_TESTS = ["tests/loop-contracts.test.mjs"];
// Changes the map cannot judge: dependencies, the build itself. Run every unit test.
export const FULL_TRIGGERS = ["package.json", "package-lock.json", "scripts/build-html.mjs", "bunfig.toml", ".node-version", ".nvmrc"];
// Generated outputs and the inputs that produce them. The scan follows these like imports, and
// a change that reaches one rebuilds the UI before tests run.
export const GENERATED = {
  "packages/tooldrawer/src/video-runtime/agent.js": ["scripts/build-video-cli.mjs", "src/tools/edit-video/agent.js", "src/tools/edit-video/worker.js"],
  "packages/tooldrawer/src/video-runtime/reframe-agent.js": ["scripts/build-video-cli.mjs", "src/tools/reframe-video/agent.js", "src/tools/reframe-video/worker.js"],
  "src/worker/html.generated.js": ["scripts/build-html.mjs"],
  "dist/guides.js": ["src/guides.js"],
  "public/edit-video-runtime/worker.js": ["scripts/edit-video-runtime.mjs", "src/tools/edit-video/worker.js"],
  "public/edit-video-runtime/reframe-worker.js": ["scripts/edit-video-runtime.mjs", "src/tools/reframe-video/worker.js"],
};

const WORKER_PATHS = ["src/worker/", "wrangler.toml", "tests/runtime-worker.js"];
// Fixture sets scored by tests/discovery-bench.mjs (DISCOVERY_SETS there holds their thresholds).
export const DISCOVERY_SET_NAMES = ["queries", "holdout", "holdout-v2", "adversarial-dev", "dev-2", "dev-3", "adversarial", "holdout-v3", "adversarial-v2", "dev-4", "dev-5", "dev-6", "dev-7", "dev-8", "dev-9", "dev-10"];

// Checks beyond `node --test`. A check runs when a changed file is under one of `paths`, or when
// a changed file is reachable from one of `roots` (only directly when `shallow`).
// `worker: true` checks run against one local Worker, started once.
export const CHECKS = [
  { id: "add-model", run: [["node", "scripts/add-model.mjs", "--check"]],
    roots: ["scripts/add-model.mjs"], paths: ["src/tools/model-files.json"] },
  { id: "sync-cli-shared", run: [["node", "scripts/sync-cli-shared.mjs", "--check"]],
    roots: ["scripts/sync-cli-shared.mjs"], shallow: true, paths: ["packages/tooldrawer/"] },
  { id: "package-tests", run: [["npm", "test", "--prefix", "packages/tooldrawer"]],
    roots: ["scripts/sync-cli-shared.mjs"], shallow: true, paths: ["packages/tooldrawer/"] },
  { id: "discovery", run: DISCOVERY_SET_NAMES.map(set => ["node", "tests/discovery-bench.mjs", "--check", "--quiet", "--set", set]),
    roots: ["tests/discovery-bench.mjs"], paths: DISCOVERY_SET_NAMES.map(set => `tests/${set}/`) },
  { id: "search-model", run: [["node", "scripts/build-search-model.mjs", "--check"]],
    roots: ["scripts/build-search-model.mjs"], paths: [...DISCOVERY_SET_NAMES.map(set => `tests/${set}/`), "src/tools/search-terms.js"] },
  { id: "metrics-smoke", run: [["node", "tests/metrics-smoke.mjs"]], roots: ["tests/metrics-smoke.mjs"] },
  { id: "wrangler-dry-run", run: [["wrangler", "deploy", "--dry-run"]],
    roots: ["src/worker/index.js"], paths: ["src/worker/", "wrangler.toml"] },
  { id: "mcp-smoke", worker: true, run: [["node", "tests/mcp-smoke.mjs", "$BASE"]],
    roots: ["tests/mcp-smoke.mjs"], paths: WORKER_PATHS },
  { id: "mcp-client", worker: true, run: [["node", "tests/mcp-client.mjs", "$BASE"]],
    roots: ["tests/mcp-client.mjs"], paths: WORKER_PATHS },
  { id: "directory-acceptance", worker: true, run: [["node", "tests/directory-acceptance.mjs", "$BASE"]],
    roots: ["tests/directory-acceptance.mjs"], paths: WORKER_PATHS },
  { id: "search-smoke", worker: true, run: [["node", "tests/search-smoke.mjs", "$BASE"]],
    roots: ["tests/search-smoke.mjs"], paths: WORKER_PATHS },
  { id: "agent-smoke", worker: true, run: [["node", "tests/agent-smoke.mjs", "$BASE"]],
    roots: ["tests/agent-smoke.mjs"], paths: WORKER_PATHS },
];

// ---- Static scan ---------------------------------------------------------------------------

function walk(node, visit) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) { for (const n of node) walk(n, visit); return; }
  if (typeof node.type === "string") visit(node);
  for (const key in node) {
    if (key === "loc" || key === "range") continue;
    const v = node[key];
    if (v && typeof v === "object") walk(v, visit);
  }
}

const STRINGS = /(["'`])((?:\\.|(?!\1)[^\\\n])*?)\1/g;

// The import specifiers and path-like strings in one JS source. Imports may point at files that
// no longer exist (so a deleted file still maps to its importers); other strings must resolve.
export function extractRefs(source) {
  const imports = new Set();
  const literals = new Set();
  const add = s => { if (typeof s === "string" && s && s.length <= 300) literals.add(s); };
  let ast;
  try {
    ast = parse(source, { ecmaVersion: "latest", sourceType: "module", allowHashBang: true,
      allowAwaitOutsideFunction: true, allowImportExportEverywhere: true, allowReturnOutsideFunction: true });
  } catch {
    // Not plain JS (TypeScript, JSX): fall back to every quoted string.
    for (const m of source.matchAll(STRINGS)) add(m[2].split("${")[0]);
    return { imports: [], literals: [...literals] };
  }
  const isStr = n => n && n.type === "Literal" && typeof n.value === "string";
  walk(ast, n => {
    if ((n.type === "ImportDeclaration" || n.type === "ExportNamedDeclaration" || n.type === "ExportAllDeclaration") && isStr(n.source)) imports.add(n.source.value);
    else if (n.type === "ImportExpression" && isStr(n.source)) imports.add(n.source.value);
    else if (n.type === "CallExpression" && n.callee.type === "Identifier" && n.callee.name === "require" && isStr(n.arguments[0])) imports.add(n.arguments[0].value);
    else if (isStr(n)) add(n.value);
    else if (n.type === "TemplateLiteral") {
      // Only the static prefix says where a dynamic path points: `../art/${id}.svg` -> ../art/
      const first = n.quasis[0].value.cooked ?? "";
      if (!n.expressions.length) add(first);
      else if (first.includes("/")) add(first.slice(0, first.lastIndexOf("/") + 1));
    }
    if (n.type === "CallExpression") {
      // path.join(root, "src", "tools") names src/tools.
      const name = n.callee.type === "MemberExpression" ? n.callee.property?.name : n.callee.name;
      if (name === "join" || name === "resolve") {
        let run = [];
        for (const a of [...n.arguments, null]) {
          if (isStr(a)) { run.push(a.value); continue; }
          if (run.length > 1) add(run.join("/"));
          run = [];
        }
      }
    }
  });
  return { imports: [...imports], literals: [...literals] };
}

export function makeIndex(files) {
  const set = new Set(files);
  const dirs = new Set();
  for (const f of set) for (let d = posix.dirname(f); d !== "."; d = posix.dirname(d)) dirs.add(d);
  return { files: set, dirs };
}

// Resolve one string from `from` to a repo file or directory, or null.
export function resolveRef(ref, from, index, { isImport = false } = {}) {
  if (!ref || /[\s*?<>|"'`\\{}]/.test(ref) || /^[a-z][a-z0-9+.-]*:/i.test(ref) || ref.startsWith("/") || ref.startsWith("#")) return null;
  const fromDir = posix.dirname(from);
  const relative = ref.startsWith("./") || ref.startsWith("../");
  if (isImport && !relative) return null; // a package, not a repo file
  const candidates = relative ? [posix.join(fromDir, ref)] : (ref.includes("/") || /\.[A-Za-z0-9]+$/.test(ref) || ref === "LICENSE")
    ? [posix.normalize(ref), posix.join(fromDir, ref)] : [];
  for (const raw of candidates) {
    const c = raw.replace(/\/+$/, "");
    if (!c || c === "." || c.startsWith("../")) continue;
    if (index.files.has(c)) return { file: c };
    // A directory reference covers every file under it, unless it is the referrer's own folder
    // or an ancestor ("./", "../"), which says nothing about what is read.
    if (index.dirs.has(c) && ref.includes("/") && !(fromDir === c || fromDir.startsWith(c + "/"))) return { dir: c };
  }
  if (isImport) return { file: posix.join(fromDir, ref) };
  return null;
}

// files: repo-relative paths. refsOf(file) -> {imports, literals} for scannable files.
export function buildGraph(files, refsOf) {
  const index = makeIndex([...files, ...Object.keys(GENERATED)]);
  const edges = new Map();
  const dirEdges = [];
  const out = f => edges.get(f) ?? edges.set(f, new Set()).get(f);
  for (const f of files) {
    if (!SCAN.test(f) || f in GENERATED) continue;
    const refs = refsOf(f);
    if (!refs) continue;
    for (const [list, isImport] of [[refs.imports, true], [refs.literals, false]]) {
      for (const r of list) {
        const hit = resolveRef(r, f, index, { isImport });
        if (hit?.file && hit.file !== f) out(f).add(hit.file);
        else if (hit?.dir) dirEdges.push([f, hit.dir]);
      }
    }
  }
  for (const [output, inputs] of Object.entries(GENERATED)) for (const i of inputs) out(output).add(i);
  const reverse = new Map();
  for (const [from, tos] of edges) for (const to of tos) (reverse.get(to) ?? reverse.set(to, new Set()).get(to)).add(from);
  return { files: index.files, edges, dirEdges, reverse };
}

// Who depends on `file`, including through directory references. Works for deleted files too.
function dependents(graph, file) {
  const out = new Set(graph.reverse.get(file) ?? []);
  for (const [from, dir] of graph.dirEdges) if (file.startsWith(dir + "/")) out.add(from);
  return out;
}

// Everything that depends on any changed file. Map: file -> {changed, via} (the hop it came from).
export function affected(graph, changed) {
  const seen = new Map(changed.map(f => [f, { changed: f, via: null, hops: 0 }]));
  const queue = [...changed];
  while (queue.length) {
    const f = queue.shift();
    const why = seen.get(f);
    for (const d of dependents(graph, f)) {
      if (seen.has(d)) continue;
      seen.set(d, { changed: why.changed, via: why.hops ? f : null, hops: why.hops + 1 });
      queue.push(d);
    }
  }
  return seen;
}

function directRefs(graph, file) {
  const out = new Set([file, ...(graph.edges.get(file) ?? [])]);
  return out;
}

// Decide what to run. Returns { mode, reasons, tests: [{file, why}], checks: [{id, why}], build, uncovered }.
export function plan({ changed, graph, unitTests, all = false, checks = CHECKS }) {
  const reasons = [];
  const tests = new Map();
  const chosen = new Map();
  let mode = "selected";
  const triggers = changed.filter(f => FULL_TRIGGERS.includes(f));
  if (all) { mode = "all"; reasons.push("--all: every unit test and every mapped check"); }
  else if (triggers.length) { mode = "full-tests"; reasons.push(`${triggers.join(", ")} changed: the map cannot judge this, running every unit test`); }

  const hit = affected(graph, changed);
  if (mode !== "selected") for (const t of unitTests) tests.set(t, mode === "all" ? "--all" : "full fallback");
  for (const [f, why] of hit) {
    if (!isUnitTest(f) || tests.has(f) || !unitTests.includes(f)) continue;
    tests.set(f, why.hops === 0 ? "changed" : why.via ? `${why.changed} via ${why.via}` : `imports or reads ${why.changed}`);
  }
  for (const t of ALWAYS_TESTS) if (!tests.has(t)) tests.set(t, "always run");

  for (const c of checks) {
    if (all) { chosen.set(c.id, "--all"); continue; }
    const byPath = changed.find(f => (c.paths ?? []).some(p => p.endsWith("/") ? f.startsWith(p) : f === p));
    if (byPath) { chosen.set(c.id, `${byPath} is in its paths`); continue; }
    for (const root of c.roots ?? []) {
      if (c.shallow) {
        const direct = directRefs(graph, root);
        const f = changed.find(x => direct.has(x));
        if (f) { chosen.set(c.id, `${root} names ${f}`); break; }
      } else if (hit.has(root)) {
        const why = hit.get(root);
        chosen.set(c.id, why.hops === 0 ? `${root} changed` : `${root} depends on ${why.changed}`);
        break;
      }
    }
  }

  const generated = Object.keys(GENERATED).filter(g => hit.has(g));
  const build = all || mode === "full-tests" ? { needed: true, why: mode === "all" ? "--all" : "full fallback" }
    : generated.length ? { needed: true, why: `${hit.get(generated[0]).changed} feeds ${generated[0]}` } : { needed: false, why: "no change reaches the UI build" };

  // A changed file nothing selected depends on. Docs-only or untested code shows up here.
  const covering = new Set([...tests.keys()].filter(t => !ALWAYS_TESTS.includes(t) || changed.includes(t)));
  const checkRoots = checks.filter(c => chosen.has(c.id));
  const uncovered = mode !== "selected" ? [] : changed.filter(f => {
    const a = affected(graph, [f]);
    if ([...covering].some(t => a.has(t))) return false;
    return !checkRoots.some(c => (c.paths ?? []).some(p => p.endsWith("/") ? f.startsWith(p) : f === p)
      || (c.roots ?? []).some(r => c.shallow ? directRefs(graph, r).has(f) : a.has(r)));
  });

  return {
    mode, reasons,
    tests: [...tests].map(([file, why]) => ({ file, why })).sort((a, b) => a.file.localeCompare(b.file)),
    checks: checks.filter(c => chosen.has(c.id)).map(c => ({ id: c.id, why: chosen.get(c.id) })),
    build, uncovered,
  };
}

// ---- Sealed paths --------------------------------------------------------------------------

// loop:fix names the paths its agent may not read (a target's held-out guard sets) in this
// variable (scripts/loop/fix.mjs SEALED_ENV). The agent's sandbox denies reading them, so a test
// or check that opens one would only fail there, or print what it scored. With the variable set,
// check:fast skips those and says how many; the runner's own check:fast, the gate, runs them all.
export const SEALED_ENV = "LOOP_FIX_SEALED";
export const sealedFrom = (env = process.env) => String(env[SEALED_ENV] ?? "").split(",").map(s => s.trim()).filter(Boolean);
const sealedToken = p => p.replace(/\/$/, "").split("/").pop();

// Remove from a plan the unit tests that are or reach a sealed file, or name a sealed path's last
// part ("guards.mjs", "holdout-v3") in their own source, and the check commands that name one.
// source(file) -> text. Returns the plan with sealed: { paths, tests, commands }.
export function sealPlan(p, sealed, { graph, files, source, checks = CHECKS }) {
  if (!sealed.length) return p;
  const tokens = [...new Set(sealed.map(sealedToken).filter(Boolean))];
  const under = f => sealed.some(s => s.endsWith("/") ? f.startsWith(s) : f === s);
  const reach = affected(graph, files.filter(under));
  const named = f => { try { const t = source(f); return tokens.some(k => t.includes(k)); } catch { return false; } };
  const tests = p.tests.filter(t => under(t.file) || reach.has(t.file) || named(t.file));
  const byId = new Map(checks.map(c => [c.id, c]));
  let commands = 0;
  const kept = [];
  for (const c of p.checks) {
    const run = (c.run ?? byId.get(c.id)?.run ?? []).filter(args => {
      const hit = args.some(a => tokens.includes(a) || sealed.some(s => a.startsWith(s.replace(/\/$/, ""))) || tokens.some(k => a.endsWith("/" + k)));
      if (hit) commands++;
      return !hit;
    });
    if (run.length) kept.push({ ...c, run });
  }
  return { ...p, tests: p.tests.filter(t => !tests.includes(t)), checks: kept,
    sealed: { paths: sealed, tests: tests.length, commands } };
}

// ---- Repo access ---------------------------------------------------------------------------

const git = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const lines = s => s.split("\n").map(x => x.trim()).filter(Boolean);

export function repoFiles() {
  return [...new Set([...lines(git("ls-files")), ...lines(git("ls-files", "--others", "--exclude-standard"))])]
    .filter(f => existsSync(path.join(ROOT, f)));
}

export function changedFiles(baseRef) {
  let base = null, against = null;
  for (const ref of baseRef ? [baseRef] : ["origin/dev", "dev"]) {
    try { base = git("merge-base", "HEAD", ref); against = ref; break; } catch {}
  }
  const committed = base ? lines(git("diff", "--name-only", "--no-renames", base, "HEAD")) : [];
  const working = lines(git("diff", "--name-only", "--no-renames", "HEAD"));
  const untracked = lines(git("ls-files", "--others", "--exclude-standard"));
  return { base, against, files: [...new Set([...committed, ...working, ...untracked])].sort() };
}

// Scan with a cache keyed by size and mtime, in dist/check-fast/graph.json.
export function loadGraph(files, { cacheFile = path.join(ROOT, OUT_DIR, "graph.json") } = {}) {
  let cache = {};
  try {
    const c = JSON.parse(readFileSync(cacheFile, "utf8"));
    if (c.v === CACHE_VERSION) cache = c.files;
  } catch {}
  const next = {};
  let scanned = 0;
  const refsOf = f => {
    const full = path.join(ROOT, f);
    let st;
    try { st = statSync(full); } catch { return null; }
    if (st.size > MAX_SCAN_BYTES) return null;
    const hit = cache[f];
    if (hit && hit.size === st.size && hit.mtime === st.mtimeMs) return (next[f] = hit).refs;
    scanned++;
    const refs = extractRefs(readFileSync(full, "utf8"));
    next[f] = { size: st.size, mtime: st.mtimeMs, refs };
    return refs;
  };
  const graph = buildGraph(files, refsOf);
  mkdirSync(path.dirname(cacheFile), { recursive: true });
  writeFileSync(cacheFile, JSON.stringify({ v: CACHE_VERSION, files: next }));
  return { graph, scanned, cached: Object.keys(next).length - scanned };
}

// ---- Running -------------------------------------------------------------------------------

// Per-file outcome from node's junit report: file -> "pass" | "fail".
export function junitResults(xml, root = ROOT) {
  const out = new Map();
  for (const m of xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const file = /\sfile="([^"]*)"/.exec(m[1])?.[1];
    if (!file) continue;
    const rel = path.relative(root, file).split(path.sep).join("/");
    const failed = /<failure\b/.test(m[2] ?? "");
    if (failed) out.set(rel, "fail");
    else if (!out.has(rel)) out.set(rel, "pass");
  }
  return out;
}

// With --json, stdout carries only the JSON summary; child output goes to stderr.
let childStdio = "inherit";
const runStep = (cmd, args) => spawnSync(cmd, args, { cwd: ROOT, stdio: childStdio }).status === 0;

async function withLocalWorker(fn) {
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = String(socket.address().port);
  socket.close();
  await once(socket, "close");
  const server = spawn("wrangler", [
    "dev", "tests/runtime-worker.js", "--local", "--ip", "127.0.0.1", "--port", port,
    "--inspector-port", "0", "--local-upstream", "127.0.0.1:" + port,
    "--persist-to", OUT_DIR + "/worker", "--show-interactive-dev-session=false",
  ], { cwd: ROOT, stdio: ["ignore", "ignore", 2], detached: true });
  const stop = () => { try { process.kill(-server.pid, "SIGTERM"); } catch (err) { if (err.code !== "ESRCH") throw err; } };
  process.once("exit", stop);
  try {
    const base = "http://127.0.0.1:" + port;
    const deadline = Date.now() + 30000;
    while (true) {
      if (server.exitCode !== null || Date.now() > deadline) throw Error("Local Worker failed to start");
      const response = await fetch(base + "/health", { signal: AbortSignal.timeout(1500) }).catch(() => null);
      if (response?.ok && (await response.json()).name === "tooldrawer") break;
      await delay(200);
    }
    return await fn(base);
  } finally {
    process.off("exit", stop);
    stop();
  }
}

export async function execute(p, { log = console.log, quiet = false } = {}) {
  childStdio = quiet ? ["ignore", 2, 2] : "inherit";
  const steps = [];
  const record = (name, ok, ms) => { steps.push({ name, ok, ms }); log(`${ok ? "✔" : "✖"} ${name} (${(ms / 1000).toFixed(1)}s)`); };
  const timed = async (name, fn) => { const t = Date.now(); const ok = await fn(); record(name, ok, Date.now() - t); return ok; };

  const generatedMissing = !existsSync(path.join(ROOT, "src/worker/html.generated.js"));
  if (p.build.needed || generatedMissing) await timed("build:ui", () => runStep("npm", ["run", "build:ui"]));

  if (p.tests.length) {
    const t = Date.now();
    const junit = path.join(ROOT, OUT_DIR, "junit.xml");
    mkdirSync(path.dirname(junit), { recursive: true });
    const ok = runStep(process.execPath, ["--test", "--test-reporter=dot", "--test-reporter-destination=stdout",
      "--test-reporter=junit", "--test-reporter-destination=" + junit, ...p.tests.map(x => x.file)]);
    const results = existsSync(junit) ? junitResults(readFileSync(junit, "utf8")) : new Map();
    const ms = Date.now() - t;
    for (const { file } of p.tests) {
      // A file with no reported result passes only when the whole run passed.
      const r = results.get(file) ?? (ok ? "pass" : "fail");
      steps.push({ name: file, ok: r === "pass", ms: null });
    }
    const failedFiles = p.tests.filter(x => (results.get(x.file) ?? (ok ? "pass" : "fail")) === "fail").map(x => x.file);
    log(`${ok ? "✔" : "✖"} ${p.tests.length} unit test files (${(ms / 1000).toFixed(1)}s)${failedFiles.length ? ": failed " + failedFiles.join(", ") : ""}`);
    steps.push({ name: "unit-tests", ok, ms, summary: true });
  }

  const byId = new Map(CHECKS.map(c => [c.id, c]));
  // A sealed plan (sealPlan) carries the commands it kept.
  const chosen = p.checks.map(c => byId.get(c.id) && { ...byId.get(c.id), ...(c.run && { run: c.run }) });
  const local = chosen.filter(c => c && !c.worker);
  const remote = chosen.filter(c => c?.worker);
  for (const c of local) {
    if (c.id === "package-tests" && !existsSync(path.join(ROOT, "packages/tooldrawer/node_modules"))) {
      log("✖ package-tests: packages/tooldrawer has no node_modules. Run npm ci --prefix packages/tooldrawer");
      steps.push({ name: c.id, ok: false, ms: 0 });
      continue;
    }
    await timed(c.id, () => c.run.every(([cmd, ...args]) => runStep(cmd, args)));
  }
  if (remote.length) {
    const t = Date.now();
    try {
      await withLocalWorker(async base => {
        // Same probe as npm run check: the Worker runtime builds both telemetry requests.
        await timed("worker-delivery", async () => {
          const r = await fetch(base + "/__test_delivery").catch(() => null);
          return !!r?.ok && await r.text() === "ok";
        });
        for (const c of remote) await timed(c.id, () => c.run.every(([cmd, ...args]) => runStep(cmd, args.map(a => a === "$BASE" ? base : a))));
      });
    } catch (err) {
      log("✖ local Worker: " + err.message);
      for (const c of remote) if (!steps.some(s => s.name === c.id)) steps.push({ name: c.id, ok: false, ms: Date.now() - t });
    }
  }
  return steps;
}

// Score records for one run: steps passed and failed (each unit test file and each check is a
// step) and wall time.
export function runScores(steps, durationMs, opts = {}) {
  const counted = steps.filter(s => !s.summary);
  const passed = counted.filter(s => s.ok).length;
  const failed = counted.length - passed;
  const n = counted.length;
  return [
    score({ check: "check-fast", metric: "passed", value: passed, unit: "count", better: "higher", n, ...opts }),
    score({ check: "check-fast", metric: "failed", value: failed, unit: "count", better: "lower", threshold: { op: "<=", value: 0 }, n, ...opts }),
    score({ check: "check-fast", metric: "duration_ms", value: Math.round(durationMs), unit: "ms", better: "lower", ...opts }),
  ];
}

function printPlan(p, changed, info) {
  const log = console.log;
  log(`check:fast — ${changed.length} changed file(s)${info.against ? ` against ${info.against} (${info.base.slice(0, 9)})` : ""}`);
  for (const f of changed) log("  " + f);
  for (const r of p.reasons) log("Note: " + r);
  log(`Scan: ${info.scanned} file(s) scanned, ${info.cached} from cache`);
  log(`Build UI first: ${p.build.needed ? "yes" : "no"} (${p.build.why})`);
  log(`Unit tests (${p.tests.length}):`);
  const shown = p.mode === "selected" ? p.tests : p.tests.slice(0, 5);
  for (const t of shown) log(`  ${t.file}  ← ${t.why}`);
  if (shown.length < p.tests.length) log(`  … and ${p.tests.length - shown.length} more`);
  log(`Checks (${p.checks.length}):`);
  for (const c of p.checks) log(`  ${c.id}  ← ${c.why}`);
  if (p.sealed) log(`Sealed (${SEALED_ENV}): skipped ${p.sealed.tests} unit test file(s) and ${p.sealed.commands} check command(s) that read a held-out guard set. The loop:fix runner runs them after you stop.`);
  if (p.uncovered.length) {
    log("Not covered by any unit test or check (verify these another way):");
    for (const f of p.uncovered) log("  " + f);
  }
}

export function parseArgs(argv) {
  const opts = { dryRun: false, all: false, json: false, files: null, base: null, scores: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--all") opts.all = true;
    else if (a === "--json") opts.json = true;
    else if (a === "--no-scores") opts.scores = false;
    else if (a === "--files") opts.files = argv[++i];
    else if (a.startsWith("--files=")) opts.files = a.slice(8);
    else if (a === "--base") opts.base = argv[++i];
    else if (a.startsWith("--base=")) opts.base = a.slice(7);
    else throw Error("Unknown option " + a + ". Use --dry-run, --all, --files a,b, --base <ref>, --json, --no-scores");
  }
  if (opts.files != null) opts.files = opts.files.split(",").map(s => s.trim().replace(/^\.\//, "")).filter(Boolean);
  return opts;
}

async function main() {
  const started = Date.now();
  const opts = parseArgs(process.argv.slice(2));
  const info = opts.files ? { files: opts.files, base: null, against: null } : changedFiles(opts.base);
  const files = repoFiles();
  const { graph, scanned, cached } = loadGraph(files);
  const unitTests = files.filter(isUnitTest).sort();
  const p = sealPlan(plan({ changed: info.files, graph, unitTests, all: opts.all }), sealedFrom(),
    { graph, files, source: f => readFileSync(path.join(ROOT, f), "utf8") });
  if (!opts.files && !info.base) p.reasons.push("no origin/dev or dev ref found: only working-tree changes are mapped");
  const summary = { changed: info.files, base: info.base, against: info.against, ...p };
  if (opts.json && opts.dryRun) { console.log(JSON.stringify(summary, null, 2)); return; }
  if (!opts.json) printPlan(p, info.files, { ...info, scanned, cached });
  if (opts.dryRun) return;

  const steps = await execute(p, { log: opts.json ? m => console.error(m) : console.log, quiet: opts.json });
  const duration = Date.now() - started;
  const counted = steps.filter(s => !s.summary);
  const failed = counted.filter(s => !s.ok).map(s => s.name);
  let scoreFile = null;
  if (opts.scores) scoreFile = writeGateScores("check-fast", runScores(steps, duration)).files[0] ?? null;
  if (opts.json) console.log(JSON.stringify({ ...summary, steps, failed, duration_ms: duration, scores: scoreFile }, null, 2));
  else {
    console.log(`\ncheck:fast ${failed.length ? "FAILED" : "passed"}: ${counted.length - failed.length}/${counted.length} steps in ${(duration / 1000).toFixed(1)}s` +
      (scoreFile ? ` — scores in ${path.relative(ROOT, scoreFile)}` : ""));
    if (failed.length) console.log("Failed: " + failed.join(", "));
    if (p.mode === "selected") console.log("This is the fast loop. Run `npm run check` before handoff.");
  }
  process.exitCode = failed.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => { console.error(err.stack || String(err)); process.exit(2); });
}
