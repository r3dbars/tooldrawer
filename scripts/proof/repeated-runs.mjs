#!/usr/bin/env node
// Local, repeatable performance diagnostic for several runs in one tab using cached models
// and saved authorized fixtures (no live traffic, downloads, or new audio/speech synthesis).
//
// Usage:
//   node scripts/proof/repeated-runs.mjs [--flows cutout,clean-audio]
//                                        [--runs 3] [--out <dir>] [--port 57623]
//                                        [--base http://127.0.0.1:57623] [--off-webgpu]
//                                        [--headed] [--json] [--sound-off]
//
// Use --sound-off to measure the first drawer click without UI sound effects.
// Pending browser saves add one 61-second recheck after the final flow.
//
// Measures per flow in a single tab (Run 1 cold, Runs 2..N warm, plus post-leave settle):
//   - Cold vs warm job time and export time
//   - Main-thread blocked UI time (PerformanceObserver longtask + rAF frame gaps)
//   - Worker lifecycle and leaks (CDP top-level workers, nested WASM threads, page Worker calls)
//   - Retained memory after forced GC (page + worker JS heap, backing buffers, WASM memory,
//     unrevoked object URLs, canvases, ImageBitmaps, open AudioContexts, macOS physical footprint)
//   - Verified real exported outputs (decoded PNG and WAV)
//
// Reports ranked measured bottlenecks with no arbitrary budgets. Exit 0 when every run
// completes with a verified valid output, zero uncaught page errors, and zero external requests.
import {
  DEFAULT_FLOWS, FLOW_SPECS, validatePngOutput, validateWavOutput,
  summarizeFlow, detectBottlenecks, formatMarkdownReport,
} from "./repeated-report.mjs";
import { chromium } from "@playwright/test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isMain, readArgs, refuse } from "../args.mjs";
import { QA_MODELS } from "../qa/video-models.mjs";
import { newQaRun, validQaRun } from "../../src/telemetry/qa-run.js";
import MODEL_FILES from "../../src/tools/model-files.json" with { type: "json" };

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const ORT_DIST = path.join(ROOT, "node_modules/onnxruntime-web/dist");
const RNNOISE_FILE = path.join(ROOT, "packages/tooldrawer/node_modules/@shiguredo/rnnoise-wasm/dist/rnnoise.js");
const RNNOISE_SHA = MODEL_FILES.rnnoise.files["dist/rnnoise.js"].sha256;

const MIME_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".m4a": "audio/mp4",
  ".mjs": "text/javascript; charset=utf-8",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".wav": "audio/wav",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

const sleep = ms => new Promise(r => setTimeout(r, ms));
export function isLoopbackUrl(raw) {
  try {
    const u = new URL(raw);
    return (u.protocol === "http:" || u.protocol === "https:") &&
      (u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]");
  } catch {
    return false;
  }
}

export function parseOptions(values) {
  const flows = (values.flows ? values.flows.split(",") : DEFAULT_FLOWS).map(s => s.trim()).filter(Boolean);
  if (!flows.length) throw Error("Choose at least one flow.");
  for (const id of flows) {
    if (flows.indexOf(id) !== flows.lastIndexOf(id)) throw Error("Duplicate flow: " + id);
    if (!Object.hasOwn(FLOW_SPECS, id)) throw Error(`Unknown flow '${id}'. Expected one of: ${DEFAULT_FLOWS.join(", ")}`);
  }
  const runs = Number(values.runs ?? 3);
  if (!Number.isInteger(runs) || runs < 2) throw Error("--runs must be a whole number >= 2 so cold and warm runs are measured.");
  const port = Number(values.port ?? process.env.QA_PORT ?? 57623);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error("--port must be an integer between 1024 and 65535.");
  const base = values.base || null;
  if (base && !isLoopbackUrl(base)) throw Error("--base must be a local loopback URL (127.0.0.1 or localhost).");
  const out = path.resolve(values.out || path.join(ROOT, "dist/proof/repeated-runs"));
  return {
    flows,
    runs,
    port,
    base,
    out,
    offWebgpu: Boolean(values["off-webgpu"]),
    soundOff: Boolean(values["sound-off"]),
    headed: Boolean(values.headed),
    json: Boolean(values.json),
  };
}

// ---- Local audit-only servers & cached-model routing ----

function buildLocalModelIndex() {
  const byUrl = new Map();
  const bySha = new Map();
  const addSha = (sha, filePath, contentType = "application/octet-stream") => {
    if (sha && existsSync(filePath)) bySha.set(sha, { path: filePath, contentType });
  };
  for (const [key, entry] of Object.entries(MODEL_FILES)) {
    const repo = entry.repo || "onnx-community/" + key;
    for (const [name, info] of Object.entries(entry.files || {})) {
      const qaPath = path.join(QA_MODELS, info.sha256 + ".bin");
      if (existsSync(qaPath)) {
        addSha(info.sha256, qaPath);
      } else if (info.sha256 === RNNOISE_SHA && existsSync(RNNOISE_FILE)) {
        addSha(info.sha256, RNNOISE_FILE, "text/javascript; charset=utf-8");
      }
      if (info.compact) {
        const compactPath = path.join(QA_MODELS, info.compact.sha256 + ".bin");
        if (existsSync(compactPath)) addSha(info.compact.sha256, compactPath);
      }
      if (bySha.has(info.sha256)) {
        if (entry.npm) {
          byUrl.set(`https://cdn.jsdelivr.net/npm/${entry.npm}/${name}`, info.sha256);
          byUrl.set(`https://fastly.jsdelivr.net/npm/${entry.npm}/${name}`, info.sha256);
        } else {
          byUrl.set(`https://huggingface.co/${repo}/resolve/main/${name}`, info.sha256);
          if (entry.revision) byUrl.set(`https://huggingface.co/${repo}/resolve/${entry.revision}/${name}`, info.sha256);
        }
      }
    }
  }
  return { byUrl, bySha };
}

async function freePort() {
  const s = createNetServer();
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  const { port } = s.address();
  await new Promise(r => s.close(r));
  return port;
}

async function startCachedModelServer(modelIndex) {
  const server = createServer((req, res) => {
    const match = /^\/([0-9a-f]{64})\.bin$/.exec(req.url.split("?")[0]);
    const entry = match && modelIndex.bySha.get(match[1]);
    if (!entry || !existsSync(entry.path)) return res.writeHead(404).end();
    res.writeHead(200, {
      "content-length": statSync(entry.path).size,
      "content-type": entry.contentType,
      "access-control-allow-origin": "*",
      "cross-origin-resource-policy": "cross-origin",
      "cross-origin-embedder-policy": "require-corp",
      "cache-control": "public, max-age=31536000, immutable",
    });
    const stream = createReadStream(entry.path);
    res.on("close", () => stream.destroy());
    stream.on("error", () => res.destroy()).pipe(res);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise(r => server.close(r)),
  };
}

async function startLocalAppServer(port, auditEvents) {
  const generatedPath = path.join(ROOT, "src/worker/html.generated.js");
  if (!existsSync(generatedPath)) {
    throw Error("Missing src/worker/html.generated.js. Run `npm run build:ui` before this diagnostic.");
  }
  const { default: worker } = await import(pathToFileURL(path.join(ROOT, "src/worker/index.js")).href);
  const wranglerToml = readFileSync(path.join(ROOT, "wrangler.toml"), "utf8");
  const workerFirst = (wranglerToml.match(/run_worker_first\s*=\s*\[([^\]]*)\]/)?.[1] || "")
    .match(/"[^"]*"/g)?.map(s => s.slice(1, -1)) || [];
  const runsWorkerFirst = p => workerFirst.some(rule => rule.endsWith("*") ? p.startsWith(rule.slice(0, -1)) : p === rule);
  const publicDir = path.join(ROOT, "public");

  const readPublic = pathname => {
    const normalized = path.posix.normalize(decodeURIComponent(pathname));
    if (normalized.includes("..")) return null;
    const file = path.join(publicDir, normalized);
    if (!file.startsWith(publicDir + path.sep) || !existsSync(file) || !statSync(file).isFile()) return null;
    return file;
  };

  const ASSETS = {
    async fetch(request) {
      const pathname = new URL(typeof request === "string" ? request : request.url).pathname;
      const file = readPublic(pathname);
      if (!file) return new Response("Not Found", { status: 404 });
      const body = await readFile(file);
      return new Response(body, {
        headers: {
          "content-type": MIME_TYPES[path.extname(file)] || "application/octet-stream",
          "access-control-allow-origin": "*",
          "cross-origin-resource-policy": "cross-origin",
        },
      });
    },
  };

  const env = {
    ASSETS,
    PROBE: "audit",
    MCP_METRICS: "off",
    MCP_POSTHOG: "off",
    APP_METRICS: "off",
    EVENT_LIMIT: { limit: async () => ({ success: true }) },
    EVENT_IP_LIMIT: { limit: async () => ({ success: true }) },
    MCP_USAGE: { writeDataPoint() {} },
  };

  const server = createServer(async (req, res) => {
    try {
      const urlObj = new URL("http://" + req.headers.host + req.url);
      const pathname = urlObj.pathname;

      // Local runtime shims so zero CDN downloads occur.
      if (pathname.startsWith("/__local-runtime/ort/")) {
        const name = pathname.slice("/__local-runtime/ort/".length);
        if (!/^ort[\w.-]*\.(?:mjs|wasm|js)$/.test(name)) return res.writeHead(404).end();
        const file = path.join(ORT_DIST, name);
        if (!existsSync(file)) return res.writeHead(404).end();
        res.writeHead(200, {
          "content-type": MIME_TYPES[path.extname(file)] || "application/octet-stream",
          "content-length": statSync(file).size,
          "access-control-allow-origin": "*",
          "cross-origin-resource-policy": "cross-origin",
          "cross-origin-embedder-policy": "require-corp",
        });
        return createReadStream(file).pipe(res);
      }

      if (pathname === "/__local-runtime/rnnoise.js") {
        if (!existsSync(RNNOISE_FILE)) return res.writeHead(404).end();
        res.writeHead(200, {
          "content-type": "text/javascript; charset=utf-8",
          "content-length": statSync(RNNOISE_FILE).size,
          "access-control-allow-origin": "*",
          "cross-origin-resource-policy": "cross-origin",
          "cross-origin-embedder-policy": "require-corp",
        });
        return createReadStream(RNNOISE_FILE).pipe(res);
      }

      // Audit-only local telemetry sink (never forwards externally).
      if (req.method === "POST" && /^\/api\/(?:panel-)?events$/.test(pathname)) {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          const list = Array.isArray(parsed) ? parsed : (parsed.events ?? []);
          auditEvents.push(...list.map(e => ({ event: e.event, tool: e.tool, action: e.action })));
          res.writeHead(202, { "x-accepted-events": String(list.length), "access-control-allow-origin": "*" });
          return res.end("");
        } catch {
          res.writeHead(400).end("");
          return;
        }
      }

      // Serve static public/ files unless run_worker_first routes them to the Worker.
      if (["GET", "HEAD"].includes(req.method) && !runsWorkerFirst(pathname)) {
        const file = readPublic(pathname);
        if (file) {
          const ext = path.extname(file);
          const headers = {
            "content-type": MIME_TYPES[ext] || "application/octet-stream",
            "content-length": statSync(file).size,
            "access-control-allow-origin": "*",
            "cross-origin-resource-policy": "cross-origin",
          };
          if (ext === ".js" || ext === ".mjs" || ext === ".wasm") {
            headers["cross-origin-embedder-policy"] = "require-corp";
          }
          res.writeHead(200, headers);
          if (req.method === "HEAD") return res.end();
          return createReadStream(file).pipe(res);
        }
      }

      const chunks = [];
      for await (const c of req) chunks.push(c);
      const request = new Request(urlObj.href, {
        method: req.method,
        headers: req.headers,
        body: ["GET", "HEAD"].includes(req.method) ? undefined : Buffer.concat(chunks),
      });
      const response = await worker.fetch(request, env, { waitUntil() {}, passThroughOnException() {} });
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      res.writeHead(500).end(String(error));
    }
  });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () => new Promise(r => server.close(r)),
  };
}

async function routeLocalOnly(context, { appOrigin, modelOrigin, modelIndex, qaRun, externalBlocked }) {
  const appHost = new URL(appOrigin).host;
  const modelHost = new URL(modelOrigin).host;
  const localCors = {
    "access-control-allow-origin": "*",
    "cross-origin-resource-policy": "cross-origin",
    "cross-origin-embedder-policy": "require-corp",
  };
  await context.route("**/*", route => {
    const req = route.request();
    const urlStr = req.url();
    let u;
    try { u = new URL(urlStr); } catch { return route.fallback(); }

    if (u.protocol === "blob:" || u.protocol === "data:" || u.protocol === "chrome-extension:") {
      return route.fallback();
    }

    // Loopback app or cached model server: attach audit headers to app requests.
    if (u.host === appHost) {
      return route.fallback({
        headers: { ...req.headers(), "x-tooldrawer-probe": "audit", "x-tooldrawer-qa-run": qaRun },
      });
    }
    if (u.host === modelHost) {
      return route.fallback();
    }

    // Cached mirror model weights -> loopback model server.
    if (u.origin === "https://models.tooldrawer.app") {
      const m = /^\/v1\/([0-9a-f]{64})\.bin(?:\.gz)?$/.exec(u.pathname);
      if (m && modelIndex.bySha.has(m[1])) {
        return route.fulfill({ status: 302, headers: { ...localCors, location: `${modelOrigin}/${m[1]}.bin` } });
      }
    }

    // Direct pinned HuggingFace / npm model URLs -> loopback model server.
    const pinnedSha = modelIndex.byUrl.get(urlStr.split("?")[0]);
    if (pinnedSha && modelIndex.bySha.has(pinnedSha)) {
      return route.fulfill({ status: 302, headers: { ...localCors, location: `${modelOrigin}/${pinnedSha}.bin` } });
    }

    // Local runtime shims for jsDelivr (zero CDN downloads).
    if (u.hostname === "cdn.jsdelivr.net" || u.hostname === "fastly.jsdelivr.net") {
      const ortMatch = /^\/npm\/onnxruntime-web@[^/]+\/dist\/(ort[\w.-]*\.(?:mjs|wasm|js))$/.exec(u.pathname);
      if (ortMatch && existsSync(path.join(ORT_DIST, ortMatch[1]))) {
        return route.fulfill({ status: 302, headers: { ...localCors, location: `${appOrigin}/__local-runtime/ort/${ortMatch[1]}` } });
      }
      if (u.pathname === "/npm/@shiguredo/rnnoise-wasm@2025.1.5/dist/rnnoise.js" && existsSync(RNNOISE_FILE)) {
        return route.fulfill({ status: 302, headers: { ...localCors, location: `${appOrigin}/__local-runtime/rnnoise.js` } });
      }
    }

    // Local public/ assets requested at tooldrawer.app.
    if (u.origin === "https://tooldrawer.app" && /^\/(?:examples|art)\//.test(u.pathname)) {
      const localPath = path.join(ROOT, "public", u.pathname);
      if (existsSync(localPath) && statSync(localPath).isFile()) {
        return route.fulfill({ path: localPath, headers: localCors });
      }
    }

    // Hard block any unexpected external network request.
    externalBlocked.push({ method: req.method(), type: req.resourceType() });
    return route.abort("blockedbyclient");
  });
}

// ---- Process footprint sampler (macOS libproc, graceful no-op elsewhere) ----

const FOOTPRINT_PY = `
import ctypes, sys, json, threading, time
lib = ctypes.CDLL('/usr/lib/libproc.dylib')
pids, peak, top, lock = [], {}, [0], threading.Lock()
def read(pid):
    b = (ctypes.c_uint64 * 64)()
    return b[9] if lib.proc_pid_rusage(pid, 4, ctypes.byref(b)) == 0 else 0
def loop():
    while True:
        with lock:
            now = {p: read(p) for p in pids}
            for p in now: peak[p] = max(peak.get(p, 0), now[p])
            top[0] = max(top[0], sum(now.values()))
        time.sleep(0.04)
threading.Thread(target=loop, daemon=True).start()
for line in sys.stdin:
    with lock:
        pids[:] = json.loads(line)
        print(json.dumps({'now': {p: read(p) for p in pids}, 'peak': {p: peak.get(p, 0) for p in pids}, 'top': top[0]}), flush=True)
        peak.clear(); top[0] = 0
`;

function startFootprintSampler() {
  if (process.platform !== "darwin") {
    return { ask: async () => null, stop() {} };
  }
  const child = spawn("python3", ["-I", "-c", FOOTPRINT_PY], { stdio: ["pipe", "pipe", "ignore"] });
  const waiting = [];
  let buf = "";
  let dead = false;
  const stopped = () => {
    dead = true;
    while (waiting.length) waiting.shift()(null);
  };
  child.on("error", stopped);
  child.on("exit", stopped);
  child.stdin.on("error", stopped);
  child.stdout.on("data", chunk => {
    const lines = (buf += chunk).split("\n");
    buf = lines.pop();
    for (const line of lines) {
      if (!line.trim()) continue;
      try { waiting.shift()?.(JSON.parse(line)); } catch { waiting.shift()?.(null); }
    }
  });
  return {
    ask: pids => dead ? Promise.resolve(null) : new Promise(resolve => {
      waiting.push(resolve);
      child.stdin.write(JSON.stringify(pids) + "\n");
    }),
    stop: () => { try { child.kill(); } catch {} },
  };
}

// ---- In-page & worker instrumentation (self-contained functions for addInitScript / CDP) ----

function workerProbe() {
  if (self.__perf) return;
  const s = self.__perf = { memories: [], canvases: [], bitmaps: [], urls: new Map() };
  const wrap = (obj, name, after) => {
    const orig = obj?.[name];
    if (!orig) return;
    obj[name] = function (...args) {
      const res = orig.apply(this, args);
      try { after(res, args, this); } catch {}
      return res;
    };
  };
  const OrigMemory = WebAssembly.Memory;
  WebAssembly.Memory = new Proxy(OrigMemory, {
    construct(target, args) {
      const mem = Reflect.construct(target, args);
      s.memories.push(new WeakRef(mem));
      return mem;
    },
  });
  wrap(URL, "createObjectURL", (url, [blob]) => s.urls.set(url, blob?.size || 0));
  wrap(URL, "revokeObjectURL", (_, [url]) => s.urls.delete(url));
  const trackBitmap = p => Promise.resolve(p).then(b => { if (b) s.bitmaps.push(new WeakRef(b)); }, () => {});
  wrap(self, "createImageBitmap", trackBitmap);
  if (self.OffscreenCanvas) {
    wrap(OffscreenCanvas.prototype, "transferToImageBitmap", trackBitmap);
    wrap(OffscreenCanvas.prototype, "getContext", (_, __, c) => {
      if (!c.__perfSeen) { s.canvases.push(new WeakRef(c)); c.__perfSeen = true; }
    });
  }
  s.read = () => {
    const live = arr => arr.map(r => r.deref()).filter(Boolean);
    const sum = arr => arr.reduce((a, b) => a + b, 0);
    const pixels = arr => ({ n: arr.filter(c => c.width).length, mb: +(sum(arr.map(c => c.width * c.height * 4)) / 1e6).toFixed(2) });
    return {
      urls: { n: s.urls.size, mb: +(sum([...s.urls.values()]) / 1e6).toFixed(2) },
      canvases: pixels(live(s.canvases)),
      bitmaps: pixels(live(s.bitmaps)),
      wasm_mb: +(sum(live(s.memories).map(m => m.buffer.byteLength)) / 1e6).toFixed(2),
    };
  };
}

function pageProbe(hideGpu) {
  if (hideGpu) {
    Object.defineProperty(Object.getPrototypeOf(navigator), "gpu", { configurable: true, get: () => undefined });
  }
  if (self.NetworkInformation) {
    Object.defineProperty(NetworkInformation.prototype, "effectiveType", { configurable: true, get: () => "4g" });
  }
  const s = self.__perf = {
    longtasks: [],
    memories: [],
    canvases: [],
    bitmaps: [],
    urls: new Map(),
    downloads: new Map(),
    workersCreated: 0,
    workersTerminated: 0,
    audioCreated: 0,
    audioClosed: 0,
    audioRefs: [],
    rafActive: false,
    rafId: 0,
    rafLast: 0,
    rafMaxGap: 0,
    rafFrames: 0,
    rafDrop50: 0,
    rafDrop100: 0,
  };
  try {
    new PerformanceObserver(list => {
      for (const e of list.getEntries()) s.longtasks.push([e.startTime, e.duration]);
    }).observe({ type: "longtask", buffered: true });
  } catch {}

  const wrap = (obj, name, after) => {
    const orig = obj?.[name];
    if (!orig) return;
    obj[name] = function (...args) {
      const res = orig.apply(this, args);
      try { after(res, args, this); } catch {}
      return res;
    };
  };

  const OrigMemory = WebAssembly.Memory;
  WebAssembly.Memory = new Proxy(OrigMemory, {
    construct(target, args) {
      const mem = Reflect.construct(target, args);
      s.memories.push(new WeakRef(mem));
      return mem;
    },
  });
  wrap(URL, "createObjectURL", (url, [blob]) => s.urls.set(url, blob?.size || 0));
  wrap(URL, "revokeObjectURL", (_, [url]) => {
    s.urls.delete(url);
    const download = s.downloads.get(url);
    if (download) download.revoked_ms = Math.round(performance.now() - download.started);
  });
  document.addEventListener("click", event => {
    const link = event.target.closest?.("a[download]");
    if (link && s.urls.has(link.href)) s.downloads.set(link.href, { started: performance.now() });
  }, true);
  const trackBitmap = p => Promise.resolve(p).then(b => { if (b) s.bitmaps.push(new WeakRef(b)); }, () => {});
  wrap(self, "createImageBitmap", trackBitmap);
  if (self.OffscreenCanvas) {
    wrap(OffscreenCanvas.prototype, "transferToImageBitmap", trackBitmap);
    wrap(OffscreenCanvas.prototype, "getContext", (_, __, c) => {
      if (!c.__perfSeen) { s.canvases.push(new WeakRef(c)); c.__perfSeen = true; }
    });
  }
  if (self.HTMLCanvasElement) {
    wrap(HTMLCanvasElement.prototype, "getContext", (_, __, c) => {
      if (!c.__perfSeen) { s.canvases.push(new WeakRef(c)); c.__perfSeen = true; }
    });
  }
  if (self.Worker) {
    const OrigWorker = self.Worker;
    self.Worker = new Proxy(OrigWorker, {
      construct(target, args) {
        const w = Reflect.construct(target, args);
        s.workersCreated++;
        const origTerm = w.terminate.bind(w);
        let done = false;
        w.terminate = () => {
          if (!done) { done = true; s.workersTerminated++; }
          return origTerm();
        };
        return w;
      },
    });
  }
  if (self.AudioContext) {
    const OrigAudio = self.AudioContext;
    self.AudioContext = new Proxy(OrigAudio, {
      construct(target, args) {
        const ctx = Reflect.construct(target, args);
        s.audioCreated++;
        s.audioRefs.push(new WeakRef(ctx));
        const origClose = ctx.close.bind(ctx);
        let closed = false;
        ctx.close = (...a) => {
          if (!closed) { closed = true; s.audioClosed++; }
          return origClose(...a);
        };
        return ctx;
      },
    });
  }

  s.startFrameWatch = () => {
    if (s.rafId) cancelAnimationFrame(s.rafId);
    s.rafActive = true;
    s.rafLast = performance.now();
    s.rafMaxGap = 0;
    s.rafFrames = 0;
    s.rafDrop50 = 0;
    s.rafDrop100 = 0;
    const tick = now => {
      if (!s.rafActive) return;
      const gap = now - s.rafLast;
      s.rafLast = now;
      s.rafFrames++;
      if (gap > s.rafMaxGap) s.rafMaxGap = gap;
      if (gap > 50) s.rafDrop50++;
      if (gap > 100) s.rafDrop100++;
      s.rafId = requestAnimationFrame(tick);
    };
    s.rafId = requestAnimationFrame(tick);
    return performance.now();
  };

  s.stopFrameWatch = from => {
    const to = performance.now();
    s.rafActive = false;
    if (s.rafId) cancelAnimationFrame(s.rafId);
    s.rafId = 0;
    let blocked = 0, longest = 0, count = 0;
    for (const [start, dur] of s.longtasks) {
      if (start + dur < from || start > to) continue;
      count++;
      blocked += Math.max(0, dur - 50);
      if (dur > longest) longest = dur;
    }
    return {
      blocked_ms: Math.round(blocked),
      longest_task_ms: Math.round(longest),
      long_task_count: count,
      max_raf_gap_ms: Math.round(s.rafMaxGap),
      raf_frames: s.rafFrames,
      dropped_50ms: s.rafDrop50,
      dropped_100ms: s.rafDrop100,
    };
  };

  s.read = () => {
    const live = arr => arr.map(r => r.deref()).filter(Boolean);
    const sum = arr => arr.reduce((a, b) => a + b, 0);
    const pixels = arr => ({ n: arr.filter(c => c.width).length, mb: +(sum(arr.map(c => c.width * c.height * 4)) / 1e6).toFixed(2) });
    const openAudio = live(s.audioRefs).filter(c => c.state !== "closed").length;
    return {
      urls: { n: s.urls.size, mb: +(sum([...s.urls.values()]) / 1e6).toFixed(2) },
      canvases: pixels(live(s.canvases)),
      bitmaps: pixels(live(s.bitmaps)),
      wasm_mb: +(sum(live(s.memories).map(m => m.buffer.byteLength)) / 1e6).toFixed(2),
      workers_page: { created: s.workersCreated, terminated: s.workersTerminated },
      audio_contexts: { open: openAudio, created: s.audioCreated, closed: s.audioClosed },
    };
  };
}

// ---- Browser-level CDP session (sees nested WASM thread workers too) ----

async function connectDevTools(cdpPort) {
  const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).json();
  const socket = new WebSocket(webSocketDebuggerUrl);
  const waiting = new Map();
  const workers = new Map();
  const counts = { topCreated: 0, topDetached: 0, nestedCreated: 0, nestedDetached: 0 };
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  let nextId = 0;
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++nextId;
    waiting.set(id, { resolve, reject, method });
    socket.send(JSON.stringify({ id, method, params, sessionId }));
  });
  const follow = sessionId =>
    send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sessionId).catch(() => {});

  socket.onmessage = async ({ data }) => {
    const msg = JSON.parse(data);
    if (msg.id) {
      const pending = waiting.get(msg.id);
      if (!pending) return;
      waiting.delete(msg.id);
      return msg.error ? pending.reject(Error(`${pending.method}: ${msg.error.message}`)) : pending.resolve(msg.result);
    }
    if (msg.method === "Target.attachedToTarget") {
      const { sessionId, targetInfo } = msg.params;
      if (targetInfo.type === "worker") {
        const nested = Boolean(msg.sessionId && workers.has(msg.sessionId));
        workers.set(sessionId, { nested, url: targetInfo.url || "" });
        if (nested) counts.nestedCreated++;
        else {
          counts.topCreated++;
          send("Runtime.evaluate", { expression: `(${workerProbe})()` }, sessionId).catch(() => {});
        }
      }
      await follow(sessionId);
      send("Runtime.runIfWaitingForDebugger", {}, sessionId).catch(() => {});
    }
    if (msg.method === "Target.detachedFromTarget") {
      const w = workers.get(msg.params.sessionId);
      if (w) {
        if (w.nested) counts.nestedDetached++;
        else counts.topDetached++;
        workers.delete(msg.params.sessionId);
      }
    }
  };
  return { send, follow, workers, counts, close: () => socket.close() };
}

// ---- Browser decoding helpers for real exported outputs ----

async function inspectPngRgba(page, bytes) {
  return page.evaluate(async base64 => {
    const blob = await (await fetch("data:image/png;base64," + base64)).blob();
    const bitmap = await createImageBitmap(blob);
    try {
      const c = new OffscreenCanvas(bitmap.width, bitmap.height);
      const g = c.getContext("2d");
      g.drawImage(bitmap, 0, 0);
      const data = g.getImageData(0, 0, bitmap.width, bitmap.height).data;
      const total = bitmap.width * bitmap.height;
      let transparent = 0, opaque = 0;
      for (let i = 3; i < data.length; i += 4) {
        if (data[i] < 15) transparent++;
        else if (data[i] > 200) opaque++;
      }
      return { width: bitmap.width, height: bitmap.height, transparentRatio: transparent / total, opaqueRatio: opaque / total };
    } finally {
      bitmap.close();
    }
  }, Buffer.from(bytes).toString("base64"));
}

const READY_LOCATOR = {
  "edit-video": 'main[data-panel="edit-video"]',
  cutout: 'main[data-panel="cutout"] input[type="file"]',
  "clean-audio": 'main[data-panel="clean-audio"] input[type="file"]',
};

async function openToolInTab(page, id) {
  await page.locator("#toolSwitch").click();
  await page.locator(`.dr-item[data-tool="${id}"]`).first().click();
  await page.locator(READY_LOCATOR[id]).first().waitFor({ state: "attached", timeout: 30_000 });
}

async function resetTool(page, id) {
  const panel = page.locator(`main[data-panel="${id}"]`);
  await panel.getByRole("button", { name: "Start over", exact: true }).click();
  await panel.getByRole("button", { name: /^Save / }).first().waitFor({ state: "hidden" });
}

async function captureDownload(page, trigger) {
  const from = await page.evaluate(() => self.__perf.startFrameWatch());
  const t0 = performance.now();
  const pending = page.waitForEvent("download", { timeout: 180_000 });
  await trigger();
  const file = await pending;
  const exportMs = performance.now() - t0;
  const exportUi = await page.evaluate(f => self.__perf.stopFrameWatch(f), from);
  await page.evaluate(url => {
    const download = self.__perf.downloads.get(url);
    if (download) download.confirmed = true;
  }, file.url());
  const bytes = await readFile(await file.path());
  return { filename: file.suggestedFilename(), bytes, exportMs, exportUi };
}

async function runSingleJob(page, flowId, runIndex) {
  const spec = FLOW_SPECS[flowId];
  const fixture = spec.fixtures[runIndex % spec.fixtures.length];
  const fixtureAbs = path.join(ROOT, fixture.path);
  if (!existsSync(fixtureAbs)) throw Error(`Saved fixture missing: ${fixture.path}`);

  if (runIndex) await resetTool(page, flowId);
  const panel = page.locator(`main[data-panel="${flowId}"]`);
  const image = flowId === "cutout";
  const saveBtn = panel.getByRole("button", { name: image ? "Save transparent PNG" : "Save clean WAV", exact: true });
  const from = await page.evaluate(() => self.__perf.startFrameWatch());
  const t0 = performance.now();
  if (!runIndex) await openToolInTab(page, flowId);
  const inputStart = performance.now();
  await panel.locator('input[type="file"]').setInputFiles(fixtureAbs);
  await page.waitForFunction(id => {
    const root = document.querySelector(`main[data-panel="${id}"]`);
    return [...root.querySelectorAll("button")].some(b => !b.disabled && b.offsetWidth &&
      /Save transparent PNG|Save clean WAV/.test(b.getAttribute("aria-label") || b.textContent));
  }, flowId);
  const end = performance.now();
  const ui = await page.evaluate(f => self.__perf.stopFrameWatch(f), from);
  const dl = await captureDownload(page, () => saveBtn.click());
  const output = image
    ? validatePngOutput(dl.bytes, await inspectPngRgba(page, dl.bytes), fixture)
    : validateWavOutput(dl.bytes, fixture.durationS);
  return { fixture: fixture.path, jobMs: end - t0, inputMs: end - inputStart, ui,
    exportMs: dl.exportMs, exportUi: dl.exportUi, output, backend: await panel.getAttribute("data-backend") };
}

// ---- Full one-tab diagnostic runner ----

export async function runDiagnostic(opts) {
  const qaRun = validQaRun(process.env.QA_RUN) ? process.env.QA_RUN : newQaRun();
  const modelIndex = buildLocalModelIndex();
  const auditEvents = [];
  const externalBlocked = [];
  const pageErrors = [];

  const appServer = opts.base ? null : await startLocalAppServer(opts.port, auditEvents);
  const appOrigin = opts.base || appServer.origin;
  const modelServer = await startCachedModelServer(modelIndex);
  const cdpPort = await freePort();
  const profile = mkdtempSync(path.join(tmpdir(), "td-repeated-runs-"));
  const footprint = startFootprintSampler();

  let context, cdp, cleanup;
  const flowResults = [];
  try {
    context = await chromium.launchPersistentContext(profile, {
      channel: "chrome",
      headless: !opts.headed,
      viewport: { width: 1280, height: 900 },
      serviceWorkers: "block",
      acceptDownloads: true,
      args: [
        "--mute-audio",
        "--autoplay-policy=no-user-gesture-required",
        `--remote-debugging-port=${cdpPort}`,
        "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost",
      ],
    });
    await routeLocalOnly(context, { appOrigin, modelOrigin: modelServer.origin, modelIndex, qaRun, externalBlocked });

    const page = context.pages()[0] ?? await context.newPage();
    page.on("pageerror", e => pageErrors.push(e.message));
    if (opts.soundOff) await page.addInitScript(() => localStorage.setItem("td-sound", "off"));
    await page.addInitScript(pageProbe, opts.offWebgpu);

    cdp = await connectDevTools(cdpPort);
    const { targetInfos } = await cdp.send("Target.getTargets");
    const pageTarget = targetInfos.find(t => t.type === "page");
    const { sessionId: mainSession } = await cdp.send("Target.attachToTarget", { targetId: pageTarget.targetId, flatten: true });
    await cdp.follow(mainSession);

    const getPids = async () => {
      const { processInfo } = await cdp.send("SystemInfo.getProcessInfo");
      return {
        renderer: processInfo.filter(p => p.type === "renderer").map(p => p.id),
        gpu: processInfo.filter(p => /gpu/i.test(p.type)).map(p => p.id),
      };
    };
    const sumMb = (map, ids) => map ? Math.round(ids.reduce((n, p) => n + (map[p] || 0), 0) / 1e6) : null;

    async function snapshot(label, settleMs = 600) {
      const pids = await getPids();
      const before = await footprint.ask([...pids.renderer, ...pids.gpu]);
      const topWorkers = [...cdp.workers.entries()].filter(([, w]) => !w.nested).map(([s]) => s);
      const sessions = [mainSession, ...topWorkers];
      const ask = (...a) => Promise.race([
        cdp.send(...a),
        new Promise((_, reject) => setTimeout(() => reject(Error("CDP timed out: " + a[0])), 4000).unref()),
      ]);
      for (let round = 0; round < 2; round++) {
        for (const s of sessions) await ask("HeapProfiler.collectGarbage", {}, s);
      }
      await sleep(settleMs);
      let pageMem = null;
      const workerMems = [];
      let totalHeap = 0, totalBuffers = 0, totalWasm = 0;
      for (const s of sessions) {
        const heap = await ask("Runtime.getHeapUsage", {}, s);
        if (!heap) throw Error("Unable to measure retained heap");
        const seen = await ask("Runtime.evaluate", { expression: "self.__perf?.read()", returnByValue: true }, s);
        const entry = {
          heap_mb: +((heap?.usedSize ?? 0) / 1e6).toFixed(2),
          buffers_mb: +((heap?.backingStorageSize ?? 0) / 1e6).toFixed(2),
          ...(seen?.result?.value || {}),
        };
        totalHeap += entry.heap_mb;
        totalBuffers += entry.buffers_mb;
        totalWasm += entry.wasm_mb || 0;
        if (s === mainSession) pageMem = entry;
        else workerMems.push(entry);
      }
      const after = await footprint.ask([...pids.renderer, ...pids.gpu]);
      return {
        label,
        workers_top: [...cdp.workers.values()].filter(w => !w.nested).length,
        workers_nested: [...cdp.workers.values()].filter(w => w.nested).length,
        cdp_top_created: cdp.counts.topCreated,
        cdp_top_detached: cdp.counts.topDetached,
        total_heap_mb: +totalHeap.toFixed(2),
        total_buffers_mb: +totalBuffers.toFixed(2),
        total_wasm_mb: +totalWasm.toFixed(2),
        renderer_mb: sumMb(after?.now, pids.renderer),
        gpu_mb: sumMb(after?.now, pids.gpu),
        peak_total_mb: before?.top ? Math.round(before.top / 1e6) : null,
        page: pageMem,
        workers: workerMems,
      };
    }

    // Same idle panel before and after each flow. It does no inference without a file.
    const idleTool = "edit-video";
    await page.goto(`${appOrigin}/${idleTool}?td_probe=audit`, { waitUntil: "domcontentloaded" });
    await page.locator(READY_LOCATOR[idleTool]).waitFor({ state: "visible" });
    for (const flowId of opts.flows) {
      const baseline = await snapshot(`baseline:${flowId}`, 500);
      const runs = [];
      for (let r = 0; r < opts.runs; r++) {
        const createdBefore = cdp.counts.topCreated;
        const result = await runSingleJob(page, flowId, r);
        const createdDelta = cdp.counts.topCreated - createdBefore;
        const after = await snapshot(`${flowId}:run-${r + 1}`, 500);
        const row = {
          run: r + 1,
          phase: r === 0 ? "cold" : "warm",
          fixture: result.fixture,
          job_ms: Math.round(result.jobMs),
          file_to_ready_ms: Math.round(result.inputMs),
          export_ms: Math.round(result.exportMs),
          ui: result.ui,
          export_ui: result.exportUi,
          backend: result.backend,
          workers_created_delta: createdDelta,
          output: result.output,
          after,
        };
        runs.push(row);
        if (!opts.json) {
          console.error(
            `[${flowId} run ${r + 1}/${opts.runs} ${row.phase}]`,
            `job=${row.job_ms}ms export=${row.export_ms}ms`,
            `ui_blocked=${row.ui.blocked_ms}ms longest=${row.ui.longest_task_ms}ms raf_max=${row.ui.max_raf_gap_ms}ms`,
            `workers=${after.workers_top}+${after.workers_nested} heap=${after.total_heap_mb}MB`,
            `footprint=${after.renderer_mb ?? "-"}+${after.gpu_mb ?? "-"}MB`,
            `valid=${row.output.valid}`,
          );
        }
      }
      // Reset and leave the tool in the same tab to measure retained resources & worker cleanup.
      await resetTool(page, flowId);
      await openToolInTab(page, idleTool);
      const afterLeave = await snapshot(`after-leave:${flowId}`, 1200);
      flowResults.push({
        id: flowId,
        name: FLOW_SPECS[flowId].name,
        category: FLOW_SPECS[flowId].category,
        baseline,
        runs,
        after_leave: afterLeave,
      });
    }
    // Keep the same document alive through the browser save grace period.
    cleanup = await page.evaluate(async () => {
      const { urls, downloads } = self.__perf;
      const exports = [...downloads].filter(([, d]) => d.confirmed);
      const pending = exports.filter(([url]) => urls.has(url));
      const before = urls.size;
      if (pending.length) await new Promise(resolve => setTimeout(resolve, 61_000));
      return {
        before, after: urls.size, matched: exports.length, pending: pending.length,
        remaining: exports.filter(([url]) => urls.has(url)).length,
        revocation_ms: exports.map(([, d]) => d.revoked_ms ?? null),
      };
    });
  } finally {
    cdp?.close();
    footprint.stop();
    await context?.close().catch(() => {});
    rmSync(profile, { recursive: true, force: true });
    await modelServer.close().catch(() => {});
    await appServer?.close().catch(() => {});
  }

  const summary = flowResults.map(summarizeFlow);
  const bottlenecks = detectBottlenecks(summary);
  const allOutputsValid = summary.length === opts.flows.length && summary.every(s => s.all_outputs_valid);
  const report = {
    timestamp: new Date().toISOString(),
    download_cleanup: cleanup,
    qa_run: qaRun,
    options: {
      flows: opts.flows,
      runs: opts.runs,
      port: opts.port,
      offWebgpu: opts.offWebgpu,
      soundOff: opts.soundOff,
      headed: opts.headed,
    },
    integrity: {
      all_outputs_valid: allOutputsValid,
      page_errors: pageErrors,
      external_blocked: externalBlocked,
      audit_events_count: auditEvents.length,
    },
    summary,
    bottlenecks,
    flows: flowResults,
  };

  mkdirSync(opts.out, { recursive: true });
  const jsonPath = path.join(opts.out, "report.json");
  const mdPath = path.join(opts.out, "report.md");
  writeFileSync(jsonPath, JSON.stringify(report, null, 2) + "\n");
  writeFileSync(mdPath, formatMarkdownReport(report));

  return { report, jsonPath, mdPath };
}

if (isMain(import.meta)) {
  const values = readArgs(null, import.meta, {
    flows: { type: "string" },
    runs: { type: "string" },
    out: { type: "string" },
    port: { type: "string" },
    base: { type: "string" },
    "off-webgpu": { type: "boolean" },
    "sound-off": { type: "boolean" },
    headed: { type: "boolean" },
    json: { type: "boolean" },
  });
  let opts;
  try { opts = parseOptions(values); } catch (error) { refuse(error.message, import.meta); }

  const { report, jsonPath, mdPath } = await runDiagnostic(opts);
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatMarkdownReport(report));
    console.log(`Evidence written to:\n  ${jsonPath}\n  ${mdPath}`);
  }
  const ok = report.integrity.all_outputs_valid &&
    report.integrity.page_errors.length === 0 &&
    report.integrity.external_blocked.length === 0;
  process.exitCode = ok ? 0 : 1;
}
