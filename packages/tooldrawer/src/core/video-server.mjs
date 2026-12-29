// The page that edits a video in a local browser, served to this computer only.
//
// Reachable at 127.0.0.1 on a random port, under a random secret folder. It
// answers GET for a fixed list of names: an empty page, the built runtime and
// the pinned model files. The video never passes through here. The browser
// opens it through the page's file input.
//
// The browser makes no outside requests. Node downloads and checks the models,
// and the worker's fetches for those exact addresses are pointed back here.
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { open, readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { missingRuntime, ToolError } from "./errors.mjs";
import { VIDEO_MODELS, announceVideoModels, videoModel } from "./video-assets.mjs";

const HOST = "127.0.0.1";
const CHUNK = 2 ** 20;
const SETTLE_MS = 2000; // How long close() waits for cancelled work to stop.
const SCRIPT = "text/javascript; charset=utf-8";
const RUNTIME = {
  "agent.js": SCRIPT,
  "inter.woff2": "font/woff2",
  "worker.js": SCRIPT,
  "transformers.min.js": SCRIPT,
  "ort.wasm.min.mjs": SCRIPT,
  "ort-wasm-simd-threaded.mjs": SCRIPT,
  "ort-wasm-simd-threaded.wasm": "application/wasm",
};
const runtimePath = name => fileURLToPath(new URL("../video-runtime/" + name, import.meta.url));
const INDEX = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>ToolDrawer Remove Fillers &amp; Pauses</title><link rel="icon" href="data:,"></head>
<body><input type="file" aria-label="Video"></body></html>
`;

// A browser that went away, which is not a fault in the model or the runtime.
const GONE = new Set(["ERR_STREAM_PREMATURE_CLOSE", "ERR_STREAM_DESTROYED", "EPIPE", "ECONNRESET", "ABORT_ERR"]);

// Runs in the worker ahead of its own code, so it must stay self-contained.
function useLocalModels(base, urls) {
  const request = self.fetch.bind(self);
  self.fetch = (input, init) => {
    const index = urls.indexOf(input?.url ?? String(input));
    if (index < 0) return request(input, init);
    // The worker gives up on a silent host after 12 seconds. Here silence means
    // Node is still downloading, and Node has its own limits. Pass on any other abort.
    const stop = new AbortController(), signal = init?.signal;
    const abort = () => { if (signal.reason?.code !== "timeout") stop.abort(signal.reason); };
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, { once: true });
    return request(base + "model/" + index, {
      cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer", signal: stop.signal,
    });
  };
  // The address changes every run, so a copy saved by the browser is never read
  // again. Node keeps the models.
  Object.defineProperty(self, "caches", { value: undefined, configurable: true });
}

function policyFor(base) {
  return {
    "content-security-policy": [
      "default-src 'none'",
      `script-src ${base} blob: 'wasm-unsafe-eval'`,
      `worker-src ${base} blob:`,
      `connect-src ${base} blob: data:`,
      "img-src blob: data:",
      "media-src blob:",
      "style-src 'unsafe-inline'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ].join("; "),
    // Isolation gives WebAssembly its threads. Workers need it on their own response.
    "cross-origin-opener-policy": "same-origin",
    "cross-origin-embedder-policy": "require-corp",
    "cross-origin-resource-policy": "same-origin",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "cache-control": "no-store",
  };
}

function* chunks(bytes) {
  for (let at = 0; at < bytes.length; at += CHUNK) yield bytes.subarray(at, at + CHUNK);
}

async function checkRuntime() {
  for (const name of Object.keys(RUNTIME)) {
    const info = await stat(runtimePath(name)).catch(() => null);
    if (!info?.isFile()) throw missingRuntime("video editor", name);
  }
}

/**
 * Starts the server. `url` ends in "/", and `./agent.js` can be imported from
 * the page there. `error()` is the first failure that explains a failed job, or
 * null. `close()` stops the server, its transfers and any model download.
 */
export async function startVideoServer({ tool, offline = false, signal, onProgress } = {}) {
  signal?.throwIfAborted();
  const inJob = AsyncLocalStorage.snapshot();
  await checkRuntime();
  const workerCode = await readFile(runtimePath("worker.js"), "utf8");

  const secret = randomBytes(32).toString("base64url"), secretBytes = Buffer.from(secret);
  const stopped = new AbortController();
  const models = new Map(), active = new Set();
  let failure = null, closing = null, announced = null, host, policy, workerBytes;

  const failed = error => {
    if (!stopped.signal.aborted && !signal?.aborted) failure ??= error;
  };

  // Each model is prepared once, however often the page asks. A failure stays:
  // videoModel has already done its own retries.
  function model(index) {
    if (!models.has(index)) {
      const work = inJob(async () => {
        await (announced ??= announceVideoModels({ tool, offline, onProgress, signal: stopped.signal }));
        return videoModel(VIDEO_MODELS[index], { tool, offline, onProgress, signal: stopped.signal });
      });
      work.catch(failed);
      models.set(index, work);
    }
    return models.get(index);
  }

  function refuse(res, status, headers) {
    res.writeHead(status, { ...policy, ...headers, "content-length": 0 }).end();
  }

  async function sendBytes(res, type, bytes) {
    res.writeHead(200, { ...policy, "content-type": type, "content-length": bytes.length });
    await pipeline(Readable.from(chunks(bytes)), res);
  }

  async function sendFile(res, type, path, expected) {
    const file = await open(path, "r");
    try {
      const info = await file.stat();
      if (!info.isFile() || (expected !== undefined && info.size !== expected)) {
        throw new ToolError("A saved video model changed while it was in use.", { code: "cache_error", hint: "Run the command again." });
      }
      if (res.destroyed) return;
      res.writeHead(200, { ...policy, "content-type": type, "content-length": info.size });
      await pipeline(file.createReadStream({ highWaterMark: CHUNK, autoClose: false }), res);
    } finally {
      await file.close();
    }
  }

  async function sendModel(res, index) {
    let saved;
    try {
      saved = await model(index);
    } catch {
      // Below 500, so the worker reports it now and does not try again.
      if (!res.destroyed) refuse(res, 424);
      return;
    }
    if (res.destroyed) return;
    const type = "application/octet-stream", { bytes } = VIDEO_MODELS[index];
    if (saved.path) return sendFile(res, type, saved.path, bytes);
    if (saved.bytes?.length !== bytes) throw new ToolError("A video model has an unexpected size.", { code: "model_error", hint: "Run the command again." });
    return sendBytes(res, type, saved.bytes);
  }

  // The name after the secret folder, or null. Compared as sent: nothing is
  // decoded or resolved, so a path cannot climb out of the list.
  function requested(req) {
    if (req.headers.host !== host) return null; // A web page that renamed itself to this address.
    const path = req.url.split("?", 1)[0];
    const given = Buffer.from(path.slice(1, secret.length + 1));
    if (path[0] !== "/" || path[secret.length + 1] !== "/") return null;
    if (given.length !== secretBytes.length || !timingSafeEqual(given, secretBytes)) return null;
    return path.slice(secret.length + 2);
  }

  async function answer(req, res) {
    const name = requested(req);
    if (name === null) return refuse(res, 404, { connection: "close" });
    if (req.method !== "GET") return refuse(res, 405, { allow: "GET", connection: "close" });
    if (req.headers["transfer-encoding"] || Number(req.headers["content-length"] ?? 0) !== 0) {
      return refuse(res, 400, { connection: "close" });
    }
    if (name === "") return sendBytes(res, "text/html; charset=utf-8", Buffer.from(INDEX));
    if (name === "worker.js") return sendBytes(res, SCRIPT, workerBytes);
    if (Object.hasOwn(RUNTIME, name)) return sendFile(res, RUNTIME[name], runtimePath(name));
    const index = /^model\/(0|[1-9]\d{0,5})$/.exec(name)?.[1];
    if (index !== undefined && Number(index) < VIDEO_MODELS.length) return sendModel(res, Number(index));
    return refuse(res, 404);
  }

  const server = createServer((req, res) => {
    const work = answer(req, res).catch(error => {
      if (!GONE.has(error?.code)) failed(error);
      if (res.headersSent) res.destroy();
      else if (!res.destroyed) refuse(res, 424);
    });
    active.add(work);
    work.finally(() => active.delete(work));
  });

  const onAbort = () => { close(); };
  function close() {
    return closing ??= (async () => {
      signal?.removeEventListener("abort", onAbort);
      stopped.abort();
      const ended = new Promise(resolve => server.close(resolve));
      server.closeAllConnections();
      await ended;
      let timer;
      const late = new Promise(resolve => { timer = setTimeout(resolve, SETTLE_MS); });
      await Promise.race([Promise.allSettled([...models.values(), ...active]), late]);
      clearTimeout(timer);
      models.clear();
    })();
  }

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, HOST, () => { server.off("error", reject); resolve(); });
  }).catch(error => {
    throw new ToolError("Could not start the local video editor.", {
      code: "server_error", hint: "Let Node open a port on 127.0.0.1, then run the command again.", cause: error,
    });
  });
  server.on("error", failed);
  host = `${HOST}:${server.address().port}`;
  const url = `http://${host}/${secret}/`;
  policy = policyFor(url);
  workerBytes = Buffer.from(`(${useLocalModels})(${JSON.stringify(url)}, ${JSON.stringify(VIDEO_MODELS.map(({ url }) => url))});\n${workerCode}`);

  if (signal?.aborted) {
    await close();
    signal.throwIfAborted();
  }
  signal?.addEventListener("abort", onAbort, { once: true });
  return { url, close, error: () => failure };
}
