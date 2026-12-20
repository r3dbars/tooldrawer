// What a ToolDrawer checkout would serve, without deploying it. Used by the production proof.
//
//   node scripts/proof/served-expected.mjs <checkout> <origin> <release sha> <bodies dir>
//
// Imports <checkout>/src/worker/index.js (run `npm run build:ui` in the checkout first), gives it the
// production [vars] from the checkout's wrangler.toml plus the switches scripts/release.mjs turns on,
// and routes each request the way Cloudflare does: a path matching [assets] run_worker_first goes to
// the Worker, any other path naming a file in public/ is that file, everything else goes to the
// Worker. It replays every route /health lists, the versioned bundles, every chunk, every text file
// in public/, the MCP tools/list and resources/read calls, and every same-origin text path those
// bodies link to. Prints JSON with each request and the SHA-256 of its normalized body (lib/served.mjs)
// and writes each text body to <bodies dir>/<index>. Outbound fetches are stubbed: nothing leaves.
import { readFileSync, readdirSync, statSync, mkdirSync, writeFileSync } from "node:fs";
import { join, extname } from "node:path";
import { pathToFileURL } from "node:url";
import { sha256, normalize, linkedPaths } from "./lib/served.mjs";

const [checkout, origin, release, bodiesDir] = process.argv.slice(2);
if (!checkout || !origin || !/^[0-9a-f]{40}$/.test(release || "") || !bodiesDir) {
  console.error("Usage: node scripts/proof/served-expected.mjs <checkout> <origin> <40-hex release sha> <bodies dir>");
  process.exit(2);
}
const MAX_REQUESTS = 900;

const wranglerToml = readFileSync(join(checkout, "wrangler.toml"), "utf8");
function productionVars() {
  const vars = {};
  let inVars = false;
  for (const line of wranglerToml.split("\n")) {
    if (/^\s*\[/.test(line)) inVars = /^\s*\[vars\]\s*$/.test(line);
    const m = inVars && line.match(/^\s*([A-Z_]+)\s*=\s*"([^"]*)"/);
    if (m) vars[m[1]] = m[2];
  }
  return { ...vars, RELEASE_SHA: release, MCP_METRICS: "on", MCP_POSTHOG: "on", APP_METRICS: "on" };
}

const TEXT = new Set([".js", ".css", ".html", ".svg", ".json", ".txt", ".webmanifest", ".md", ".xml"]);
const publicDir = join(checkout, "public");
function publicTextFiles(dir = publicDir, base = "") {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const rel = base + "/" + e.name;
    if (e.isDirectory()) out.push(...publicTextFiles(join(dir, e.name), rel));
    else if (TEXT.has(extname(e.name)) && !e.name.startsWith("_")) out.push(rel);
  }
  return out.sort();
}
function publicFile(path) {
  const file = join(publicDir, decodeURIComponent(path));
  return file.startsWith(publicDir + "/") && statSync(file, { throwIfNoEntry: false })?.isFile() ? readFileSync(file) : null;
}
const ASSETS = {
  async fetch(req) {
    const bytes = publicFile(new URL(typeof req === "string" ? req : req.url).pathname);
    return bytes ? new Response(bytes) : new Response("Not found", { status: 404 });
  },
};
const workerFirst = (wranglerToml.match(/run_worker_first\s*=\s*\[([^\]]*)\]/)?.[1] || "").match(/"[^"]*"/g)?.map(s => s.slice(1, -1)) || [];
const runsWorkerFirst = path => workerFirst.some(p => p.endsWith("*") ? path.startsWith(p.slice(0, -1)) : path === p);

globalThis.fetch = async () => new Response("{}", { status: 200 });

const generated = await import(pathToFileURL(join(checkout, "src/worker/html.generated.js")).href);
const { default: worker } = await import(pathToFileURL(join(checkout, "src/worker/index.js")).href);
const env = { ...productionVars(), ASSETS, MCP_USAGE: { writeDataPoint() {} } };

async function call(req) {
  const path = req.path.split("?")[0];
  const asset = req.method === "GET" && !runsWorkerFirst(path) ? publicFile(path) : null;
  if (asset) return { status: 200, bytes: asset };
  const init = { method: req.method, headers: { "X-ToolDrawer-Probe": "smoke", ...(req.body ? { "content-type": "application/json" } : {}) } };
  if (req.body) init.body = req.body;
  const pending = [];
  const res = await worker.fetch(new Request(origin + req.path, init), env, { waitUntil: p => pending.push(p), passThroughOnException() {} });
  const bytes = Buffer.from(await res.arrayBuffer());
  await Promise.allSettled(pending);
  return { status: res.status, bytes };
}

const rpc = (id, method, params = {}) => JSON.stringify({ jsonrpc: "2.0", id, method, params });

const queue = [];
const seen = new Set();
const add = (key, req) => { if (!seen.has(key) && seen.size < MAX_REQUESTS) { seen.add(key); queue.push({ key, ...req }); } };
const health = JSON.parse((await call({ method: "GET", path: "/health" })).bytes);
for (const p of health.routes) if (p !== "/mcp" && p !== "/mcp/claude") add("GET " + p, { method: "GET", path: p });
for (const [p, v] of [["/tools.js", "JS"], ["/tools.css", "CSS"], ["/guides.js", "GUIDE"], ["/home.js", "HOME"], ["/home.css", "HOME"]])
  add("GET " + p + "?v=", { method: "GET", path: p + "?v=" + generated[v + "_VERSION"] });
for (const p of Object.keys(generated.CHUNKS).sort()) add("GET " + p, { method: "GET", path: p });
for (const p of publicTextFiles()) add("GET " + p, { method: "GET", path: p });

const tools = {};
for (const path of ["/mcp", "/mcp/claude"]) {
  const req = { method: "POST", path, body: rpc(1, "tools/list") };
  add("POST " + path + " tools/list", req);
  const list = JSON.parse((await call(req)).bytes).result.tools;
  tools[path] = list.map(t => ({ name: t.name, description: t.description }));
  const uris = [...new Set(list.map(t => t._meta?.ui?.resourceUri || t._meta?.["openai/outputTemplate"]).filter(Boolean))].sort();
  for (const uri of uris) add("POST " + path + " resources/read " + uri, { method: "POST", path, body: rpc(2, "resources/read", { uri }) });
}

mkdirSync(bodiesDir, { recursive: true });
const requests = [];
let status = null;
for (let i = 0; i < queue.length; i++) {
  const r = queue[i];
  const res = await call(r);
  const n = normalize(res.bytes);
  const text = res.bytes.toString("utf8");
  const row = { ...r, status: res.status, bytes: res.bytes.length, sha256: sha256(n.bytes), raw_sha256: sha256(res.bytes), normalized: n.changed };
  if (!text.includes("\uFFFD")) { row.file = String(i); writeFileSync(join(bodiesDir, String(i)), n.bytes); }
  requests.push(row);
  if (r.path === "/api/status") status = JSON.parse(text);
  if (res.status !== 200) continue;
  // Follow what a page, script or MCP resource links to, up to the request cap (reported below).
  if (r.method === "GET") for (const p of linkedPaths(res.bytes, r.path)) add("GET " + p, { method: "GET", path: p });
  const html = r.method === "POST" ? JSON.parse(text).result?.contents?.[0]?.text : null;
  if (typeof html === "string") for (const p of linkedPaths(Buffer.from(html), "/")) add("GET " + p, { method: "GET", path: p });
}

// Exit once stdout has drained: the imported Worker may hold timers open, and exiting early would
// cut a piped result short.
process.stdout.write(JSON.stringify({
  checkout, origin, release, app_build: generated.APP_BUILD, version: health.version,
  capped: seen.size >= MAX_REQUESTS, tools, status, requests,
}) + "\n", () => process.exit(0));
