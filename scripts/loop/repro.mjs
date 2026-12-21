// Turn findings into a reproduction plan: the best matching QA flows with the exact commands, the
// fleet command when the cohort needs another OS or a real GPU, and the manual checks no
// automated flow can stand in for (physical phones, signed-in chat clients, other browsers).
//
//   node scripts/loop/repro.mjs <findings.json> [--json] [--port 9116] [--top 3] [--listing flows.json]
//
// findings.json is `{findings: [...]}` or an array, each checked with validateFinding. Without
// --listing the flows come from `npm run qa -- --list --json` (needs `npm run build:ui`).
// Each match lists what it covers and what it does not; a dimension no flow covers is reported,
// never assumed. See docs/agent-loop.md.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { validateFinding } from "./contracts.mjs";
import { suites, playwrightArgs } from "../fleet/plan.mjs";

// device_class labels to the emulated viewport classes flows carry.
const VIEWPORT = { iphone: "phone", android: "phone", ipad: "tablet", computer: "desktop" };
// Platforms the fleet can run on (trusted macOS or Linux hosts over SSH).
const FLEET_OS = { mac: "darwin", linux: "linux" };
const NODE_OS = { darwin: "mac", linux: "linux", win32: "windows" };
const FAIL_METRIC = /fail|error|timeout|block|abort|crash|stall/;
const FLEET_ORDER = ["quick", "audio", "gpu", "hosts", "stress", "sweep"];
// Signed-in client targets `npm run verify:connectors` records (docs/host-acceptance.md).
const CLIENTS = { claude: "claude", chatgpt: "chatgpt", grok: "grokbot" };

// host_app label → { host: simulated host name, client target, where it runs }.
// Unknown hosts (cursor, vscode, codex, t3, other) get host: null.
export function hostInfo(hostApp, platform) {
  if (!hostApp || hostApp === "browser") return null;
  const [family, kind = null] = hostApp.split("_");
  const host = ["claude", "chatgpt", "grok"].includes(family) ? family : null;
  const os = kind || (platform === "ios" ? "ios" : platform === "android" ? "android" : null);
  const target = os === "ios" ? "iphone" : os === "android" ? null
    : kind === "desktop" || (!kind && ["mac", "windows"].includes(platform)) ? (platform === "windows" ? "windows" : "mac") : "web";
  return { host, client: CLIENTS[host] || null, target, phone: os === "ios" || os === "android", os };
}

// Which fleet suites would run this flow, following plan.mjs's file patterns and greps.
export function fleetSuites(flow) {
  const path = "tests/qa/" + flow.file;
  const full = [path, ...flow.title_path, ...flow.tags.map(t => "@" + t)].join(" ");
  return FLEET_ORDER.filter(name => suites[name]).filter(name => {
    const args = playwrightArgs({ suite: name, workers: 1, headed: false });
    const g = args.indexOf("--grep");
    const files = args.slice(3, g < 0 ? undefined : g);
    if (!files.some(f => new RegExp(f).test(path))) return false;
    return g < 0 || new RegExp(args[g + 1]).test(full);
  });
}

function wanted(finding, tools) {
  const c = finding.cohort || {};
  const r = finding.repro || {};
  const toolKey = c.tool && (tools.get(c.tool) || c.tool);
  const pathTool = r.url_path && tools.get("path:" + r.url_path.replace(/\/+$/, ""));
  return {
    tool: toolKey || pathTool || null,
    surface: c.surface || (r.url_path ? "web" : null),
    host: hostInfo(c.host_app || r.host_app, c.platform),
    hostApp: c.host_app || r.host_app || null,
    viewport: c.device_class ? VIEWPORT[c.device_class] || null : null,
    deviceClass: c.device_class || null,
    profile: r.device_profile || null,
    backend: c.backend || null,
    browser: c.browser || null,
    platform: c.platform || null,
    gpu: c.gpu_vendor || null,
    flow: r.qa_flow || null,
    failing: FAIL_METRIC.test(finding.metric) || !!c.err_code,
  };
}

// Score one flow against what the finding asks for. Returns null when the flow contradicts a
// hard requirement (another tool, surface, host, backend or a flow the finding named).
export function matchFlow(flow, w) {
  const matched = [], unmatched = [];
  let score = 0;
  if (w.flow) {
    const hit = flow.flow === w.flow || flow.flow.startsWith(w.flow + ":") || flow.tags.includes(w.flow) || flow.id === w.flow;
    if (!hit) return null;
    matched.push("qa_flow"); score += 8;
  }
  if (w.tool) {
    if (!flow.tools.includes(w.tool)) return null;
    matched.push("tool"); score += 4 + (flow.tools.length === 1 ? 1 : 0);
  }
  if (w.surface) {
    if (!flow.surfaces.includes(w.surface)) return null;
    matched.push("surface"); score += 2;
  }
  if (w.host) {
    if (w.host.host && flow.hosts.includes(w.host.host)) { matched.push("host_app (simulated)"); score += 3; }
    else if (w.host.host && flow.hosts.length) return null;
    else unmatched.push("host_app");
    if (!w.surface && flow.surfaces.includes("panel")) score += 1;
  }
  if (w.backend && !["wasm", "webgpu"].includes(w.backend)) unmatched.push("backend");
  else if (w.backend) {
    if (!flow.backends.includes(w.backend)) return null;
    matched.push("backend"); score += w.backend === "webgpu" ? 3 : 0;
  }
  if (w.viewport || w.profile) {
    const profile = w.profile && flow.profiles.includes(w.profile);
    const viewport = w.viewport && flow.devices.includes(w.viewport);
    if (profile || viewport) { matched.push("device (emulated)"); score += (profile ? 2 : 0) + (viewport ? 1 : 0); }
    else if (flow.devices.length) return null;
    else unmatched.push("device");
  }
  if (w.browser) {
    if (flow.browsers.includes(w.browser)) matched.push("browser");
    else unmatched.push("browser");
  }
  if (w.failing && flow.tags.some(t => ["error", "retry", "stall", "restricted"].includes(t))) { matched.push("failure path"); score += 1; }
  if (flow.skipped_unless) score -= 2;
  return { score, matched, unmatched };
}

const sub = (cmd, port) => port ? cmd.replaceAll("{port}", String(port)) : cmd;

// Build a plan for one finding against a listing (`npm run qa -- --list --json`).
export function planFinding(finding, listing, { tools = new Map(), top = 3, port, localOs = NODE_OS[process.platform] || "other" } = {}) {
  validateFinding(finding);
  if (finding.metric.startsWith("discovery_miss.")) return discoveryPlan(finding);
  const w = wanted(finding, tools);
  const manual = [];
  const notCovered = [];

  // What the harness cannot be: it is desktop Chrome with emulated viewports, simulated hosts.
  if (w.browser && !listing.harness?.browser?.includes(w.browser))
    notCovered.push(`browser=${w.browser}: the QA harness runs Chrome only`);
  if (w.platform === "ios" || w.deviceClass === "iphone" || w.deviceClass === "ipad" || w.browser === "safari")
    manual.push({ needs: "physical-iphone", why: "iOS Safari and WebKit behavior; emulated viewports run Chrome", doc: "docs/device-qa.md" });
  if (w.platform === "android" || w.deviceClass === "android")
    manual.push({ needs: "physical-android", why: "Android Chrome on a real phone; emulated viewports run desktop Chrome", doc: "docs/device-qa.md" });
  if (w.host && !w.host.host) {
    // Not a known chat host: cursor, vscode, codex, t3, other.
    manual.push({ needs: "signed-in-host", host_app: w.hostApp, why: `no simulated ${w.hostApp} host in browser QA`, doc: "docs/host-acceptance.md" });
    notCovered.push(`host_app=${w.hostApp}: no simulated host`);
  } else if (w.host) {
    const step = { needs: "signed-in-host", host_app: w.hostApp, why: "simulated hosts do not prove the signed-in client's policy or rendering", doc: "docs/host-acceptance.md" };
    if (w.host.client && w.host.target) step.command = `npm run verify:connectors -- ${w.host.client} ${w.host.target}`;
    if (w.host.phone) step.device = w.host.os === "ios" ? "physical-iphone" : "physical-android";
    manual.push(step);
  }
  if (w.backend && !["wasm", "webgpu"].includes(w.backend))
    notCovered.push(`backend=${w.backend}: no QA flow forces this backend`);

  const ranked = [];
  for (const flow of listing.flows) {
    const m = matchFlow(flow, w);
    if (m) ranked.push({ flow, ...m });
  }
  const long = f => f.duration?.class === "long" ? 1 : 0;
  ranked.sort((a, b) => b.score - a.score || long(a.flow) - long(b.flow) ||
    (a.flow.duration?.ms ?? 0) - (b.flow.duration?.ms ?? 0) || a.flow.file.localeCompare(b.flow.file) || a.flow.line - b.flow.line);
  const picks = ranked.slice(0, top);
  if (w.tool && !listing.flows.some(f => f.tools.includes(w.tool))) notCovered.push(`tool=${w.tool}: no QA flow is tagged for this tool`);
  else if (!picks.length) notCovered.push("no QA flow matches this cohort");

  // A cohort on another OS or a real GPU needs the fleet; Windows has no fleet worker.
  let fleet = null;
  const otherOs = w.platform && FLEET_OS[w.platform] && w.platform !== localOs;
  const gpu = w.backend === "webgpu" || (w.gpu && w.gpu !== "none");
  if (w.platform === "windows") manual.push({ needs: "windows-machine", why: "fleet workers are macOS or Linux", doc: "docs/qa-fleet.md" });
  if (picks.length && (otherOs || gpu)) {
    const suite = gpu ? "gpu" : FLEET_ORDER.find(s => picks.some(p => fleetSuites(p.flow).includes(s)));
    const host = `{${w.platform && FLEET_OS[w.platform] ? w.platform : "gpu"}${w.gpu && w.gpu !== "none" ? "-" + w.gpu : ""}-host}`;
    if (suite && (suite !== "gpu" || picks.some(p => p.flow.backends.includes("webgpu"))))
      fleet = { command: `npm run qa:fleet -- ${suite} ${host}`, suite, why: [otherOs && `platform=${w.platform}`, gpu && "hardware GPU"].filter(Boolean).join(", "), doc: "docs/qa-fleet.md" };
    else notCovered.push(`fleet: no fleet suite runs the matching flows${gpu ? " on a GPU" : ""}`);
  }
  if (gpu && !picks.some(p => p.flow.backends.includes("webgpu"))) notCovered.push("backend=webgpu: no matching flow runs on WebGPU");

  const local = picks.map(p => ({
    id: p.flow.id, flow: p.flow.flow, file: p.flow.file, line: p.flow.line, title: p.flow.title,
    score: p.score, covers: p.matched, missing: p.unmatched, needs: p.flow.needs,
    duration: p.flow.duration, command: sub(p.flow.command, port),
  }));
  const partial = local.some(l => l.missing.length) || manual.length || notCovered.length || fleet;
  const status = !local.length ? (manual.length || fleet ? "manual" : "none") : partial ? "partial" : "local";
  return {
    finding: finding.id, metric: finding.metric, severity: finding.severity, direction: finding.direction,
    cohort: finding.cohort, status, local, fleet, manual, not_covered: notCovered,
    ...(local.length && !port && { port_note: "Replace {port} with a free QA_PORT" }),
  };
}

// Field discovery misses have no QA flow: the discovery benchmark is the local check. Its queries are
// synthetic, so it covers the search, never the exact field phrasing.
export const DISCOVERY_COMMAND = "npm run bench:discovery -- --check --verbose";
function discoveryPlan(finding) {
  const category = finding.metric.slice("discovery_miss.".length);
  return {
    finding: finding.id, metric: finding.metric, severity: finding.severity, direction: finding.direction,
    cohort: finding.cohort, status: "partial",
    local: [{ id: "discovery-bench", flow: "discovery", file: "tests/discovery-bench.mjs", line: 1, title: "Discovery benchmark",
      score: 0, covers: ["discovery_miss"], missing: ["field phrasing"], needs: [], duration: { class: "short" }, command: DISCOVERY_COMMAND }],
    fleet: null, manual: [],
    not_covered: [`field queries in ${category}: add synthetic queries for this category to tests/queries or tests/holdout`],
  };
}

const SEVERITY = { high: 0, medium: 1, low: 2 };
export function plan(findings, listing, opts) {
  return findings
    .map(f => planFinding(f, listing, opts))
    .sort((a, b) => SEVERITY[a.severity] - SEVERITY[b.severity] || a.finding.localeCompare(b.finding));
}

export function format(plans) {
  const lines = [];
  for (const p of plans) {
    const cohort = Object.entries(p.cohort).map(([k, v]) => `${k}=${v}`).join(" ");
    lines.push(`${p.severity.toUpperCase()} ${p.finding}: ${p.metric} ${p.direction} [${cohort}] — ${p.status}`);
    for (const l of p.local) {
      lines.push(`  run  ${l.command}`);
      lines.push(`       covers ${l.covers.join(", ") || "nothing specific"}${l.missing.length ? "; not covered: " + l.missing.join(", ") : ""}` +
        (l.needs.length ? `; needs ${l.needs.join(", ")}` : ""));
    }
    if (p.fleet) lines.push(`  fleet ${p.fleet.command}   (${p.fleet.why}; ${p.fleet.doc})`);
    for (const m of p.manual)
      lines.push(`  not reproducible locally: needs ${m.needs}${m.host_app ? " " + m.host_app : ""}${m.device ? " on " + m.device : ""} — ${m.why}${m.command ? "; " + m.command : ""} (${m.doc})`);
    for (const n of p.not_covered) lines.push(`  gap  ${n}`);
    if (!p.local.length && !p.manual.length && !p.fleet) lines.push("  no automated or manual reproduction known");
    lines.push("");
  }
  return lines.join("\n");
}

export function readFindings(file) {
  const data = JSON.parse(readFileSync(file, "utf8"));
  const list = Array.isArray(data) ? data : data.findings;
  if (!Array.isArray(list)) throw Error("Expected {findings: [...]} or an array");
  return list.map(validateFinding);
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { json: { type: "boolean" }, port: { type: "string" }, top: { type: "string", default: "3" }, listing: { type: "string" } },
  });
  if (positionals.length !== 1) throw Error("Usage: node scripts/loop/repro.mjs <findings.json> [--json] [--port N] [--top N] [--listing flows.json]");
  const port = values.port == null ? undefined : Number(values.port);
  if (port !== undefined && !(Number.isInteger(port) && port >= 1024 && port <= 65535)) throw Error("--port must be 1024–65535");
  const top = Number(values.top);
  if (!(Number.isInteger(top) && top >= 1 && top <= 20)) throw Error("--top must be 1–20");
  const findings = readFindings(positionals[0]);
  const { buildListing, toolIndex } = await import("../qa/flows.mjs");
  const listing = values.listing ? JSON.parse(readFileSync(values.listing, "utf8")) : await buildListing();
  const plans = plan(findings, listing, { tools: await toolIndex(), top, port });
  process.stdout.write(values.json ? JSON.stringify({ plans }, null, 2) + "\n" : format(plans));
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  main().catch(e => { console.error(e.message); process.exit(1); });
