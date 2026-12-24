// Loopback server for the voice/transcribe benchmarks: the real Worker handler in-process plus
// static files from public/ (the same split Wrangler makes), and a cached-weights file server.
import { createServer } from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { once } from "node:events";
import { extname, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { QA_MODELS, VIDEO_PINS } from "../qa/video-models.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const TYPES = { ".mp3": "audio/mpeg", ".wav": "audio/wav", ".webp": "image/webp", ".png": "image/png", ".svg": "image/svg+xml",
  ".pdf": "application/pdf", ".woff2": "font/woff2", ".json": "application/json", ".js": "text/javascript", ".css": "text/css" };

export async function serveWorker(worker) {
  const assets = {
    async fetch(request) {
      const path = normalize(decodeURIComponent(new URL(request.url).pathname));
      const file = ROOT + "public" + path;
      if (path.includes("..") || !existsSync(file) || !statSync(file).isFile()) return new Response("Not Found", { status: 404 });
      const body = await (await import("node:fs/promises")).readFile(file);
      return new Response(body, { headers: { "content-type": TYPES[extname(file)] || "application/octet-stream" } });
    },
  };
  const server = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const url = "http://" + req.headers.host + req.url;
      // Like Wrangler's assets binding, a file in public/ wins over the Worker, except the four routed samples.
      if (["GET", "HEAD"].includes(req.method) && !/^\/examples\/(?:speech\/v1\/af_heart-radio|podcast|original|clean)\.mp3$/.test(req.url.split("?")[0])) {
        const hit = await assets.fetch(new Request(url));
        if (hit.status === 200) {
          res.writeHead(200, Object.fromEntries(hit.headers));
          return res.end(Buffer.from(await hit.arrayBuffer()));
        }
      }
      const request = new Request(url, { method: req.method, headers: req.headers, body: ["GET", "HEAD"].includes(req.method) ? undefined : Buffer.concat(chunks) });
      const response = await worker.fetch(request, { ASSETS: assets, PROBE: "smoke" }, { waitUntil() {}, passThroughOnException() {} });
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      res.writeHead(500).end(String(error));
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { origin: "http://127.0.0.1:" + server.address().port, close: () => server.close() };
}

// Streams verified local weights (dist/qa-models) so Chrome never pulls them through the debugger.
export async function serveModels() {
  const server = createServer((req, res) => {
    if (!/^\/[0-9a-f]{64}\.bin(?:\.gz)?$/.test(req.url)) return res.writeHead(404).end();
    const path = ROOT + (req.url.endsWith(".gz") ? "dist/voice-model" : "dist/qa-models") + req.url;
    if (!existsSync(path)) return res.writeHead(404).end();
    res.writeHead(200, { ...(req.url.endsWith(".gz") ? { "content-encoding": "gzip" } : {}), "content-length": statSync(path).size, "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin" });
    const stream = createReadStream(path);
    res.on("close", () => stream.destroy());
    stream.on("error", () => res.destroy()).pipe(res);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { origin: "http://127.0.0.1:" + server.address().port, close: () => server.close() };
}

const VIDEO_SHA = new Map(VIDEO_PINS.map(pin => [pin.url, pin.sha256]));
const VIDEO_URL = new RegExp("^(?:" + [...VIDEO_SHA.keys()].map(url => RegExp.escape(url)).join("|") + ")$");

export async function routeModels(context, modelOrigin, videoDir = QA_MODELS) {
  // Edit Video's files come from their publishers, not our mirror. Only the exact pinned address is
  // answered, and the tool still checks the bytes. A file that is not cached goes to the network.
  await context.route(VIDEO_URL, route => {
    const file = "/" + VIDEO_SHA.get(route.request().url()) + ".bin";
    if (route.request().method() !== "GET" || !existsSync(videoDir + file)) return route.fallback();
    return route.fulfill({ status: 302, headers: { "access-control-allow-origin": "*", location: modelOrigin + file } });
  });
  await context.route(/^https:\/\/models\.tooldrawer\.app\/v1\/[0-9a-f]{64}\.bin(?:\.gz)?$/, route => {
    let path = new URL(route.request().url()).pathname.slice(3);
    if (route.request().method() !== "GET") return route.fallback();
    // Use a packed fixture when present. Otherwise replay the decoded QA bytes.
    if (path.endsWith(".gz") && !existsSync(ROOT + "dist/voice-model" + path)) path = path.slice(0, -3);
    if (!path.endsWith(".gz") && !existsSync(ROOT + "dist/qa-models" + path)) return route.fallback();
    return route.fulfill({ status: 302, headers: { "access-control-allow-origin": "*", location: modelOrigin + path } });
  });
}

// Samples and art are fetched from the public origin; serve them from public/ instead.
export function routePublic(context) {
  return context.route(/^https:\/\/tooldrawer\.app\/(?:examples|art)\//, route => {
    const path = ROOT + "public" + new URL(route.request().url()).pathname;
    if (!existsSync(path)) return route.fallback();
    return route.fulfill({ path, headers: { "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin" } });
  });
}
