#!/usr/bin/env node
// First-load bytes of each site page: the HTML plus every stylesheet, script and module preload
// it names, and the static imports of those scripts, as the Worker serves them. Gzip level 9 of
// each body, summed, so the number is the same on every run of one build. Dynamic imports (a
// tool's model code, loaded after the first click) are not counted.
//
// The Worker runs in-process, as scripts/bench/mcp-perf-server.mjs does: run `npm run build:ui`
// first, so src/worker/html.generated.js matches the source.
//
//   node scripts/loop/page-bytes.mjs [--pages voice,transcribe,home] [--json] [--no-scores]
//
// Scores (docs/agent-loop.md): check "page-bytes", tool = the page's tool id (null for home),
// metrics first_load_gzip_bytes, html_gzip_bytes, js_gzip_bytes, css_gzip_bytes (bytes, lower)
// and requests (count, lower).
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { appendScores, score } from "./contracts.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
export const ORIGIN = "https://tooldrawer.app";
export const DEFAULT_PAGES = ["home", "voice", "transcribe", "cutout"];

const attr = (tag, name) => new RegExp(`\\s${name}=(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag)?.slice(1).find(v => v != null);

// Same-origin assets a page loads before anyone clicks: stylesheets, scripts with src and
// module preloads. Inline scripts are part of the HTML already.
export function pageAssets(html, base = ORIGIN + "/") {
  const out = [];
  for (const [tag] of html.matchAll(/<(?:link|script)\b[^>]*>/gi)) {
    const isLink = /^<link/i.test(tag);
    const rel = isLink ? (attr(tag, "rel") || "").toLowerCase().split(/\s+/) : [];
    const href = isLink ? (rel.includes("stylesheet") || rel.includes("modulepreload") ? attr(tag, "href") : null) : attr(tag, "src");
    if (!href) continue;
    const url = new URL(href, base);
    if (url.origin !== new URL(base).origin) continue;
    out.push({ url: url.href, kind: rel.includes("stylesheet") ? "css" : "js" });
  }
  return out;
}

// Static imports of a minified or plain module: `from"./x.js"`, `import"./x.js"`. Not import().
export function staticImports(js, base) {
  const out = [];
  for (const m of js.matchAll(/\b(?:from|import)\s*(["'])(\.{1,2}\/[^"'\s]+?\.m?js)\1/g)) out.push(new URL(m[2], base).href);
  return out;
}

export const gzipBytes = body => gzipSync(typeof body === "string" ? Buffer.from(body) : body, { level: 9 }).length;

// Fetch a page and its first-load assets through `fetcher(url) -> {status, body}`.
export async function measurePage(path, fetcher) {
  const page = await fetcher(ORIGIN + path);
  if (page.status !== 200) throw Error(`${path} answered ${page.status}`);
  const totals = { html: gzipBytes(page.body), js: 0, css: 0, requests: 1 };
  const seen = new Set();
  const queue = pageAssets(page.body, ORIGIN + path);
  while (queue.length) {
    const asset = queue.shift();
    const key = asset.url.replace(/\?.*$/, "");
    if (seen.has(key)) continue;
    seen.add(key);
    const res = await fetcher(asset.url);
    if (res.status !== 200) throw Error(`${path}: an asset answered ${res.status}`);
    totals[asset.kind] += gzipBytes(res.body);
    totals.requests++;
    if (asset.kind === "js") for (const url of staticImports(res.body, asset.url)) queue.push({ url, kind: "js" });
  }
  return { ...totals, total: totals.html + totals.js + totals.css };
}

export function pageScores(measured, opts = {}) {
  const out = [];
  for (const [page, m] of Object.entries(measured)) {
    const tool = page === "home" ? null : page;
    const add = (metric, value, unit) => out.push(score({ check: "page-bytes", tool, metric, value, unit, better: "lower", ...opts }));
    add("first_load_gzip_bytes", m.total, "bytes");
    add("html_gzip_bytes", m.html, "bytes");
    add("js_gzip_bytes", m.js, "bytes");
    add("css_gzip_bytes", m.css, "bytes");
    add("requests", m.requests, "count");
  }
  return out;
}

// The [assets] binding in wrangler.toml: files under public/, as Cloudflare serves them.
export function assetsBinding(dir = ROOT + "public") {
  const fileFor = url => {
    const path = decodeURIComponent(new URL(url).pathname);
    const file = join(dir, path);
    return file.startsWith(dir + "/") && existsSync(file) && statSync(file).isFile() ? file : null;
  };
  return { fileFor, fetch: async request => {
    const file = fileFor(typeof request === "string" ? request : request.url);
    return file ? new Response(readFileSync(file), { status: 200 }) : new Response("Not found", { status: 404 });
  } };
}

// The Worker with its ASSETS binding. A path the Worker does not route is a static file, as on
// Cloudflare, where public/ is served before the Worker except for run_worker_first paths.
export async function workerFetcher({ root = ROOT } = {}) {
  if (!existsSync(root + "src/worker/html.generated.js")) throw Error("Run `npm run build:ui` first.");
  const worker = (await import(pathToFileURL(root + "src/worker/index.js").href)).default;
  const ctx = { waitUntil() {}, passThroughOnException() {} };
  const ASSETS = assetsBinding(root + "public");
  return async url => {
    let res = await worker.fetch(new Request(url), { ASSETS }, ctx);
    if (res.status === 404 && ASSETS.fileFor(url)) res = await ASSETS.fetch(new Request(url));
    return { status: res.status, body: await res.text() };
  };
}

async function main() {
  const { values } = parseArgs({ options: { pages: { type: "string" }, json: { type: "boolean" }, "no-scores": { type: "boolean" } } });
  const pages = values.pages ? values.pages.split(",").map(s => s.trim()).filter(Boolean) : DEFAULT_PAGES;
  for (const p of pages) if (!/^[a-z0-9-]+$/.test(p)) throw Error("Invalid page id " + JSON.stringify(p));
  const fetcher = await workerFetcher();
  const measured = {};
  for (const p of pages) measured[p] = await measurePage(p === "home" ? "/" : "/" + p, fetcher);
  if (values.json) console.log(JSON.stringify(measured, null, 2));
  else for (const [p, m] of Object.entries(measured))
    console.log(`${p.padEnd(14)} first load ${String(m.total).padStart(8)} B gzip  (html ${m.html}, js ${m.js}, css ${m.css}, ${m.requests} requests)`);
  if (!values["no-scores"]) console.log("Scores: " + appendScores(pageScores(measured)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(`page-bytes failed: ${error.message}`); process.exitCode = 1; });
}
