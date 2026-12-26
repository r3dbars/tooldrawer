// Loopback server for the voice/transcribe benchmarks: the real Worker handler in-process plus
// static files from public/ (the same split Wrangler makes), and a cached-weights file server.
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, statSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { once } from "node:events";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { QA_MODELS, VIDEO_PINS } from "../qa/video-models.mjs";
import { FIND_MOMENTS_ASSETS } from "../../src/tools/find-moments/assets.js";
import { IDENTIFY_SPEAKERS_ASSETS } from "../../src/tools/identify-speakers/assets.js";
import { REMOVE_MUSIC_ASSETS } from "../../src/tools/remove-music/assets.js";
import { UPSCALE_MODEL } from "../../src/tools/compact-worker.js";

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

// Offline browser QA only. Keep the origin-only downloads separate from the
// ordinary video cache, where an absent file deliberately exercises the network.
function offlineWeights(env) {
  if (env.QA_MODEL_CACHE !== "1" || env.QA_OFFLINE_WEIGHTS !== "1") return false;
  if (env.E2E_PROD || env.QA_DIRECTORY_ORIGIN)
    throw Error("Offline weights require local QA. Unset E2E_PROD and QA_DIRECTORY_ORIGIN.");
  return true;
}

const ORIGIN_PINS = new Map([...FIND_MOMENTS_ASSETS, ...IDENTIFY_SPEAKERS_ASSETS, ...REMOVE_MUSIC_ASSETS]
  .map(({ url, pin }) => [url, pin]));
const upscalePin = {
  bytes: UPSCALE_MODEL.bytes, sha256: Buffer.from(UPSCALE_MODEL.integrity.slice(7), "base64").toString("hex"),
};
ORIGIN_PINS.set(UPSCALE_MODEL.url, upscalePin);
if (UPSCALE_MODEL.backup) ORIGIN_PINS.set(UPSCALE_MODEL.backup, upscalePin);
const ORIGIN_FILES = new Map([...ORIGIN_PINS.values()].map(pin => ["/" + pin.sha256 + ".bin", pin]));
const originPrefix = url => {
  const cut = url.indexOf("/resolve/");
  return cut >= 0 ? url.slice(0, cut) : url.slice(0, url.lastIndexOf("/"));
};
const repos = new Set([...ORIGIN_PINS.keys()].map(originPrefix));
const ORIGIN_REPOS = new RegExp("^(?:" + [...repos].map(url => RegExp.escape(url)).join("|") + ")/");

export async function verifiedWeight(dir, { bytes, sha256 }) {
  const file = join(dir, sha256 + ".bin");
  const info = await stat(file);
  if (info.isFile() && info.size === bytes) {
    const data = await readFile(file);
    if (data.length === bytes && createHash("sha256").update(data).digest("hex") === sha256) return data;
  }
  throw Error("Offline QA weight does not match its pin: " + sha256);
}

// Streams verified local weights (dist/qa-models) so Chrome never pulls them through the debugger.
export async function serveModels({ dir = QA_MODELS, env = process.env } = {}) {
  const offline = offlineWeights(env);
  // Stop before opening a listener if the offline set is incomplete. Check again
  // on request and send the very buffer checked, even if the file was replaced.
  if (offline) for (const pin of ORIGIN_FILES.values()) await verifiedWeight(dir, pin);
  const server = createServer(async (req, res) => {
    if (!/^\/[0-9a-f]{64}\.bin(?:\.gz)?$/.test(req.url)) return res.writeHead(404).end();
    const pin = offline && ORIGIN_FILES.get(req.url);
    if (pin) {
      if (req.method !== "GET" || req.headers.host !== "127.0.0.1:" + req.socket.localPort)
        return res.writeHead(403).end();
      const data = await verifiedWeight(dir, pin).catch(() => null);
      if (!data) return res.writeHead(404).end();
      return res.writeHead(200, { "content-length": data.length, "content-type": "application/octet-stream",
        "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin", "cache-control": "no-store" }).end(data);
    }
    const path = (req.url.endsWith(".gz") ? ROOT + "dist/voice-model" : dir) + req.url;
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

export async function routeModels(context, modelOrigin, videoDir = QA_MODELS, env = process.env) {
  if (offlineWeights(env)) {
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(modelOrigin) || new URL(modelOrigin).origin !== modelOrigin)
      throw Error("Offline weights require a loopback model server");
    await context.route(ORIGIN_REPOS, route => {
      const request = route.request(), pin = ORIGIN_PINS.get(request.url());
      if (!pin || request.method() !== "GET") return route.abort();
      return route.fulfill({ status: 302, headers: { "access-control-allow-origin": "*", location: modelOrigin + "/" + pin.sha256 + ".bin" } });
    });
  }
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
