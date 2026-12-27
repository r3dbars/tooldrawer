// Usage: node scripts/flux-preview.mjs [--port 60948] [--site-port 60949] [--hugging-face | --packed]
// Use npm run dev:flux to start both processes. Keep the same
// preview port and browser profile to reuse the existing verified OPFS files.
// By default read only the local Hugging Face cache. --hugging-face instead
// lets the browser request missing blocks directly from Hugging Face on
// Generate. This exposes standard HTTP metadata and can transfer 16 GB.
// No POSTs are forwarded. Stop the preview with Ctrl+C.
// --packed serves losslessly packed blocks from the local cache only.
import { withPackedReader } from "../scripts/flux-packed-worker.mjs";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { newQaRun } from "../src/telemetry/qa-run.js";
import { isMain, readArgs, refuse } from "./args.mjs";
import { cachedPart, directWorker, modelPart } from "./flux-delivery.mjs";

const host = "127.0.0.1";
const asset = name => readFileSync(new URL("../public/flux/" + name, import.meta.url), "utf8");

// Relay GETs to one local Wrangler instance. Don't forward request bodies,
// cookies, auth headers or the browser's referrer. Never follow redirects.
function relay(req, res, sitePort, run) {
  const upstream = request({
    host, port: sitePort, path: req.url,
    headers: {
      host: req.headers.host, accept: req.headers.accept || "*/*", "accept-encoding": "identity",
      "x-tooldrawer-flux": "local", "x-tooldrawer-probe": "audit", "x-tooldrawer-qa-run": run,
    },
  }, reply => {
    const headers = { ...reply.headers };
    for (const key of ["connection", "keep-alive", "transfer-encoding", "upgrade", "set-cookie"])
      delete headers[key];
    res.writeHead(reply.statusCode, headers);
    reply.on("error", () => res.destroy());
    reply.pipe(res);
  });
  upstream.setTimeout(90000, () => upstream.destroy());
  upstream.on("error", () => {
    if (res.headersSent) res.destroy();
    else res.writeHead(502).end("Start the local ToolDrawer development server.");
  });
  res.on("close", () => upstream.destroy());
  upstream.end();
}

async function loadPacked(pin, { start, size, index }) {
  const { packedPart } = await import("./flux-packed-source.mjs");
  return packedPart(pin, { start, size, index });
}

export async function startFluxPreview({
  port = 60948, sitePort = 60949, direct = false, packed = false, load = cachedPart, compact = null,
} = {}) {
  if (packed && direct) throw Error("Packed blocks require the local model cache.");
  const run = newQaRun();
  const manifest = JSON.parse(asset("manifest.json"));
  const engine = asset("engine.js");
  const assets = new Map([
    ["/flux/engine.js", direct ? directWorker(engine, manifest) : engine],
    ["/flux/kernels.js", asset("kernels.js")],
    ["/flux/edit.js", asset("edit.js")],
    ["/flux/device.js", asset("device.js")],
    ["/flux/manifest.json", JSON.stringify(manifest)],
    ["/flux/shapes.json", asset("shapes.json")],
  ]);
  if (packed) {
    assets.set("/flux/engine.js", "self.FLUX_PACKED=true;\n" + withPackedReader(engine));
    assets.set("/flux/unpack.js", asset("unpack.js"));
  }
  for (const [path, code] of compact?.engines ?? []) assets.set(path, code);
  const art = new Map(["flat", "tools"].map(kind => {
    const path = "/art/" + kind + "/generate-image.svg";
    return [path, readFileSync(new URL("../public" + path, import.meta.url))];
  }));
  let active = 0;
  const server = createServer(async (req, res) => {
    const authority = host + ":" + req.socket.localPort;
    const reject = status => res.writeHead(status, { connection: "close" }).end();
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (req.headers.host !== authority || (req.headers.origin && req.headers.origin !== "http://" + authority))
      return reject(403);
    if (req.method === "POST") return reject(204);
    if (req.method !== "GET") return reject(405);
    if (!/^\/(?!\/)/.test(req.url) || req.url.includes("\\") || req.headers["transfer-encoding"] ||
        Number(req.headers["content-length"] || 0)) return reject(400);
    const path = req.url.split("?", 1)[0];
    if (art.has(path)) return res.writeHead(200, { "Content-Type": "image/svg+xml" }).end(art.get(path));
    if (!req.url.startsWith("/flux/")) return relay(req, res, sitePort, run);
    if (assets.has(req.url)) {
      const type = req.url.endsWith(".js") ? "text/javascript" : "application/json";
      return res.writeHead(200, { "Content-Type": type }).end(assets.get(req.url));
    }
    if (direct || req.headers["sec-fetch-site"] !== "same-origin") return reject(403);
    // Both transports use the same pinned block boundaries and transfer slots.
    const usePacked = packed && req.url.startsWith("/flux/packed/");
    const small = compact?.part(req.url);
    const part = small || modelPart(usePacked ? req.url.replace("/flux/packed/", "/flux/files/") : req.url, manifest.files);
    if (!part || req.headers.range !== undefined) return reject(416);
    if (active >= 4) return reject(503);
    active++;
    try {
      const read = usePacked ? loadPacked : load;
      const bytes = small ? await compact.read(small) : await read(manifest.files[part.name], part);
      if (!res.destroyed) res.writeHead(200, {
        "Content-Type": "application/octet-stream", "Content-Length": bytes.length,
      }).end(bytes);
    } catch (error) {
      if (!res.destroyed) reject(error.code === "ENOENT" ? 404 : 500);
    } finally {
      // Keep the slot until both the read and the response have finished,
      // including when a worker is cancelled halfway through a read.
      if (res.destroyed || res.writableFinished) active--;
      else res.once("close", () => { active--; });
    }
  });
  server.setTimeout(95000);
  server.listen(port, host);
  await once(server, "listening");
  return server;
}

if (isMain(import.meta)) {
  const flags = readArgs(null, import.meta, {
    port: { type: "string", default: "60948" },
    "site-port": { type: "string", default: "60949" },
    "hugging-face": { type: "boolean" },
    packed: { type: "boolean" },
  });
  const port = Number(flags.port), sitePort = Number(flags["site-port"]);
  if (![flags.port, flags["site-port"]].every(value => /^[1-9]\d{0,4}$/.test(value) && Number(value) <= 65535) ||
      port === sitePort) refuse("Choose two distinct ports from 1 to 65535.", import.meta);
  const direct = Boolean(flags["hugging-face"]), packed = Boolean(flags.packed);
  if (packed && direct) refuse("--packed cannot be combined with --hugging-face.", import.meta);
  await startFluxPreview({ port, sitePort, direct, packed });
  console.log(direct ? "Browser downloads enabled from Hugging Face (up to 16 GB)." : "Local model cache only.");
  console.log(`http://${host}:${port}/generate-image?td_probe=audit`);
}
