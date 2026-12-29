// The page that reframes a video in a local browser, served to this computer
// only. It works like video-server.mjs: 127.0.0.1 on a random port, under a
// random secret folder, answering GET for a fixed list of names. The video
// never passes through here. The browser opens it through the page's file input.
//
// The browser makes no outside requests. Node downloads and checks the models,
// and the worker's fetches for those exact addresses are pointed back here.
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { open, readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { ToolError } from "./errors.mjs";
import { coded } from "./reasons.mjs";
import { IN_CHECKOUT, announceReframeModels, reframeModel, reframeModels } from "./reframe-assets.mjs";

const HOST = "127.0.0.1";
const CHUNK = 2 ** 20;
const SETTLE_MS = 2000; // How long close() waits for cancelled work to stop.
const SCRIPT = "text/javascript; charset=utf-8";
const AGENT = "reframe-agent.js", WORKER = "reframe-worker.js";
const RUNTIME = {
  [AGENT]: SCRIPT,
  [WORKER]: SCRIPT,
  "ort.wasm.min.mjs": SCRIPT,
  "ort-wasm-simd-threaded.mjs": SCRIPT,
  "ort-wasm-simd-threaded.wasm": "application/wasm",
};
// The runtime that can also use the graphics card. A build without it still works,
// on the processor. Either entry runs the .jspi files: ort.jspi.min.mjs finds them
// by itself, and ort.webgpu.min.mjs has to be given their addresses. The asyncify
// files it would look for otherwise are never served.
const GPU_ENTRIES = { "ort.jspi.min.mjs": SCRIPT, "ort.webgpu.min.mjs": SCRIPT };
const GPU_RUNTIME = {
  "ort-wasm-simd-threaded.jspi.mjs": SCRIPT,
  "ort-wasm-simd-threaded.jspi.wasm": "application/wasm",
};
const TYPES = { ...RUNTIME, ...GPU_ENTRIES, ...GPU_RUNTIME };
// The package's own copy, then the website's build in a checkout.
const RUNTIME_DIRS = ["../video-runtime/", ...IN_CHECKOUT ? ["../../../../public/edit-video-runtime/"] : []]
  .map(place => fileURLToPath(new URL(place, import.meta.url)));
const INDEX = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>ToolDrawer Reframe Video</title><link rel="icon" href="data:,"></head>
<body><input type="file" aria-label="Video"></body></html>
`;

// A browser that went away, which is not a fault in the model or the runtime.
const GONE = new Set(["ERR_STREAM_PREMATURE_CLOSE", "ERR_STREAM_DESTROYED", "EPIPE", "ECONNRESET", "ABORT_ERR"]);

// Runs in the worker ahead of its own code, so it must stay self-contained.
// `local` maps each publisher's address to the checked copy served here.
function useLocalModels(local) {
  const request = self.fetch.bind(self);
  self.fetch = (input, init) => {
    const url = input?.url ?? String(input);
    if (!Object.hasOwn(local, url)) return request(input, init);
    // The worker gives up on a silent host after a few seconds. Here silence means
    // Node is still downloading, and Node has its own limits. Pass on any other abort.
    const stop = new AbortController(), signal = init?.signal;
    const abort = () => { if (signal.reason?.code !== "timeout") stop.abort(signal.reason); };
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, { once: true });
    // Nothing arrives here until Node has the whole file, and the page takes three
    // quiet minutes for a hang. This tells it that the worker is only waiting.
    const beat = setInterval(() => self.postMessage({ beat: true }), 30_000);
    return request(local[url], { cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer", signal: stop.signal })
      .finally(() => clearInterval(beat));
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

const present = (dir, names) => Promise.all(names.map(name => stat(join(dir, name)).then(info => info.isFile(), () => false)));

// The first folder that holds every file, so one run never mixes two builds.
async function findRuntime(names, dirs) {
  let missing;
  for (const dir of dirs) {
    const found = await present(dir, names);
    if (found.every(Boolean)) return dir;
    missing ??= names[found.indexOf(false)];
  }
  throw coded(new ToolError(`The video reframer is missing a file: ${missing}`, {
    code: "runtime_missing", hint: "Reinstall the tooldrawer package.",
  }), "module_load_failed");
}

// The files for the graphics card, all or nothing: half a runtime helps nobody.
async function findGpuRuntime(dir) {
  const files = Object.keys(GPU_RUNTIME), entries = Object.keys(GPU_ENTRIES);
  const [whole, starts] = await Promise.all([present(dir, files), present(dir, entries)]);
  return whole.every(Boolean) && starts.some(Boolean) ? [...files, ...entries.filter((_, i) => starts[i])] : [];
}

/**
 * Starts the server. `url` ends in "/", and `./reframe-agent.js` can be imported
 * from the page there. `mode: "fit"` needs no analysis, so no model is read,
 * downloaded or served. Otherwise each model is prepared when the worker asks,
 * after the page has checked the video. Offline, all of them must be here now.
 * `gpu` says whether the runtime for the graphics card is served as well.
 *
 * `onFailure` gets the first model or file that could not be served. `close()`
 * stops the server, its transfers and any download. `runtimeDirs` and `origins`
 * replace the built files and the pins in tests.
 */
export async function startReframeServer({
  mode = "auto", needsAnalysis = mode !== "fit", analysisBytes = null, offline = false, signal, onProgress, onFailure = () => {}, runtimeDirs = RUNTIME_DIRS, origins,
} = {}) {
  signal?.throwIfAborted();
  const analysisBuf = Buffer.isBuffer(analysisBytes)
    ? analysisBytes
    : ArrayBuffer.isView(analysisBytes)
      ? Buffer.from(analysisBytes.buffer, analysisBytes.byteOffset, analysisBytes.byteLength)
      : null;
  const inJob = AsyncLocalStorage.snapshot(), analyze = Boolean(needsAnalysis) && !analysisBuf;
  const needed = analyze ? Object.keys(RUNTIME) : [AGENT];
  const dir = await findRuntime(needed, runtimeDirs);
  const forCard = analyze ? await findGpuRuntime(dir) : [], served = [...needed, ...forCard];
  // The page checks the video before asking for models. Keep that order
  // offline too, so a bad input never sends someone to fill the cache.
  const files = new Map((analyze ? await reframeModels(origins) : []).map(model => [model.name, model]));
  const workerCode = analyze ? await readFile(join(dir, WORKER), "utf8") : "";

  const secret = randomBytes(32).toString("base64url"), secretBytes = Buffer.from(secret);
  const stopped = new AbortController();
  const models = new Map(), active = new Set();
  let told = false, closing = null, announced = null, host, policy, workerBytes;

  const failed = error => {
    if (told || stopped.signal.aborted || signal?.aborted) return;
    told = true;
    onFailure(error);
  };

  // Each model is prepared once, however often the page asks. A failure stays:
  // reframeModel has already done its own retries.
  function model(name) {
    if (!models.has(name)) {
      const work = inJob(async () => {
        await (announced ??= announceReframeModels([...files.values()], { offline, onProgress, signal: stopped.signal }));
        return reframeModel(files.get(name), { offline, onProgress, signal: stopped.signal });
      });
      work.catch(failed);
      models.set(name, work);
    }
    return models.get(name);
  }

  function refuse(res, status, headers) {
    res.writeHead(status, { ...policy, ...headers, "content-length": 0 }).end();
  }

  async function sendBytes(res, type, bytes) {
    res.writeHead(200, { ...policy, "content-type": type, "content-length": bytes.length });
    await pipeline(Readable.from(chunks(bytes)), res);
  }

  async function sendFile(res, type, path) {
    const file = await open(path, "r");
    try {
      const { size } = await file.stat();
      if (res.destroyed) return;
      res.writeHead(200, { ...policy, "content-type": type, "content-length": size });
      await pipeline(file.createReadStream({ highWaterMark: CHUNK, autoClose: false }), res);
    } finally {
      await file.close();
    }
  }

  // The bytes whose hash was just checked, not a second read of the file.
  async function sendModel(res, name) {
    let saved;
    try {
      saved = await model(name);
    } catch {
      // Below 500, so the worker reports it now and does not try again.
      if (!res.destroyed) refuse(res, 424);
      return;
    }
    if (!res.destroyed) await sendBytes(res, "application/octet-stream", saved.bytes);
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
    if (name === "analysis.json") {
      return analysisBuf ? sendBytes(res, "application/json; charset=utf-8", analysisBuf) : refuse(res, 404);
    }
    if (served.includes(name)) {
      return name === WORKER ? sendBytes(res, SCRIPT, workerBytes) : sendFile(res, TYPES[name], join(dir, name));
    }
    const wanted = name.startsWith("models/") && name.slice("models/".length);
    return files.has(wanted) ? sendModel(res, wanted) : refuse(res, 404);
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
    throw new ToolError("Could not start the local video reframer.", { code: "server_error", cause: error });
  });
  server.on("error", failed);
  host = `${HOST}:${server.address().port}`;
  const url = `http://${host}/${secret}/`;
  policy = policyFor(url);
  const local = Object.fromEntries([...files.values()].map(file => [file.url, `${url}models/${file.name}`]));
  workerBytes = Buffer.from(`(${useLocalModels})(${JSON.stringify(local)});\n${workerCode}`);

  if (signal?.aborted) {
    await close();
    signal.throwIfAborted();
  }
  signal?.addEventListener("abort", onAbort, { once: true });
  return { url, close, gpu: forCard.length > 0 };
}
