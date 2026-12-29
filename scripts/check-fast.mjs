#!/usr/bin/env node
// Change-aware fast check for agent loops. Finds the files changed against the merge base with
// origin/dev plus the working tree, maps them to the unit tests and checks that cover them and
// runs only those. `npm run check` stays the final gate before handoff.
// Options: USAGE below, or `npm run check:fast -- --help`.
//
// Coverage comes mostly from a static scan: a test covers a file when it imports it or names
// its path in a string, directly or through other files. The scan is cached in dist/check-fast.
// CHECKS below adds the coverage an import scan cannot see. See docs/agent-loop.md.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { setImmediate as yieldNow } from "node:timers/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "acorn";
import { guardArgs, isMain } from "./args.mjs";
import { withLocalWorker } from "./local-worker.mjs";
import { DISCOVERY_SETS } from "../tests/discovery-sets.mjs";
import { score } from "./loop/contracts.mjs";
import { writeGateScores } from "./loop/gate-scores.mjs";
import { npmTestInvocation, testConcurrencyArgs } from "./loop/test-concurrency.mjs";
import { pinFiles } from "./pin-files.mjs";
import { inRepo } from "./test-results.mjs";

const USAGE = `npm run check:fast                     the tests and checks that cover what changed since origin/dev
npm run check:fast -- --direct         only the tests that name a changed file themselves (seconds)
npm run check:fast -- --dry-run        list the plan and why, run nothing
npm run check:fast -- --files a,b      pretend only these files changed
npm run check:fast -- --all            every unit test and every mapped check
npm run check:fast -- --base <ref>     compare with another ref
npm run check:fast -- --json           print the plan (and results) as JSON
npm run check:fast -- --no-scores      do not write score records

Which tests cover a file: npm run check:fast -- --direct --dry-run --files <file>
Exit status: 0 everything passed, 1 something failed, 2 the command could not run.`;

const posix = path.posix;
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const OUT_DIR = "dist/check-fast";
const CACHE_VERSION = 1;
const SCAN = /\.(mjs|cjs|js|ts)$/;
const MAX_SCAN_BYTES = 2_000_000;

// Must match the "test" and "posttest" scripts in package.json (a unit test checks this).
export const UNIT_TESTS = [/^tests\/[^/]+\.test\.mjs$/, /^tests\/(voice-loop|alone)\/[^/]+\.test\.mjs$/];
export const isUnitTest = f => UNIT_TESTS.some(r => r.test(f));
const runsAlone = f => f.startsWith("tests/alone/");
// The CLI package's own tests. The package-tests check runs them all; --direct picks from them.
const PACKAGE = "packages/tooldrawer/";
const isPackageTest = f => /^packages\/tooldrawer\/test\/[^/]+\.test\.mjs$/.test(f);
// No unit test takes near five minutes, so a wait that never ends fails and names the test. A loop that never
// gives control back does not end: the reporter names its file every minute. package.json has the same flags.
export const TEST_FLAGS = ["--test", "--test-timeout=300000"];
// These hold for the whole repo, so the scan ties no single change to them.
export const ALWAYS_TESTS = ["tests/loop-contracts.test.mjs", "tests/source-rules.test.mjs", "tests/tool-facts.test.mjs"];
// Changes the map cannot judge: dependencies, the build itself. Run every unit test.
export const FULL_TRIGGERS = ["package.json", "package-lock.json", "scripts/build-html.mjs", "scripts/build-cache.mjs", "scripts/build-offline-worker.mjs", ".bun-version"];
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

// The module that draws each tool's panel. A change that reaches one can break what a person sees,
// and nothing here opens a browser, so the summary names the flows to run.
export const PANELS = {
  voice: "src/tools/voice.js", transcribe: "src/tools/transcribe.js", "clean-audio": "src/tools/sound.js",
  cutout: "src/tools/local-vision.js", upscale: "src/tools/photos.js", "edit-video": "src/tools/edit-video.js",
  "add-captions": "src/tools/edit-video/captions.js", "reframe-video": "src/tools/reframe-video.js",
  "find-moments": "src/tools/find-moments.js", "identify-speakers": "src/tools/identify-speakers.js",
  "remove-music": "src/tools/remove-music.js",
};

const WORKER_PATHS = ["src/worker/", "wrangler.toml", "tests/runtime-worker.js"];
const DISCOVERY_SET_NAMES = Object.keys(DISCOVERY_SETS);

// Checks beyond `node --test`. A check runs when a changed file is under one of `paths`, or when
// a changed file is reachable from one of `roots` (only directly when `shallow`).
// `worker: true` checks run against one local Worker, started once. `quick: true` checks take well
// under a second, so --direct runs them too.
export const CHECKS = [
  { id: "add-model", quick: true, run: [["node", "scripts/add-model.mjs", "--check"]],
    roots: ["scripts/add-model.mjs"], paths: pinFiles() },
  { id: "sync-cli-shared", quick: true, run: [["node", "scripts/sync-cli-shared.mjs", "--check"]],
    roots: ["scripts/sync-cli-shared.mjs"], shallow: true, paths: ["packages/tooldrawer/"] },
  { id: "package-tests", run: [["npm", "test", "--prefix", "packages/tooldrawer"]],
    roots: ["scripts/sync-cli-shared.mjs"], shallow: true, paths: ["packages/tooldrawer/"] },
  { id: "discovery", run: DISCOVERY_SET_NAMES.map(set => ["node", "tests/discovery-bench.mjs", "--check", "--quiet", "--set", set]),
    roots: ["tests/discovery-bench.mjs"], paths: DISCOVERY_SET_NAMES.map(set => `tests/${set}/`) },
  { id: "search-model", quick: true, run: [["node", "scripts/build-search-model.mjs", "--check"]],
    roots: ["scripts/build-search-model.mjs"], paths: [...DISCOVERY_SET_NAMES.map(set => `tests/${set}/`), "src/tools/search-terms.js"] },
  { id: "metrics-smoke", run: [["node", "tests/metrics-smoke.mjs"]], roots: ["tests/metrics-smoke.mjs"] },
  { id: "scale-current", run: [["node", "scripts/scale-regression.mjs", "--scales", "current", "--only", "navigation,search,mcp,bundles"]],
    roots: ["scripts/scale-regression.mjs"], paths: ["scripts/scale-regression/", "tests/fixtures/scale-catalog.mjs"] },
  { id: "wrangler-dry-run", run: [["npm", "run", "check:worker"]],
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

export function walk(node, visit) {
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
  // "../src/ui/sfx.js?test=1" loads a fresh copy of that file.
  if (/^\.\.?\//.test(ref ?? "")) ref = ref.replace(/[?#].*$/, "");
  if (!ref || /[\s*?<>|"'`\\{}]/.test(ref) || /^[a-z][a-z0-9+.-]*:/i.test(ref) || ref.startsWith("/") || ref.startsWith("#")) return null;
  const fromDir = posix.dirname(from);
  const relative = ref.startsWith("./") || ref.startsWith("../");
  if (isImport && !relative) return null; // a package, not a repo file
  const candidates = relative ? [posix.join(fromDir, ref)] : (ref.includes("/") || /\.[A-Za-z0-9]+$/.test(ref) || index.files.has(ref))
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

// A folder named outside a test is often a list of places, not something the file reads: gate
// paths, templates, the archive for another host (scripts/fleet/plan.mjs). Following those would
// select half the suite for a one-line change. So a whole top-level folder ("tests/", "src/") does
// not count there.
const onlyLists = (file, dir) => !isUnitTest(file) && (!dir.includes("/") || file === "scripts/fleet/plan.mjs");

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
        else if (hit?.dir) dirEdges.push([f, hit.dir, onlyLists(f, hit.dir)]);
      }
    }
  }
  for (const [output, inputs] of Object.entries(GENERATED)) for (const i of inputs) out(output).add(i);
  const reverse = new Map();
  for (const [from, tos] of edges) for (const to of tos) (reverse.get(to) ?? reverse.set(to, new Set()).get(to)).add(from);
  return { files: index.files, edges, dirEdges, reverse };
}

// Who depends on `file`, including through directory references. Works for deleted files too.
function dependents(graph, file, lists) {
  const out = new Set(graph.reverse.get(file) ?? []);
  for (const [from, dir, listOnly] of graph.dirEdges) if (file.startsWith(dir + "/") && (lists || !listOnly)) out.add(from);
  return out;
}

// Everything that depends on any changed file. Map: file -> {changed, via, hops} (the hop it came from).
// `lists: true` also follows folders that a file only lists, for callers that must not miss a reader.
export function affected(graph, changed, { lists = false } = {}) {
  const seen = new Map(changed.map(f => [f, { changed: f, via: null, hops: 0 }]));
  const queue = [...changed];
  while (queue.length) {
    const f = queue.shift();
    const why = seen.get(f);
    // A test is an end point. Another test that names it does not run its code.
    if (why.hops && isUnitTest(f)) continue;
    for (const d of dependents(graph, f, lists)) {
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

// Decide what to run. Returns { mode, reasons, tests: [{file, why, hops}], checks: [{id, why}], build,
// uncovered, browser }. `browser` lists the tools whose panel the change reaches. `stale` says why the
// UI build on disk is old whatever changed (staleBuild).
export function plan({ changed, graph, unitTests, all = false, direct = false, stale = null, checks = CHECKS }) {
  const reasons = [];
  const tests = new Map();
  const chosen = new Map();
  let mode = "selected";
  const triggers = changed.filter(f => FULL_TRIGGERS.includes(f));
  if (all) { mode = "all"; reasons.push("--all: every unit test and every mapped check"); }
  else if (direct) { mode = "direct"; reasons.push("--direct: only tests that name a changed file themselves, and the checks that take under a second"); }
  else if (triggers.length) { mode = "full-tests"; reasons.push(`${triggers.join(", ")} changed: the map cannot judge this, running every unit test`); }

  const hit = affected(graph, changed);
  const everything = mode === "all" || mode === "full-tests";
  if (everything) for (const t of unitTests) tests.set(t, { why: mode === "all" ? "--all" : "full fallback", hops: 0 });
  for (const [f, { changed: from, via, hops }] of hit) {
    if (tests.has(f) || !(unitTests.includes(f) || (direct && isPackageTest(f) && graph.files.has(f))) || (direct && hops > 1)) continue;
    tests.set(f, { why: hops === 0 ? "changed" : via ? `${from} via ${via}` : `imports or reads ${from}`, hops });
  }
  if (!direct) for (const t of ALWAYS_TESTS) if (!tests.has(t)) tests.set(t, { why: "always run", hops: Infinity });

  for (const c of checks) {
    if (all) { chosen.set(c.id, "--all"); continue; }
    if (direct && !c.quick) continue;
    const byPath = changed.find(f => (c.paths ?? []).some(p => p.endsWith("/") ? f.startsWith(p) : f === p));
    if (byPath) { chosen.set(c.id, `${byPath} is in its paths`); continue; }
    for (const root of c.roots ?? []) {
      if (c.shallow) {
        const named = directRefs(graph, root);
        const f = changed.find(x => named.has(x));
        if (f) { chosen.set(c.id, `${root} names ${f}`); break; }
      } else if (hit.has(root)) {
        const why = hit.get(root);
        chosen.set(c.id, why.hops === 0 ? `${root} changed` : `${root} depends on ${why.changed}`);
        break;
      }
    }
  }

  const generated = Object.keys(GENERATED).filter(g => hit.has(g));
  const nearest = generated.sort((a, b) => hit.get(a).hops - hit.get(b).hops)[0];
  const old = nearest ? `${hit.get(nearest).changed} feeds ${nearest}` : stale;
  // --direct builds only for a test that would read the old build.
  const readsBuild = direct && old && affected(graph, Object.keys(GENERATED));
  const build = everything ? { needed: true, why: mode === "all" ? "--all" : "full fallback" }
    : !old ? { needed: false, why: "no change reaches the UI build" }
    : readsBuild && ![...tests.keys()].some(t => readsBuild.has(t)) ? { needed: false, why: "no selected test reads the UI build" }
    : { needed: true, why: old };

  // A style or template change reaches the page without passing through a panel module.
  const panels = Object.keys(PANELS).filter(id => hit.has(PANELS[id]));
  const browser = hit.has("src/worker/html.generated.js") ? (panels.length ? panels : Object.keys(PANELS)) : [];

  // A changed file nothing selected depends on. Docs-only or untested code shows up here.
  const covering = new Set([...tests.keys()].filter(t => !ALWAYS_TESTS.includes(t) || changed.includes(t)));
  const checkRoots = checks.filter(c => chosen.has(c.id));
  const uncovered = everything ? [] : changed.filter(f => {
    const a = affected(graph, [f]);
    if ([...covering].some(t => a.has(t))) return false;
    return !checkRoots.some(c => (c.paths ?? []).some(p => p.endsWith("/") ? f.startsWith(p) : f === p)
      || (c.roots ?? []).some(r => c.shallow ? directRefs(graph, r).has(f) : a.has(r)));
  });

  return {
    mode, reasons,
    // Nearest first: the tests that name the change head the list.
    tests: [...tests].map(([file, { why, hops }]) => ({ file, why, hops })).sort((a, b) => a.hops - b.hops || a.file.localeCompare(b.file)),
    checks: checks.filter(c => chosen.has(c.id)).map(c => ({ id: c.id, why: chosen.get(c.id) })),
    build, uncovered, browser,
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
  const reach = affected(graph, files.filter(under), { lists: true });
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

// A mistake in how the command was called: the message is enough, a stack would bury it.
class UsageError extends Error {}

const git = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const lines = s => s.split("\n").map(x => x.trim()).filter(Boolean);

export function repoFiles() {
  return [...new Set([...lines(git("ls-files")), ...lines(git("ls-files", "--others", "--exclude-standard"))])]
    .filter(f => existsSync(path.join(ROOT, f)));
}

// A clone of the public repository has main and no dev.
const BASE_REFS = ["origin/dev", "dev", "origin/main", "main"];

export function changedFiles(baseRef) {
  let base = null, against = null;
  for (const ref of baseRef ? [baseRef] : BASE_REFS) {
    try { base = git("merge-base", "HEAD", ref); against = ref; break; } catch {}
  }
  // Without this, a mistyped ref would check the working tree alone and call the branch passed.
  if (baseRef && !base) throw new UsageError(`--base ${baseRef}: no commit in this repository has that name or shares history with HEAD.`);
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

// Git ignores the UI build, so a pull or a branch switch leaves the old one behind. Says which file is
// newer than it, or null. A build that is only made again costs seconds, so file times are enough here.
export function staleBuild(graph, time = f => statSync(path.join(ROOT, f), { throwIfNoEntry: false })?.mtimeMs) {
  const built = time("src/worker/html.generated.js");
  if (!built) return "there is no UI build yet";
  const inputs = new Set(Object.keys(GENERATED));
  for (const f of inputs) {
    for (const to of graph.edges.get(f) ?? []) inputs.add(to);
    for (const [from, dir, listOnly] of graph.dirEdges) if (from === f && !listOnly) for (const to of graph.files) if (to.startsWith(dir + "/")) inputs.add(to);
  }
  const newer = [...inputs].find(f => !(f in GENERATED) && time(f) > built);
  return newer ? `${newer} is newer than the UI build` : null;
}

// ---- Running -------------------------------------------------------------------------------

// With --json, stdout carries only the JSON summary; child output goes to stderr.
let childStdio = "inherit";
// NODE_TEST_CONTEXT is how node marks a test process; a runner started inside one would skip its files.
const runStep = (cmd, args, { cwd = ROOT, stdio = childStdio } = {}) =>
  spawnSync(cmd, args, { cwd, stdio, env: { ...process.env, NODE_TEST_CONTEXT: undefined } }).status === 0;

// Run unit test files in one node process. Returns { ok, ms, failed: [file], skipped: [{ file, name, why }] }.
export function runUnitTests(files, { cwd, stdio, concurrency } = {}) {
  const started = Date.now();
  // One report per run: this file's own test calls this from inside check:fast.
  const dir = mkdtempSync(path.join(tmpdir(), "check-fast-")), out = path.join(dir, "results.json");
  try {
    const concurrencyArgs = files.length > 1 || concurrency != null ? testConcurrencyArgs({ concurrency }) : [];
    const ok = runStep(process.execPath, [...TEST_FLAGS, ...concurrencyArgs, "--import=" + new URL("test-end.mjs", import.meta.url),
      "--test-global-setup=" + path.join(ROOT, "scripts/test-temp.mjs"),
      "--test-reporter=" + path.join(ROOT, "scripts/test-reporter.mjs"), "--test-reporter-destination=stdout",
      "--test-reporter=" + path.join(ROOT, "scripts/test-results.mjs"), "--test-reporter-destination=" + out,
      ...files.map(f => path.resolve(ROOT, f))], { cwd, stdio });
    const { files: outcomes = {}, skipped = [] } = existsSync(out) ? JSON.parse(readFileSync(out, "utf8") || "{}") : {};
    // A file with no outcome never ran, for example because it is gone. node says nothing about it.
    const silent = files.map(f => inRepo(path.resolve(ROOT, f))).filter(f => !outcomes[f]);
    const failed = [...Object.keys(outcomes).filter(f => outcomes[f] === "fail"), ...silent];
    return { ok: ok && !failed.length, ms: Date.now() - started, skipped, failed };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const DISCOVERY_COALESCE_FLAGS = new Set(["--check", "--quiet", "--verbose", "--scores", "--no-scores"]);

// Collapse per-set discovery commands into one process after sealPlan() has filtered out sealed sets.
export function coalesceRun(run) {
  if (!Array.isArray(run) || run.length <= 1) return run;
  const first = run[0];
  if (!Array.isArray(first) || first.length < 4 || first[0] !== "node" || first[1] !== "tests/discovery-bench.mjs" || first.at(-2) !== "--set") {
    return run;
  }
  const flags = first.slice(2, -2);
  if (flags.some(f => !DISCOVERY_COALESCE_FLAGS.has(f))) return run;
  const sets = [];
  const seen = new Set();
  for (const args of run) {
    if (!Array.isArray(args) || args.length !== first.length || args[0] !== "node" || args[1] !== "tests/discovery-bench.mjs" || args.at(-2) !== "--set") {
      return run;
    }
    for (let i = 0; i < flags.length; i++) if (args[i + 2] !== flags[i]) return run;
    const set = args.at(-1);
    if (typeof set !== "string" || !set.trim() || set !== set.trim() || set.startsWith("-") || set.includes(",") || seen.has(set)) return run;
    seen.add(set);
    sets.push(set);
  }
  return [["node", "tests/discovery-bench.mjs", ...flags, "--set", sets.join(",")]];
}

export async function execute(p, { log = console.log, quiet = false, run = runStep } = {}) {
  childStdio = quiet ? ["ignore", 2, 2] : "inherit";
  const steps = [];
  const record = (name, ok, ms) => { steps.push({ name, ok, ms }); log(`${ok ? "✔" : "✖"} ${name} (${(ms / 1000).toFixed(1)}s)`); };
  const timed = async (name, fn) => {
    const t = Date.now(), ok = await fn();
    await yieldNow(); // A step blocks this process, so a signal sent meanwhile is handled only now.
    record(name, ok, Date.now() - t);
  };

  if (p.build.needed) await timed("build:ui", () => run("npm", ["run", "build:ui"]));

  const skipped = [];
  const files = p.tests.map(t => t.file);
  // Tests that time code against tight limits come last, with nothing beside them.
  for (const [group, cwd, concurrency] of [[files.filter(f => !isPackageTest(f) && !runsAlone(f)), ROOT],
    [files.filter(isPackageTest), path.join(ROOT, PACKAGE)], [files.filter(runsAlone), ROOT, 1]]) {
    if (!group.length) continue;
    const r = runUnitTests(group, { cwd, concurrency });
    skipped.push(...r.skipped);
    for (const name of new Set([...group, ...r.failed])) steps.push({ name, ok: !r.failed.includes(name), ms: null });
    // The run failed but no file is blamed: say so. Never let that pass as green.
    if (!r.ok && !r.failed.length) steps.push({ name: "unit-tests (the run failed, but its report names no test)", ok: false, ms: r.ms });
    log(`${r.ok ? "✔" : "✖"} ${group.length} unit test files (${(r.ms / 1000).toFixed(1)}s)${r.failed.length ? ": failed " + r.failed.join(", ") : ""}`);
    steps.push({ name: "unit-tests", ok: r.ok, ms: r.ms, summary: true });
  }

  const byId = new Map(CHECKS.map(c => [c.id, c]));
  // A sealed plan (sealPlan) carries the commands it kept.
  const chosen = p.checks.map(c => byId.get(c.id) && { ...byId.get(c.id), ...(c.run && { run: c.run }) });
  const local = chosen.filter(c => c && !c.worker);
  const remote = chosen.filter(c => c?.worker);
  for (const c of local) {
    if (c.id === "package-tests") {
      if (!existsSync(path.join(ROOT, "packages/tooldrawer/node_modules"))) {
        log("✖ package-tests: packages/tooldrawer has no node_modules. Run npm ci --prefix packages/tooldrawer");
        steps.push({ name: c.id, ok: false, ms: 0 });
        continue;
      }
      const bounded = c.run.length === 1 && c.run[0].length === 4 && c.run[0][0] === "npm" && c.run[0][1] === "test"
        && c.run[0][2] === "--prefix" && c.run[0][3] === "packages/tooldrawer"
        ? npmTestInvocation(path.join(ROOT, PACKAGE)) : null;
      if (bounded) {
        await timed(c.id, () => run(bounded.cmd, bounded.args, { cwd: bounded.cwd }));
        continue;
      }
    }
    await timed(c.id, () => coalesceRun(c.run).every(([cmd, ...args]) => run(cmd, args)));
  }
  if (remote.length) {
    const t = Date.now();
    try {
      await withLocalWorker(OUT_DIR + "/worker", async ({ base, ready }) => {
        await ready();
        // Same probe as npm run check: the Worker runtime builds both telemetry requests.
        await timed("worker-delivery", async () => {
          const r = await fetch(base + "/__test_delivery").catch(() => null);
          return !!r?.ok && await r.text() === "ok";
        });
        for (const c of remote) await timed(c.id, () => c.run.every(([cmd, ...args]) => run(cmd, args.map(a => a === "$BASE" ? base : a))));
      });
    } catch (err) {
      log("✖ local Worker: " + err.message);
      for (const c of remote) if (!steps.some(s => s.name === c.id)) steps.push({ name: c.id, ok: false, ms: Date.now() - t });
    }
  }
  return { steps, skipped };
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

function printPlan(p, changed, info, { every }) {
  const log = console.log;
  log(`check:fast — ${changed.length} changed file(s)${info.against ? ` against ${info.against} (${info.base.slice(0, 9)})` : ""}`);
  for (const f of changed) log(`  ${f}${existsSync(path.join(ROOT, f)) ? "" : "  (not on disk: deleted, or a typo)"}`);
  for (const r of p.reasons) log("Note: " + r);
  log(`Scan: ${info.scanned} file(s) scanned, ${info.cached} from cache`);
  log(`Build UI first: ${p.build.needed ? "yes" : "no"} (${p.build.why})`);
  log(`Unit tests (${p.tests.length}):`);
  const shown = every ? p.tests : p.tests.slice(0, 12);
  for (const t of shown) log(`  ${t.file}  ← ${t.why}`);
  if (shown.length < p.tests.length) log(`  … and ${p.tests.length - shown.length} more (--dry-run lists them)`);
  log(`Checks (${p.checks.length}):`);
  for (const c of p.checks) log(`  ${c.id}  ← ${c.why}`);
  if (p.sealed) log(`Sealed (${SEALED_ENV}): skipped ${p.sealed.tests} unit test file(s) and ${p.sealed.commands} check command(s) that read a held-out guard set. The loop:fix runner runs them after you stop.`);
}

// What this run did not prove. Printed last, because the end of the output is what gets read.
export function gaps(p, skipped = []) {
  const out = [];
  if (p.uncovered.length) out.push(p.mode === "direct"
    ? `No test names ${p.uncovered.join(", ")}. Run again without --direct.`
    : `No unit test or check covers ${p.uncovered.join(", ")}. Verify another way.`);
  if (skipped.length) out.push(`${skipped.length} skipped test(s), which is not a pass. The test output above says why.`);
  if (p.browser.length) out.push("No browser ran. To see this change work: " + (p.browser.length === Object.keys(PANELS).length
    ? "npm run qa:required" : `QA_PORT=<free port> npm run qa -- --grep "${p.browser.map(id => "@" + id).join("|")}"`));
  if (p.mode === "direct") out.push("Next: `npm run check:fast` for everything this change reaches.");
  else if (p.mode === "selected") out.push("This is the fast loop. Run `npm run check` before handoff.");
  return out;
}

export function parseArgs(argv) {
  const opts = { dryRun: false, all: false, direct: false, json: false, files: null, base: null, scores: true };
  const value = (name, v) => { if (!v || v.startsWith("--")) throw new UsageError(`${name} needs a value.\n\n${USAGE}`); return v; };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--all") opts.all = true;
    else if (a === "--direct") opts.direct = true;
    else if (a === "--json") opts.json = true;
    else if (a === "--no-scores") opts.scores = false;
    else if (a === "--files") opts.files = value(a, argv[++i]);
    else if (a.startsWith("--files=")) opts.files = value("--files", a.slice(8));
    else if (a === "--base") opts.base = value(a, argv[++i]);
    else if (a.startsWith("--base=")) opts.base = value("--base", a.slice(7));
    else throw new UsageError(`Unknown option ${a}\n\n${USAGE}`);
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
  const p = sealPlan(plan({ changed: info.files, graph, unitTests, all: opts.all, direct: opts.direct, stale: staleBuild(graph) }), sealedFrom(),
    { graph, files, source: f => readFileSync(path.join(ROOT, f), "utf8") });
  if (!opts.files && !info.base) p.reasons.push(`no ${BASE_REFS.join(", ")} ref found: only working-tree changes are mapped`);
  if (!info.files.length) p.reasons.push(info.against ? `nothing changed against ${info.against}` : "no changed files");
  const summary = { changed: info.files, base: info.base, against: info.against, ...p };
  if (opts.json && opts.dryRun) { console.log(JSON.stringify(summary, null, 2)); return; }
  if (!opts.json) printPlan(p, info.files, { ...info, scanned, cached }, { every: opts.dryRun });
  if (opts.dryRun) { if (!opts.json) for (const line of gaps(p)) console.log(line); return; }

  const { steps, skipped } = await execute(p, { log: opts.json ? m => console.error(m) : console.log, quiet: opts.json });
  const duration = Date.now() - started;
  const counted = steps.filter(s => !s.summary);
  const failed = counted.filter(s => !s.ok).map(s => s.name);
  let scoreFile = null;
  if (opts.scores) scoreFile = writeGateScores("check-fast", runScores(steps, duration)).files[0] ?? null;
  if (opts.json) console.log(JSON.stringify({ ...summary, steps, failed, skipped, duration_ms: duration, scores: scoreFile }, null, 2));
  else {
    console.log("");
    for (const line of gaps(p, skipped)) console.log(line);
    console.log(`check:fast ${failed.length ? "FAILED" : counted.length ? "passed" : "ran nothing"}: ${counted.length - failed.length}/${counted.length} steps in ${(duration / 1000).toFixed(1)}s` +
      (scoreFile ? ` — scores in ${path.relative(ROOT, scoreFile)}` : ""));
    if (failed.length) console.log("Failed: " + failed.join(", "));
  }
  process.exitCode = failed.length ? 1 : 0;
}

if (isMain(import.meta)) {
  guardArgs("check:fast", USAGE);
  main().catch(err => { console.error(err instanceof UsageError ? err.message : err.stack || String(err)); process.exit(2); });
}
