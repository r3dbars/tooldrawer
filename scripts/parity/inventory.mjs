// Which tool runs on which surface, read from the code that defines each surface. Nothing here is
// typed by hand: a tool that gains a surface shows up in the matrix, and tests/parity.test.mjs
// fails until PARITY_CASES (scripts/parity/cases.mjs) proves the surfaces agree.
//
//   web        a live catalog tool with a standalone page (src/worker/catalog.js, path)
//   panel      a tool the hosted /mcp lists, opened in the embedded chat panel
//   directory  a tool the directory endpoint lists, opened in that edition's own focused build
//              (the directory edition: a separate single-file UI with fewer tools)
//   cli        a command in the tooldrawer package (packages/tooldrawer/src/catalog.mjs)
//   local-mcp  a tool the package's stdio server registers (packages/tooldrawer/src/mcp-server.mjs)
//
// A package tool belongs to the web tool whose LOCAL_CLI_EXAMPLES command runs it
// (src/connectors.js): extract runs `tooldrawer ocr`, voice runs `tooldrawer speak`. A package
// tool with no web counterpart keeps its own id (convert-image, image-info).
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { TOOLS_CATALOG } from "../../src/worker/catalog.js";
import { LOCAL_CLI_EXAMPLES } from "../../src/connectors.js";
import { LOCAL_TOOLS } from "../../packages/tooldrawer/src/catalog.mjs";
import { ENDPOINTS } from "../bench/mcp-perf-server.mjs";
import { listedCall } from "../../src/tools/call-modes.js";
import { directoryIds, hostedMcpOmits } from "../../src/edition.js";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
export const SURFACES = Object.freeze(["web", "panel", "directory", "cli", "local-mcp"]);
// The hosted MCP editions the Worker serves (its /api/status `mcp_editions`), each a surface of
// its own: the edition's path, the UI build its resource carries. An edition missing here fails
// tests/parity.test.mjs, so a new hosted edition needs a surface before `npm run check` passes.
export const EDITION_SURFACES = Object.freeze({ [ENDPOINTS[0]]: "panel", [ENDPOINTS[1]]: "directory" });

// The tool names the package's stdio server registers, read from its source.
export function localMcpNames(source = readFileSync(ROOT + "packages/tooldrawer/src/mcp-server.mjs", "utf8")) {
  return [...source.matchAll(/server\.registerTool\(\s*"([a-z_]+)"/g)].map(m => m[1]);
}

// The Worker in memory, for the hosted surfaces. It needs the UI build
// (src/worker/html.generated.js), which `npm run check` makes before the unit tests.
async function workerFetch(path, body) {
  const { default: worker } = await import("../../src/worker/index.js");
  return worker.fetch(new Request("https://tooldrawer.app" + path, body ? {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify(body),
  } : {}), { ASSETS: { fetch: async () => new Response("Not Found", { status: 404 }) } }, { waitUntil() {}, passThroughOnException() {} });
}

// The hosted MCP editions the Worker reports serving: [{ path, tools }], or null without the UI build.
export async function hostedEditions() {
  if (!existsSync(ROOT + "src/worker/html.generated.js")) return null;
  return (await (await workerFetch("/api/status")).json()).mcp_editions;
}

// Hosted tool names on one edition, from the real Worker's `tools/list`.
export async function hostedToolNames(path = "/mcp") {
  if (!existsSync(ROOT + "src/worker/html.generated.js")) return null;
  const res = await workerFetch(path, { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
  return (await res.json()).result.tools.map(t => t.name);
}

// { surface: [tool names] } for every hosted edition, or null without the UI build.
export async function hostedSurfaces() {
  const editions = await hostedEditions();
  if (!editions) return null;
  const out = {};
  for (const { path } of editions) out[EDITION_SURFACES[path] ?? "unknown:" + path] = await hostedToolNames(path);
  return out;
}

// web id -> package CLI name, from the local command each web tool advertises.
export function cliForWebTool(examples = LOCAL_CLI_EXAMPLES) {
  const out = {};
  for (const [id, cmd] of Object.entries(examples)) {
    const name = /\btooldrawer\s+([a-z-]+)/.exec(cmd)?.[1];
    if (name) out[id] = name;
  }
  return out;
}

// [{ tool, surfaces: { web?: path, panel?: mcp name, directory?: mcp name, cli?: command, "local-mcp"?: tool name } }]
// `hosted` is { panel: names, directory: names } from hostedSurfaces(); a bare array is the /mcp list.
export function surfaceMatrix({ catalog = TOOLS_CATALOG, hosted, local = LOCAL_TOOLS, mcpNames = localMcpNames(), examples = LOCAL_CLI_EXAMPLES } = {}) {
  const rows = new Map();
  const row = id => rows.get(id) ?? rows.set(id, { tool: id, surfaces: {} }).get(id);
  const live = catalog.filter(t => t.status === "live");
  for (const t of live) if (t.path) row(t.id).surfaces.web = t.path;
  // Without the hosted lists (no UI build), the catalog's own MCP names stand in for /mcp and the
  // directory list (src/edition.js); the agent discovery and directory tests
  // check those against the real endpoints.
  const lists = Array.isArray(hosted) ? { panel: hosted } : hosted ?? {};
  const panel = new Set(lists.panel ?? live.filter(t => !hostedMcpOmits.includes(t.id)).map(t => listedCall(t)?.name).filter(Boolean));
  const directory = new Set(lists.directory ?? live.filter(t => directoryIds.includes(t.id)).map(t => listedCall(t)?.name));
  for (const t of live) {
    const call = listedCall(t);
    if (!call) continue;
    if (panel.has(call.name)) row(t.id).surfaces.panel = call.name;
    // A shared call can offer fewer modes in the directory edition.
    if (directory.has(call.name) && (!call.args.mode || directoryIds.includes(t.id)))
      row(t.id).surfaces.directory = call.name;
  }
  const webOf = Object.fromEntries(Object.entries(cliForWebTool(examples)).map(([web, cli]) => [cli, web]));
  const registered = new Set(mcpNames);
  for (const t of local) {
    const r = row(webOf[t.cliName] ?? t.id);
    r.surfaces.cli = t.cliName;
    if (registered.has(t.mcpName)) r.surfaces["local-mcp"] = t.mcpName;
  }
  return [...rows.values()].sort((a, b) => a.tool.localeCompare(b.tool));
}

export const surfacesOf = row => SURFACES.filter(s => s in row.surfaces);
// Tools on two or more surfaces: each needs a parity case.
export const multiSurface = matrix => matrix.filter(r => surfacesOf(r).length >= 2);

// What keeps the parity cases from covering the matrix: a multi-surface tool with no case, a
// case whose surfaces differ from the tool's, or a case for a tool on fewer than two surfaces.
export function parityGaps(matrix, cases) {
  const gaps = [];
  for (const row of matrix) {
    const have = surfacesOf(row), c = cases[row.tool];
    if (have.length < 2) { if (c) gaps.push(`${row.tool}: has a parity case but runs only on ${have.join(", ") || "no surface"}`); continue; }
    if (!c) { gaps.push(`${row.tool}: runs on ${have.join(", ")} with no parity case in scripts/parity/cases.mjs`); continue; }
    const want = SURFACES.filter(s => c.surfaces.includes(s));
    if (want.join() !== have.join()) gaps.push(`${row.tool}: runs on ${have.join(", ")} but its parity case covers ${want.join(", ")}`);
  }
  for (const tool of Object.keys(cases)) if (!matrix.some(r => r.tool === tool)) gaps.push(`${tool}: parity case for a tool no surface has`);
  return gaps;
}
