// A machine-readable listing of every browser QA flow, for agents that turn a field finding into
// a reproduction command. `npm run qa -- --list --json` prints it.
//
// Every tag is derived from what the specs already declare: Playwright tags (`@voice`, `@mobile`),
// static annotations, the spec path and, for simulated chat hosts, the host named in the title.
// Nothing here is a hand-kept list of flows, so a new spec appears without an edit.
// The few env flags that decide whether a spec registers its tests at all are in GATES; a unit test
// checks that every spec file on disk appears in the listing, so a new gate cannot hide a spec.
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const LIST_TIMEOUT_MS = 60_000;

// Playwright CLI flags that consume the next argv token when written without `=`.
const VALUE_FLAGS = new Set([
  "--add-reporter", "--browser", "-c", "--config", "-g", "--grep", "-G", "--grep-invert",
  "--global-timeout", "-j", "--workers", "--last-failed-file", "--max-failures", "--output",
  "--project", "--repeat-each", "--reporter", "--retries", "--run-agents", "--shard",
  "--test-list", "--test-list-invert", "--timeout", "--trace", "--tsconfig", "--ui-host",
  "--ui-port", "--update-source-method",
]);
const OPTIONAL_VALUE_FLAGS = new Set(["--debug", "--only-changed", "--shuffle", "-u", "--update-snapshots"]);
// Flags whose semantics depend on the full test-file set or override the Playwright config,
// so gated passes must not narrow to a subset of default-config spec files.
const FULL_SCAN_FLAGS = new Set(["-c", "--config", "--shard", "--only-changed", "--last-failed"]);

// Whether Playwright argv contains a positional test-file filter (vs option flags and their values).
export function hasExplicitFileArg(args) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") return i + 1 < args.length;
    if (!a.startsWith("-")) return true;
    if (a.includes("=")) continue;
    if (VALUE_FLAGS.has(a)) { i++; continue; }
    if (OPTIONAL_VALUE_FLAGS.has(a) && i + 1 < args.length && !args[i + 1].startsWith("-")) return true;
  }
  return false;
}

// Whether gated Playwright listing passes can safely narrow to spec files mentioning a gate.
export function canNarrowGatePasses(args) {
  if (hasExplicitFileArg(args)) return false;
  for (const a of args) {
    if (a === "--") break;
    if (a.startsWith("-c") && a.length > 2) return false;
    const eq = a.indexOf("=");
    const flag = eq === -1 ? a : a.slice(0, eq);
    if (FULL_SCAN_FLAGS.has(flag)) return false;
  }
  return true;
}

export const ROOT = fileURLToPath(new URL("../../", import.meta.url));
export const CONFIG = "tests/qa/playwright.config.mjs";
export const PORT = "{port}";
export const LISTING_VERSION = 1;

// Env flags that decide whether a spec registers some tests. `value` is used to list them;
// `show` is what the printed command asks for.
export const GATES = [
  { name: "QA_DESIGN", value: "1", show: "1" },
  { name: "QA_WEBGPU", value: "1", show: "1" },
  { name: "QA_TEXT_FILE", value: "listing-only.txt", show: "{text_file}" },
  // `npm run parity` writes a run folder with plan.json and inputs; without one the spec lists every case.
  { name: "PARITY_DIR", value: "listing-only", show: "{parity_dir}" },
];

// Specs the default config ignores (its testIgnore) because they run under their own config,
// such as the opt-in tool latency pass. They are not listed as flows.
export const OWN_CONFIG = {
  "e2e-delivery.spec.mjs": "tests/qa/e2e-delivery.config.mjs",
  "perf/tool-latency.spec.mjs": "tests/qa/perf/latency.config.mjs",
};

// Harness defaults. A spec can select a different browser.
export const HARNESS = {
  browser: "chrome",
  default_viewport: "390x844 touch",
  emulated: true,
  worker: "loopback",
  physical_devices: false,
  signed_in_hosts: false,
};

const PANEL_TAGS = new Set(["embedded", "connectors", "host-output", "mcp", "compact", "widget", "connector-fuzz", "first-result", "directory-acceptance"]);
const LONG_TAGS = new Set(["lab", "e2e", "webgpu", "connectors", "corpus"]);
const DEVICE_TAGS = { desktop: "desktop", mobile: "phone", iphone: "phone", android: "phone", touch: "phone", tablet: "tablet" };
const PROFILE_TAGS = ["iphone", "android", "tablet", "desktop", "mobile"];
// Simulated hosts as the specs name them in titles. Only read for panel flows.
const HOST_NAMES = [["claude", /\bClaude\b/], ["chatgpt", /\bChatGPT\b/], ["grok", /\bGrok\b/]];

export const flowLabel = file => file.replace(/\.spec\.mjs$/, "").replace(/\//g, ":");

// Tool ids and MCP tool names from the registry. Loaded lazily: the registry pulls in UI modules.
export async function toolIndex() {
  const { TOOL_REGISTRY } = await import("../../src/tools/registry.js");
  return toolIndexFrom(TOOL_REGISTRY);
}
export function toolIndexFrom(registry) {
  const map = new Map();
  for (const t of registry) {
    map.set(t.id, t.id);
    if (t.mcpToolName) map.set(t.mcpToolName, t.id);
    if (t.path) map.set("path:" + t.path, t.id);
  }
  return map;
}

function visit(group, titles, out) {
  const path = group.title && !group.title.endsWith(".spec.mjs") ? [...titles, group.title] : titles;
  for (const spec of group.specs || []) out.push({ spec, titles: path });
  for (const sub of group.suites || []) visit(sub, path, out);
}

// Every spec in a Playwright JSON report, with the describe titles above it.
export function specsIn(report) {
  const out = [];
  for (const suite of report.suites || []) visit(suite, [], out);
  return out;
}

// Shell-quote one argument.
const sh = s => /^[A-Za-z0-9_./:@={}-]+$/.test(s) ? s : "'" + s.replace(/'/g, "'\\''") + "'";
const escapeRegex = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Playwright greps " <file> <describe> <describe tags> ... <title> <tags>" (empty root and project
// titles first). Anchor the whole path and allow tags after each part, so a nested copy of a title
// or a title that extends another never matches.
export const grepFor = flow =>
  "^ *" + escapeRegex(flow.file) + flow.title_path.map(t => " " + escapeRegex(t) + "( @\\S+)*").join("") + "$";

export function command(flow, { port = PORT, all = false } = {}) {
  const env = Object.entries(flow.env).map(([k, v]) => k + "=" + v);
  const target = "tests/qa/" + flow.file + (all ? "" : ":" + flow.line);
  const grep = !all && flow.shared_line ? ["--grep", grepFor(flow)] : [];
  return [...env, "QA_PORT=" + port, "npm", "run", "qa", "--", target, ...grep].map(sh).join(" ");
}

// Registry tool ids a flow covers: from its tags (tool ids or MCP names) and its spec file name.
// Score records also pass the describe titles above the test: one that is exactly a tool id counts.
export function toolsFor(tags, label, tools, titles = []) {
  const stem = label.split(":").pop();
  const found = new Set();
  for (const t of tags) if (tools.has(t)) found.add(tools.get(t));
  for (const t of titles) if (tools.has(t)) found.add(tools.get(t));
  if (tools.has(stem)) found.add(tools.get(stem));
  return found;
}

// Keep the scheduled matrix and the required browser gate on the same tag rules.
export function specLabels(spec, tools) {
  const tags = [...new Set((spec.tags || []).map(t => t.replace(/^@/, "").toLowerCase()))].sort();
  const label = flowLabel(spec.file);
  const toolSet = toolsFor(tags, label, tools);
  const panel = tags.some(t => PANEL_TAGS.has(t));
  const surfaces = new Set();
  if (panel) surfaces.add("panel");
  if (tags.includes("mcp")) surfaces.add("mcp");
  if (!panel || tags.includes("site")) surfaces.add("web");
  return { tags, label, toolSet, surfaces };
}

// Derive one flow per test from a Playwright `--list --reporter=json` report.
//   tools      registry tool ids found in tags, MCP names or the spec file name
//   surfaces   telemetry surfaces: web, panel, mcp (@mcp flows call tools/call on the local server)
//   hosts      simulated chat hosts the title names (panel flows only); never a signed-in client
//   backends   webgpu for @webgpu flows (hardware GPU and QA_WEBGPU=1); wasm otherwise, because the
//              harness launches Chrome without GPU flags
//   devices    emulated viewport classes from tags; empty means the config default unless the spec overrides it
//   env        env the flow needs to register or to run (from GATES and "Set X=1" skip reasons)
export function flowsFromReport(report, { tools = new Map(), env = {}, durations = new Map() } = {}) {
  const flows = [];
  for (const { spec, titles } of specsIn(report)) {
    const { tags, label, toolSet, surfaces } = specLabels(spec, tools);
    const title = [...titles, spec.title].join(" ");
    const hosts = surfaces.has("panel") ? HOST_NAMES.filter(([, re]) => re.test(title)).map(([h]) => h) : [];
    const webgpu = tags.includes("webgpu");
    const devices = [...new Set(tags.filter(t => DEVICE_TAGS[t]).map(t => DEVICE_TAGS[t]))].sort();
    for (const test of spec.tests || []) {
      // browsers.config.mjs runs the same untagged spec in two different engines.
      const browser = ["webkit", "firefox"].includes(test.projectId) ? test.projectId : HARNESS.browser;
      const flowEnv = { ...env };
      const skips = [];
      for (const a of test.annotations || []) {
        if (a.type !== "skip" && a.type !== "fixme") continue;
        const m = /\b([A-Z][A-Z0-9_]{2,})=(\S+)/.exec(a.description || "");
        if (m) flowEnv[m[1]] = m[2];
        else skips.push(a.description || a.type);
      }
      if (webgpu) flowEnv.QA_WEBGPU = "1";
      const needs = [];
      if (webgpu) needs.push("hardware-gpu", "graphical-session");
      if (skips.length) needs.push("manual-skip");
      const last = durations.get(spec.id);
      const flow = {
        id: spec.id + (test.projectId ? ":" + test.projectId : ""),
        flow: label,
        file: spec.file,
        line: spec.line,
        title: spec.title,
        title_path: [...titles, spec.title],
        tags,
        tools: [...toolSet].sort(),
        surfaces: [...surfaces].sort(),
        hosts,
        hosts_simulated: true,
        backends: webgpu ? ["webgpu"] : ["wasm"],
        browsers: [tags.includes("webkit") ? "webkit" : browser],
        devices,
        profiles: PROFILE_TAGS.filter(p => tags.includes(p)),
        emulated: true,
        needs_signed_in_host: false,
        needs_physical_device: false,
        needs,
        env: flowEnv,
        duration: last != null
          ? { ms: last, class: last > 60_000 ? "long" : "short", source: "last-run" }
          : { ms: null, class: label.startsWith("stress:") || label.startsWith("perf:") || tags.some(t => LONG_TAGS.has(t)) ? "long" : "short", source: "estimate" },
        ...(skips.length && { skipped_unless: skips }),
      };
      flows.push(flow);
    }
  }
  return flows;
}

// Median duration of passed results per spec id, from earlier local runs under dist/qa*.
export function lastDurations(root = ROOT) {
  const out = new Map();
  const dist = join(root, "dist");
  if (!existsSync(dist)) return out;
  const samples = new Map();
  for (const dir of readdirSync(dist).filter(d => /^qa(-\d+)?$/.test(d))) {
    const file = join(dist, dir, "results.json");
    if (!existsSync(file)) continue;
    let report;
    try { report = JSON.parse(readFileSync(file, "utf8")); } catch { continue; }
    for (const { spec } of specsIn(report))
      for (const t of spec.tests || [])
        for (const r of t.results || [])
          if (r.status === "passed" && Number.isFinite(r.duration)) {
            if (!samples.has(spec.id)) samples.set(spec.id, []);
            samples.get(spec.id).push(r.duration);
          }
  }
  for (const [id, list] of samples) out.set(id, list.sort((a, b) => a - b)[Math.floor(list.length / 2)]);
  return out;
}

function execFileClosedStdin(cmd, args, options) {
  return new Promise((resolve, reject) => {
    const child = execFile(cmd, args, options, (err, stdout, stderr) => {
      if (err) {
        err.stdout = stdout;
        err.stderr = stderr;
        reject(err);
      } else {
        resolve({ stdout, stderr });
      }
    });
    // Close stdin immediately (matching execFileSync stdio: ["ignore", ...]) so nothing blocks reading stdin.
    child.stdin?.end();
  });
}

async function listReport(args, env, { signal, timeoutMs = LIST_TIMEOUT_MS } = {}) {
  const cli = join(ROOT, "node_modules/@playwright/test/cli.js");
  let out;
  try {
    ({ stdout: out } = await execFileClosedStdin(process.execPath, [cli, "test", "--config=" + CONFIG, ...args, "--list", "--reporter=json"], {
      cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, ...env }, signal, timeout: timeoutMs, killSignal: "SIGKILL",
    }));
  } catch (e) {
    if (e.code === "ABORT_ERR" || (e.killed && e.signal === "SIGKILL")) {
      throw Error(`Playwright listing timed out or was aborted after ${timeoutMs} ms`);
    }
    // Playwright exits 1 when a spec cannot load, but still prints the JSON report that says why.
    // Without that report, the original error is the best clue.
    if (!String(e.stdout || "").trimStart().startsWith("{")) throw e;
    out = e.stdout;
  }
  return parseListReport(out);
}

// The --list JSON report, or an error that names the first spec that could not load.
export function parseListReport(out) {
  let report;
  try { report = JSON.parse(out); } catch { throw Error("Playwright printed no JSON listing"); }
  if (report.errors?.length) {
    const first = String(report.errors[0].message || "").split("\n")[0];
    throw Error("Playwright could not list the QA specs: " + first + (/\.generated\.js|dist\//.test(first) ? " (run npm run build:ui first)" : ""));
  }
  return report;
}

// Merge the default listing with one listing per gate. A test that only appears with a gate
// set needs that gate. Flows keep the default listing's order; gated flows follow.
export function mergeListings(base, gated) {
  const seen = new Map(base.map(f => [f.id, f]));
  const flows = [...base];
  for (const { gate, flows: extra } of gated)
    for (const f of extra) {
      if (seen.has(f.id)) continue;
      f.env = { [gate.name]: gate.show, ...f.env };
      seen.set(f.id, f);
      flows.push(f);
    }
  // Loop-generated tests share a line; their command then adds an exact --grep.
  const byLine = new Map();
  for (const f of flows) byLine.set(f.file + ":" + f.line, (byLine.get(f.file + ":" + f.line) || 0) + 1);
  for (const f of flows) {
    f.shared_line = byLine.get(f.file + ":" + f.line) > 1;
    f.command = command(f);
  }
  return flows;
}

export async function buildListing(args = [], { gates = GATES } = {}) {
  const tools = await toolIndex();
  const durations = lastDurations();
  const clean = Object.fromEntries(gates.map(g => [g.name, ""]));
  const narrow = canNarrowGatePasses(args);
  // Exclude OWN_CONFIG specs ignored by the default Playwright config so targeted passes never pass an ignored file.
  const activeSpecs = narrow ? specFiles().filter(f => !Object.hasOwn(OWN_CONFIG, f)) : [];
  const specSources = narrow ? new Map(activeSpecs.map(f => [f, readFileSync(join(ROOT, "tests/qa", f), "utf8")])) : null;
  const helperSources = narrow ? qaHelperFiles().map(f => readFileSync(join(ROOT, "tests/qa", f), "utf8")) : null;
  const ac = new AbortController();
  const basePromise = listReport(args, clean, { signal: ac.signal })
    .then(r => flowsFromReport(r, { tools, durations }));
  const gatedPromises = gates.map(async gate => {
    const env = { ...clean, [gate.name]: gate.value };
    // Fall back to full caller args when explicit files/shards/custom configs are used or any QA helper mentions this gate.
    if (!narrow || helperSources.some(src => src.includes(gate.name))) {
      return { gate, flows: flowsFromReport(await listReport(args, env, { signal: ac.signal }), { tools, durations }) };
    }
    const matching = activeSpecs.filter(f => specSources.get(f).includes(gate.name));
    if (matching.length === 0) return { gate, flows: [] };
    // Narrowed gate passes may match 0 tests under a caller's --grep; --pass-with-no-tests prevents a false "No tests found" error while still surfacing load/syntax errors.
    const passEmpty = args.includes("--pass-with-no-tests") ? [] : ["--pass-with-no-tests"];
    const gateArgs = [...passEmpty, ...matching.map(f => escapeRegex("tests/qa/" + f) + "$"), ...args];
    return { gate, flows: flowsFromReport(await listReport(gateArgs, env, { signal: ac.signal }), { tools, durations }) };
  });
  const pending = [basePromise, ...gatedPromises];
  let base, gated;
  try {
    [base, ...gated] = await Promise.all(pending);
  } catch (err) {
    ac.abort();
    await Promise.allSettled(pending);
    throw err;
  }
  const flows = mergeListings(base, gated);
  return {
    v: LISTING_VERSION,
    config: CONFIG,
    port_placeholder: PORT,
    harness: HARNESS,
    gates: gates.map(g => g.name),
    count: flows.length,
    files: [...new Set(flows.map(f => f.file))].sort(),
    flows,
  };
}

// Non-spec JS/MJS/CJS helper files under tests/qa, relative to it.
function qaHelperFiles(dir = join(ROOT, "tests/qa"), prefix = "") {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) out.push(...qaHelperFiles(join(dir, e.name), prefix + e.name + "/"));
    else if (/\.(?:m|c)?js$/.test(e.name) && !e.name.endsWith(".spec.mjs")) out.push(prefix + e.name);
  }
  return out.sort();
}

// Every *.spec.mjs under tests/qa, relative to it.
export function specFiles(dir = join(ROOT, "tests/qa"), prefix = "") {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) out.push(...specFiles(join(dir, e.name), prefix + e.name + "/"));
    else if (e.name.endsWith(".spec.mjs")) out.push(prefix + e.name);
  }
  return out.sort();
}
