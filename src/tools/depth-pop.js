import { el, button, line, save, select, scrollSafe } from "./controls.js";
import { raster, png, reportOnce, fault, markReported } from "./local-vision.js";
import { assetBase } from "./asset-base.js";
import { claim, keep, prepare } from "./warm.js";
import { modelTimer, setBackend } from "../ui/metrics.js";
import { modelLabels } from "../telemetry/vocab.js";

const REPO = "onnx-community/depth-anything-v2-small";
const MODEL_URL =
  "https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/4472b7362082ad9968fee890ca0f1e5aca36b93d/onnx/model_quantized.onnx";
const MODEL_SHA256 = "fcf51f1b230362b28690bb9d1809bf0431f29cad20534e3f589bd7285547f20d";
const MODEL_BYTES = 27258801;
const ORT = "onnxruntime-web@1.23.2";
const BACKEND = "wasm";
const WAIT_MS = 90000;
const DOWNLOAD_WAIT_MS = 600000;
const MAX_SIDE = 448;
const VIEW_SIDE = 960;

export const DEPTH_SAMPLES = [
  { id: "dog", label: "Forest Dog", path: "examples/depth/dog.webp", file: "Forest-dog.webp" },
  { id: "alley", label: "Lantern Alley", path: "examples/depth/alley.webp", file: "Lantern-alley.webp" },
  { id: "cafe", label: "Café Balcony", path: "examples/depth/cafe.webp", file: "Cafe-balcony.webp" },
  { id: "scooter", label: "Coastal Scooter", path: "examples/depth/scooter.webp", file: "Coastal-scooter.webp" },
];

const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
const stem = (name) => String(name || "photo").replace(/\.[^.]+$/, "") || "photo";

// Self-contained worker serialized via toString(): no imports or outer references.
function depthWorker() {
  let session, loading, step, ran = false;
  const cdn = "https://cdn.jsdelivr.net/npm/";
  const mark = (stage, extra) => self.postMessage({ load: stage, ...extra });

  async function verified(url, sha256, expectedBytes, cachedOnly) {
    let cache;
    step = "model_cache";
    try {
      cache = await caches.open("tooldrawer-compact-v1");
    } catch {}
    const found = await cache?.match(url).catch(() => null);
    if (!found && cachedOnly) throw Error("Not cached");
    mark("start");
    mark(found ? "cache_hit" : "cache_miss");
    step = "model_fetch";
    if (!found) mark("fetch_start");
    const response = found || (await fetch(url, { credentials: "omit" }));
    if (!response.ok) throw Object.assign(Error("Model unavailable. Check your connection and retry."), { status: response.status });
    const bytes = new Uint8Array(await response.arrayBuffer());
    mark("fetch_done", { bytes_mb: Math.ceil(bytes.byteLength / 1e6) });
    step = "model_verify";
    if (expectedBytes && bytes.byteLength !== expectedBytes) {
      await cache?.delete(url).catch(() => {});
      throw Object.assign(Error("Incomplete model download. Try again."), { code: "size_mismatch" });
    }
    if (self.crypto?.subtle) {
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      const hex = Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, "0")).join("");
      if (hex !== sha256) {
        await cache?.delete(url).catch(() => {});
        throw Object.assign(Error("Incomplete model download. Try again."), { code: "hash_mismatch" });
      }
    }
    mark("verify_done");
    if (cache && !found) await cache.put(url, new Response(bytes)).catch(() => {});
    step = "model_session";
    return bytes;
  }

  async function ensure(cfg, cachedOnly) {
    if (session) return session;
    const bytes = await verified(cfg.url, cfg.sha256, cfg.bytes, cachedOnly);
    const base = cdn + "onnxruntime-web@1.23.2/dist/";
    const ort = await import(base + "ort.wasm.min.mjs");
    ort.env.wasm.wasmPaths = base;
    ort.env.wasm.numThreads = 1;
    const s = await ort.InferenceSession.create(bytes, { executionProviders: ["wasm"] });
    mark("session_created");
    session = { ort, s };
    return session;
  }

  self.onmessage = async ({ data }) => {
    try {
      if (!session) {
        loading ||= ensure(data.cfg, !!data.prepare).catch((e) => {
          loading = null;
          throw e;
        });
        await loading;
        mark("ready");
      }
      if (data.prepare) return self.postMessage({ ready: true });
      step = "model_infer";
      const { ort, s } = session;
      const { width, height, pixels } = data;
      const n = width * height;
      const mean = [0.485, 0.456, 0.406];
      const std = [0.229, 0.224, 0.225];
      const tensor = new Float32Array(3 * n);
      for (let i = 0; i < n; i++) {
        const p = i * 4;
        tensor[i] = (pixels[p] / 255 - mean[0]) / std[0];
        tensor[n + i] = (pixels[p + 1] / 255 - mean[1]) / std[1];
        tensor[2 * n + i] = (pixels[p + 2] / 255 - mean[2]) / std[2];
      }
      const out = await s.run({ pixel_values: new ort.Tensor("float32", tensor, [1, 3, height, width]) });
      const depth = out.predicted_depth;
      const [_, dh, dw] = depth.dims;
      const values = new Float32Array(depth.data);
      if (!ran) {
        ran = true;
        mark("first_output");
      }
      self.postMessage({ width: dw, height: dh, values }, [values.buffer]);
    } catch (error) {
      if (!(data.prepare && error?.message === "Not cached")) {
        self.postMessage({
          fail: {
            stage: step || "model_infer",
            name: error?.name || "Error",
            message: error?.message || String(error),
            status: error?.status,
            code: error?.code,
          },
        });
      }
      self.postMessage({ error: error?.message || String(error) });
    }
  };
}

const loads = new WeakMap();

function watchLoad(worker) {
  let timer, attempt = 0, last, ready = false;
  const labels = modelLabels(REPO, "q8", ORT);
  const state = {
    cancel() {
      if (!ready) timer?.mark("cancelled", { tool: "depth-pop" });
    },
    lost(err) {
      try {
        const stage = ready
          ? "model_infer"
          : !last || ["start", "cache_miss", "fetch_start"].includes(last)
            ? "model_fetch"
            : last === "fetch_done"
              ? "model_verify"
              : "model_session";
        if (timer && !ready) timer.fail(err, stage, { tool: "depth-pop" });
        else reportOnce(ready ? "model_infer" : "worker", err, { tool: "depth-pop", model_id: "vision", backend: BACKEND });
        ready = true;
        state.reported = true;
      } catch {}
    },
  };
  try {
    worker.addEventListener("message", ({ data }) => {
      try {
        if (data?.load) {
          if (data.load === "start") {
            timer = modelTimer("vision", { backend: BACKEND, attempt: Math.min(10, ++attempt), ...labels });
            ready = false;
          }
          if (data.load === "session_created") setBackend(BACKEND, undefined, "depth-pop");
          if (data.load === "ready") ready = true;
          last = data.load;
          timer?.mark(data.load, { tool: "depth-pop", bytes_mb: data.bytes_mb });
        } else if (data?.fail) {
          const { stage, ...err } = data.fail;
          if (timer && !ready && stage !== "model_infer") timer.fail(err, stage, { tool: "depth-pop" });
          else reportOnce(stage === "model_infer" ? "model_infer" : stage, err, { tool: "depth-pop", model_id: "vision", backend: BACKEND, attempt });
          if (!ready) timer = undefined;
          state.reported = true;
        }
      } catch {}
    });
    loads.set(worker, state);
  } catch {}
  return state;
}

function spawn() {
  const url = URL.createObjectURL(new Blob(["(" + depthWorker.toString() + ")()"], { type: "text/javascript" }));
  try {
    const worker = new Worker(url, { type: "module" });
    watchLoad(worker);
    return worker;
  } catch (error) {
    reportOnce("worker", error, { tool: "depth-pop", model_id: "vision", backend: BACKEND });
    throw error;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function prepareDepthPop() {
  prepare("depth-pop", spawn, {
    prepare: true,
    cfg: { url: MODEL_URL, sha256: MODEL_SHA256, bytes: MODEL_BYTES },
  });
}

// Compute robust [0..255] depth bytes (255 = nearest, 0 = farthest) and spread metric.
export function normalizeDepth(values) {
  const n = values.length;
  if (!n) return { bytes: new Uint8Array(0), spread: 0 };
  const stride = Math.max(1, Math.floor(n / 4096));
  const sample = [];
  for (let i = 0; i < n; i += stride) {
    const v = values[i];
    if (Number.isFinite(v)) sample.push(v);
  }
  if (!sample.length) return { bytes: new Uint8Array(n), spread: 0 };
  sample.sort((a, b) => a - b);
  const lo = sample[Math.floor(sample.length * 0.015)];
  const hi = sample[Math.min(sample.length - 1, Math.floor(sample.length * 0.985))];
  const span = hi - lo;
  const bytes = new Uint8Array(n);
  if (!(span > 1e-6)) return { bytes, spread: 0 };
  for (let i = 0; i < n; i++) {
    bytes[i] = Math.round(clamp((values[i] - lo) / span) * 255);
  }
  return { bytes, spread: span };
}

function fit14(w, h) {
  const scale = Math.min(1, MAX_SIDE / Math.max(w, h));
  const snap = (v) => Math.max(140, Math.min(MAX_SIDE, Math.round((v * scale) / 14) * 14));
  return [snap(w), snap(h)];
}

async function estimateDepth(ctx, photoCanvas) {
  const { signal } = ctx;
  signal.throwIfAborted();
  const [inW, inH] = fit14(photoCanvas.width, photoCanvas.height);
  const small = el("canvas");
  small.width = inW;
  small.height = inH;
  const sg = small.getContext("2d", { willReadFrequently: true });
  sg.imageSmoothingQuality = "high";
  sg.drawImage(photoCanvas, 0, 0, inW, inH);
  const pixels = new Uint8ClampedArray(sg.getImageData(0, 0, inW, inH).data);
  small.width = small.height = 0;

  let w = claim("depth-pop");
  let kept = false;
  try {
    ctx.status("Preparing Depth Anything V2 on this device…");
    try {
      w ||= spawn();
    } catch {
      throw Error("Local processing is blocked here. Open this tool in your browser.");
    }
    const watched = loads.get(w);
    if (watched) watched.reported = false;

    const result = await new Promise((resolve, reject) => {
      let timeout;
      const fail = (cause) => {
        loads.get(w)?.lost(cause?.type === "error" ? cause : fault("timeout", "TimeoutError"));
        reject(markReported(Error("Local model unavailable. Check your connection or try a different browser.")));
      };
      const known = (error) => (loads.get(w)?.reported ? markReported(error) : error);
      const abort = () => reject(signal.reason);
      const arm = (ms) => {
        clearTimeout(timeout);
        timeout = setTimeout(() => fail(), ms);
      };
      const onMessage = ({ data }) => {
        if (data?.load) {
          arm(data.load === "fetch_start" ? DOWNLOAD_WAIT_MS : WAIT_MS);
          if (data.load === "fetch_start") ctx.status("Downloading Depth Anything V2 (27 MB)…");
          if (data.load === "verify_done") ctx.status("Starting depth model…");
          if (data.load === "ready") ctx.status("Building 3D depth mesh…");
          return;
        }
        if (data?.fail) return;
        done();
        if (data?.error) reject(known(Error(data.error)));
        else resolve(data);
      };
      const done = () => {
        clearTimeout(timeout);
        signal.removeEventListener("abort", abort);
        w.removeEventListener("message", onMessage);
        w.removeEventListener("error", fail);
        w.removeEventListener("messageerror", fail);
      };
      signal.addEventListener("abort", abort, { once: true });
      w.addEventListener("message", onMessage);
      w.addEventListener("error", fail);
      w.addEventListener("messageerror", fail);
      arm(WAIT_MS);
      w.postMessage(
        {
          width: inW,
          height: inH,
          pixels,
          cfg: { url: MODEL_URL, sha256: MODEL_SHA256, bytes: MODEL_BYTES },
        },
        [pixels.buffer],
      );
    });
    signal.throwIfAborted();
    keep("depth-pop", w);
    kept = true;
    return result;
  } finally {
    if (w && !kept) {
      loads.get(w)?.cancel();
      w.terminate();
    }
  }
}

// Upsample depth map to display dimensions and compute a gently smoothed copy
// for the 3D mesh so surfaces stay silky without jagged stairstepping.
function upsampleDepth(bytes, dw, dh, outW, outH) {
  const c = el("canvas");
  c.width = dw;
  c.height = dh;
  const g = c.getContext("2d");
  const img = g.createImageData(dw, dh);
  for (let i = 0; i < bytes.length; i++) {
    const v = bytes[i];
    const p = i * 4;
    img.data[p] = v;
    img.data[p + 1] = v;
    img.data[p + 2] = v;
    img.data[p + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const out = el("canvas");
  out.width = outW;
  out.height = outH;
  const og = out.getContext("2d", { willReadFrequently: true });
  og.imageSmoothingEnabled = true;
  og.imageSmoothingQuality = "high";
  og.drawImage(c, 0, 0, outW, outH);
  c.width = c.height = 0;
  const data = og.getImageData(0, 0, outW, outH).data;
  const map = new Uint8Array(outW * outH);
  for (let i = 0; i < map.length; i++) map[i] = data[i * 4];
  return { canvas: out, map };
}

// Extend background colors slightly behind steep foreground edges so tilted
// depth-cliff triangles reveal clean background instead of smeared foreground.
function buildBackgroundExtendedPhoto(photoData, depthMap, width, height) {
  const out = new Uint8ClampedArray(photoData.data);
  const bgDepth = new Uint8Array(depthMap);
  const next = new Uint8ClampedArray(out.length);
  const nextDepth = new Uint8Array(bgDepth.length);
  const passes = 6;
  const dirs = [
    [-2, 0], [2, 0], [0, -2], [0, 2],
    [-2, -2], [2, -2], [-2, 2], [2, 2],
  ];
  for (let pass = 0; pass < passes; pass++) {
    next.set(out);
    nextDepth.set(bgDepth);
    for (let y = 2; y < height - 2; y++) {
      const row = y * width;
      for (let x = 2; x < width - 2; x++) {
        const idx = row + x;
        const d0 = bgDepth[idx];
        let bestD = d0;
        let bestIdx = -1;
        for (let k = 0; k < dirs.length; k++) {
          const ni = (y + dirs[k][1]) * width + (x + dirs[k][0]);
          const nd = bgDepth[ni];
          if (nd + 14 < bestD) {
            bestD = nd;
            bestIdx = ni;
          }
        }
        if (bestIdx >= 0) {
          const p = idx * 4;
          const q = bestIdx * 4;
          next[p] = out[q];
          next[p + 1] = out[q + 1];
          next[p + 2] = out[q + 2];
          nextDepth[idx] = bestD;
        }
      }
    }
    out.set(next);
    bgDepth.set(nextDepth);
  }
  const c = el("canvas");
  c.width = width;
  c.height = height;
  c.getContext("2d").putImageData(new ImageData(out, width, height), 0, 0);
  return c;
}

// Real 3D WebGL perspective depth-mesh renderer with Z-buffer occlusion and
// background-extended cliff handling (zero double-edge ghosting).
function createWebGL3DMesh(width, height, photoCanvas, bgPhotoCanvas, depthMap) {
  const glCanvas = el("canvas");
  glCanvas.width = width;
  glCanvas.height = height;
  const gl = glCanvas.getContext("webgl", {
    preserveDrawingBuffer: true,
    premultipliedAlpha: false,
    antialias: true,
    depth: true,
  });
  if (!gl) return null;

  const cols = 200;
  const rows = Math.max(110, Math.round((cols * height) / width));
  const vertCount = (cols + 1) * (rows + 1);
  // 4 floats per vertex: u, v, depth (0..1), cliff (0..1 steepness of silhouette edge)
  const verts = new Float32Array(vertCount * 4);
  const sampleD = (u, v) => {
    const px = clamp(Math.round(u * (width - 1)), 0, width - 1);
    const py = clamp(Math.round(v * (height - 1)), 0, height - 1);
    return depthMap[py * width + px] / 255;
  };
  const rawD = new Float32Array(vertCount);
  for (let r = 0; r <= rows; r++) {
    const v = r / rows;
    for (let c = 0; c <= cols; c++) {
      rawD[r * (cols + 1) + c] = sampleD(c / cols, v);
    }
  }
  // Light edge-preserving smoothing on the mesh vertices prevents noise spikes.
  const smoothD = new Float32Array(vertCount);
  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c <= cols; c++) {
      const i = r * (cols + 1) + c;
      const d0 = rawD[i];
      let sum = d0 * 2;
      let wSum = 2;
      for (let dr = -1; dr <= 1; dr++) {
        const rr = clamp(r + dr, 0, rows);
        for (let dc = -1; dc <= 1; dc++) {
          if (!dr && !dc) continue;
          const cc = clamp(c + dc, 0, cols);
          const dn = rawD[rr * (cols + 1) + cc];
          const diff = Math.abs(dn - d0);
          const w = diff < 0.08 ? 1 - diff * 8 : 0.05;
          sum += dn * w;
          wSum += w;
        }
      }
      smoothD[i] = sum / wSum;
    }
  }

  for (let r = 0; r <= rows; r++) {
    const v = r / rows;
    for (let c = 0; c <= cols; c++) {
      const i = r * (cols + 1) + c;
      const d = smoothD[i];
      const dl = smoothD[r * (cols + 1) + Math.max(0, c - 1)];
      const dr = smoothD[r * (cols + 1) + Math.min(cols, c + 1)];
      const du = smoothD[Math.max(0, r - 1) * (cols + 1) + c];
      const dd = smoothD[Math.min(rows, r + 1) * (cols + 1) + c];
      const grad = Math.max(Math.abs(dr - dl), Math.abs(dd - du));
      const cliff = clamp((grad - 0.045) * 9);
      const o = i * 4;
      verts[o] = c / cols;
      verts[o + 1] = v;
      verts[o + 2] = d;
      verts[o + 3] = cliff;
    }
  }

  // Use 32-bit indices if supported, else keep grid under 65535 vertices (168*126 = 21k fits Uint16!).
  const indices = new Uint16Array(cols * rows * 6);
  let ptr = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const a = r * (cols + 1) + c;
      const b = a + 1;
      const d = a + (cols + 1);
      const e = d + 1;
      // Split each quad along the flatter depth diagonal for cleaner silhouettes.
      if (Math.abs(smoothD[a] - smoothD[e]) <= Math.abs(smoothD[b] - smoothD[d])) {
        indices[ptr++] = a;
        indices[ptr++] = d;
        indices[ptr++] = e;
        indices[ptr++] = a;
        indices[ptr++] = e;
        indices[ptr++] = b;
      } else {
        indices[ptr++] = a;
        indices[ptr++] = d;
        indices[ptr++] = b;
        indices[ptr++] = b;
        indices[ptr++] = d;
        indices[ptr++] = e;
      }
    }
  }

  const vsSrc = `
    attribute vec4 aVert;
    uniform float uAspect;
    uniform float uDepthScale;
    uniform vec2 uAngle;
    uniform float uZoom;
    varying vec2 vUv;
    varying float vCliff;
    varying float vDepth;
    void main() {
      vUv = aVert.xy;
      vDepth = aVert.z;
      vCliff = aVert.w;

      // Project each pixel onto a true 3D frustum surface so depth changes
      // scale realistically with perspective rather than flat orthographic shear.
      float camDist = 2.6;
      float zLocal = (aVert.z - 0.42) * uDepthScale;
      float rayScale = (camDist - zLocal) / camDist;
      vec3 pos = vec3(
        (aVert.x - 0.5) * 2.0 * uAspect * rayScale,
        (0.5 - aVert.y) * 2.0 * rayScale,
        zLocal
      );

      // Orbit the camera smoothly around the subject focal plane (z = 0).
      float cy = cos(uAngle.x), sy = sin(uAngle.x);
      float cx = cos(uAngle.y), sx = sin(uAngle.y);
      // Yaw around Y
      vec3 r1 = vec3(pos.x * cy + pos.z * sy, pos.y, -pos.x * sy + pos.z * cy);
      // Pitch around X
      vec3 r2 = vec3(r1.x, r1.y * cx - r1.z * sx, r1.y * sx + r1.z * cx);

      float viewZ = camDist - r2.z;
      float projScale = (camDist * uZoom) / max(0.35, viewZ);
      vec2 ndc = vec2((r2.x / uAspect) * projScale, r2.y * projScale);
      float ndcZ = clamp(0.5 - r2.z * 0.45, -0.99, 0.99);
      gl_Position = vec4(ndc, ndcZ, 1.0);
    }
  `;

  const fsSrc = `
    precision mediump float;
    uniform sampler2D uPhoto;
    uniform sampler2D uPhotoBg;
    varying vec2 vUv;
    varying float vCliff;
    varying float vDepth;
    void main() {
      vec4 sharp = texture2D(uPhoto, vUv);
      vec4 bgFill = texture2D(uPhotoBg, vUv);
      // Stretched depth cliffs reveal background color with subtle soft shading
      // instead of smearing the foreground subject's outline.
      float k = smoothstep(0.18, 0.72, vCliff);
      vec3 col = mix(sharp.rgb, bgFill.rgb * 0.96, k);
      gl_FragColor = vec4(col, 1.0);
    }
  `;

  function compile(type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }
  const vs = compile(gl.VERTEX_SHADER, vsSrc);
  const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
  if (!vs || !fs) return null;
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;

  const vbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
  const ibo = gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);

  const loc = gl.getAttribLocation(prog, "aVert");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, 0, 0);

  function loadTex(unit, source) {
    const tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    return tex;
  }
  const tPhoto = loadTex(0, photoCanvas);
  const tBg = loadTex(1, bgPhotoCanvas);

  gl.useProgram(prog);
  gl.uniform1i(gl.getUniformLocation(prog, "uPhoto"), 0);
  gl.uniform1i(gl.getUniformLocation(prog, "uPhotoBg"), 1);
  const uAspect = gl.getUniformLocation(prog, "uAspect");
  const uDepthScale = gl.getUniformLocation(prog, "uDepthScale");
  const uAngle = gl.getUniformLocation(prog, "uAngle");
  const uZoom = gl.getUniformLocation(prog, "uZoom");
  gl.uniform1f(uAspect, width / height);
  gl.enable(gl.DEPTH_TEST);
  gl.depthFunc(gl.LEQUAL);
  gl.clearColor(0.06, 0.06, 0.07, 1);

  return {
    draw(targetCtx, nx, ny, strength) {
      const depthScale = 0.24 + strength * 0.44;
      const yaw = nx * (0.06 + strength * 0.095);
      const pitch = -ny * (0.045 + strength * 0.07);
      // Zoom subtly proportional to depth & angle so frame edges stay completely filled.
      const zoom = 1.06 + strength * 0.06;
      gl.viewport(0, 0, width, height);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.uniform1f(uDepthScale, depthScale);
      gl.uniform2f(uAngle, yaw, pitch);
      gl.uniform1f(uZoom, zoom);
      gl.drawElements(gl.TRIANGLES, indices.length, gl.UNSIGNED_SHORT, 0);
      targetCtx.drawImage(glCanvas, 0, 0);
    },
    dispose() {
      gl.deleteTexture(tPhoto);
      gl.deleteTexture(tBg);
      gl.deleteBuffer(vbo);
      gl.deleteBuffer(ibo);
      gl.deleteProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
      glCanvas.width = glCanvas.height = 0;
    },
  };
}

// Software Canvas 2D fallback when WebGL is unavailable.
function create2DParallax(width, height, photoData, depthMap) {
  const out = new ImageData(width, height);
  const src = photoData.data;
  const dst = out.data;
  return {
    draw(targetCtx, nx, ny, strength) {
      const shift = 0.015 + strength * 0.032;
      const dxMax = nx * shift * width;
      const dyMax = ny * shift * 0.72 * height;
      const zoom = 0.92;
      const halfW = width * 0.5;
      const halfH = height * 0.5;
      for (let y = 0; y < height; y++) {
        const by = (y - halfH) * zoom + halfH;
        const row = y * width;
        for (let x = 0; x < width; x++) {
          const bx = (x - halfW) * zoom + halfW;
          const bix = clamp(Math.round(bx), 0, width - 1);
          const biy = clamp(Math.round(by), 0, height - 1);
          const d = depthMap[biy * width + bix] / 255 - 0.45;
          const u = clamp(Math.round(bx - dxMax * d), 0, width - 1);
          const v = clamp(Math.round(by - dyMax * d), 0, height - 1);
          const si = (v * width + u) * 4;
          const di = (row + x) * 4;
          dst[di] = src[si];
          dst[di + 1] = src[si + 1];
          dst[di + 2] = src[si + 2];
          dst[di + 3] = 255;
        }
      }
      targetCtx.putImageData(out, 0, 0);
    },
    dispose() {},
  };
}

// Halo-free DSLR portrait blur: blurs the background-extended photo so
// foreground colors do not bleed into the bokeh around sharp subject edges.
function renderPortraitBlur(targetCtx, photoData, bgBlurData, depthMap, focusDepth, strength) {
  const n = depthMap.length;
  const out = targetCtx.createImageData(photoData.width, photoData.height);
  const sharp = photoData.data;
  const soft = bgBlurData.data;
  const dst = out.data;
  const gain = 0.9 + strength * 3.0;
  for (let i = 0; i < n; i++) {
    const d = depthMap[i] / 255;
    const dist = Math.abs(d - focusDepth);
    const t = clamp((dist - 0.09) * gain);
    const mix = t * t * (3 - 2 * t);
    const p = i * 4;
    dst[p] = sharp[p] + (soft[p] - sharp[p]) * mix;
    dst[p + 1] = sharp[p + 1] + (soft[p + 1] - sharp[p + 1]) * mix;
    dst[p + 2] = sharp[p + 2] + (soft[p + 2] - sharp[p + 2]) * mix;
    dst[p + 3] = 255;
  }
  targetCtx.putImageData(out, 0, 0);
}

// Record a smooth 3.5-second seamless circular 3D orbit clip.
async function recordOrbitClip(ctx, canvas, drawAt) {
  const mime = [
    "video/mp4;codecs=avc1.42E01E",
    "video/webm;codecs=vp9",
    "video/webm;codecs=vp8",
    "video/webm",
    "video/mp4",
  ].find((m) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m));
  if (!mime || typeof canvas.captureStream !== "function") {
    throw Object.assign(Error("Video clip export is not supported in this browser. Use Save PNG instead."), {
      code: "not_supported",
    });
  }
  const stream = canvas.captureStream(30);
  const recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 5_000_000 });
  const chunks = [];
  recorder.ondataavailable = (e) => {
    if (e.data?.size) chunks.push(e.data);
  };
  const stopped = new Promise((resolve, reject) => {
    recorder.onstop = resolve;
    recorder.onerror = () => reject(Error("Could not finish recording the 3D clip."));
  });
  const totalFrames = 105;
  recorder.start();
  try {
    for (let f = 0; f < totalFrames; f++) {
      ctx.signal.throwIfAborted();
      const angle = (f / totalFrames) * Math.PI * 2;
      drawAt(Math.cos(angle) * 0.9, Math.sin(angle) * 0.55);
      ctx.status("Recording 3D clip…", (f + 1) / totalFrames);
      await new Promise((r) => setTimeout(r, 33));
    }
  } finally {
    if (recorder.state !== "inactive") recorder.stop();
    stream.getTracks().forEach((t) => t.stop());
  }
  await stopped;
  const blob = new Blob(chunks, { type: mime.split(";")[0] });
  const ext = mime.includes("mp4") ? "mp4" : "webm";
  return { blob, ext };
}

async function fetchSampleFile(sample, signal) {
  const res = await fetch(assetBase + "/" + sample.path, { signal });
  if (!res.ok) throw Object.assign(Error("Sample unavailable. Choose a photo instead."), { status: res.status });
  const blob = await res.blob();
  return new File([blob], sample.file, { type: blob.type || "image/webp" });
}

export async function run(ctx, files) {
  const file = files[0];
  if (!file) throw Error("Choose a photo to turn into a 3D view.");
  ctx.status("Reading photo…");
  const original = await raster(file, ctx);
  ctx.signal.throwIfAborted();

  const scale = Math.min(1, VIEW_SIDE / Math.max(original.width, original.height));
  const width = Math.max(2, 2 * Math.round((original.width * scale) / 2));
  const height = Math.max(2, 2 * Math.round((original.height * scale) / 2));
  const photoCanvas = el("canvas");
  photoCanvas.width = width;
  photoCanvas.height = height;
  const pg = photoCanvas.getContext("2d", { willReadFrequently: true });
  pg.imageSmoothingQuality = "high";
  pg.drawImage(original, 0, 0, width, height);
  original.width = original.height = 0;

  const { width: dw, height: dh, values } = await estimateDepth(ctx, photoCanvas);
  ctx.signal.throwIfAborted();
  const { bytes, spread } = normalizeDepth(values);
  ctx.measure?.("depth_pop_results", dw * dh, spread > 0.05 ? 0 : 1);

  const { canvas: depthCanvas, map: depthMap } = upsampleDepth(bytes, dw, dh, width, height);
  const photoData = pg.getImageData(0, 0, width, height);
  const bgPhotoCanvas = buildBackgroundExtendedPhoto(photoData, depthMap, width, height);

  // Halo-free bokeh layer built from the background-extended photo.
  const blurCanvas = el("canvas");
  blurCanvas.width = width;
  blurCanvas.height = height;
  const bg = blurCanvas.getContext("2d", { willReadFrequently: true });
  const blurPx = Math.max(8, Math.round(Math.min(width, height) * 0.024));
  bg.filter = `blur(${blurPx}px)`;
  bg.drawImage(bgPhotoCanvas, 0, 0, width, height);
  bg.filter = "none";
  const bgBlurData = bg.getImageData(0, 0, width, height);
  blurCanvas.width = blurCanvas.height = 0;

  // Initial focus plane near the foreground subject.
  const sortedDepth = [...depthMap].filter((_, i) => i % 16 === 0).sort((a, b) => a - b);
  let focusDepth = (sortedDepth[Math.floor(sortedDepth.length * 0.85)] ?? 210) / 255;

  const stage = el("canvas", "photo-preview");
  stage.width = width;
  stage.height = height;
  stage.style.cursor = "grab";
  stage.style.touchAction = "pan-y";
  stage.setAttribute("role", "img");
  stage.setAttribute("aria-label", "3D depth preview. Move pointer to tilt or tap in portrait blur mode to focus.");
  const sg = stage.getContext("2d");

  const renderer =
    createWebGL3DMesh(width, height, photoCanvas, bgPhotoCanvas, depthMap) ||
    create2DParallax(width, height, photoData, depthMap);

  const reducedMotion = !!globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  let mode = "tilt";
  let strength = 0.72;
  let autoOrbit = !reducedMotion;
  let dragging = false;
  let tiltX = 0;
  let tiltY = 0;
  let targetX = 0;
  let targetY = 0;
  let rafId = 0;
  let disposed = false;
  const startTime = performance.now();

  const drawTilt = (nx, ny) => renderer.draw(sg, nx, ny, strength);

  const renderStatic = () => {
    if (disposed) return;
    if (mode === "tilt") {
      drawTilt(tiltX, tiltY);
    } else if (mode === "blur") {
      renderPortraitBlur(sg, photoData, bgBlurData, depthMap, focusDepth, strength);
    } else {
      sg.drawImage(depthCanvas, 0, 0, width, height);
    }
  };

  const tick = (now) => {
    if (disposed) return;
    if (mode === "tilt") {
      if (autoOrbit && !dragging) {
        const phase = ((now - startTime) / 4800) * Math.PI * 2;
        targetX = Math.cos(phase) * 0.88;
        targetY = Math.sin(phase) * 0.52;
      }
      tiltX += (targetX - tiltX) * 0.1;
      tiltY += (targetY - tiltY) * 0.1;
      drawTilt(tiltX, tiltY);
      rafId = requestAnimationFrame(tick);
    } else {
      rafId = 0;
    }
  };

  const startLoop = () => {
    if (!rafId && mode === "tilt" && !disposed) rafId = requestAnimationFrame(tick);
  };

  const setPointer = (event) => {
    const rect = stage.getBoundingClientRect();
    if (!(rect.width > 0 && rect.height > 0)) return;
    const ux = clamp((event.clientX - rect.left) / rect.width);
    const uy = clamp((event.clientY - rect.top) / rect.height);
    if (mode === "tilt") {
      targetX = (ux - 0.5) * 2;
      targetY = (uy - 0.5) * 2;
      if (!rafId) drawTilt((tiltX = targetX), (tiltY = targetY));
    } else if (mode === "blur") {
      const px = clamp(Math.floor(ux * width), 0, width - 1);
      const py = clamp(Math.floor(uy * height), 0, height - 1);
      focusDepth = depthMap[py * width + px] / 255;
      renderStatic();
      hint.textContent = "Focus moved. Tap anywhere on the photo to refocus.";
    }
  };

  stage.addEventListener("pointermove", (e) => {
    if (mode === "tilt" && (e.pointerType === "mouse" || dragging)) setPointer(e);
  });
  stage.addEventListener("pointerdown", (e) => {
    if (mode === "tilt") {
      dragging = true;
      stage.style.cursor = "grabbing";
    }
    setPointer(e);
  });
  const endDrag = () => {
    dragging = false;
    if (mode === "tilt") stage.style.cursor = "grab";
  };
  stage.addEventListener("pointerup", endDrag);
  stage.addEventListener("pointercancel", endDrag);
  stage.addEventListener("pointerleave", endDrag);

  const modeSelect = select("View mode", {
    tilt: "3D tilt",
    blur: "Portrait blur",
    depth: "Depth map",
  });

  const strengthLabel = el("span", "", "3D depth");
  const strengthWrap = el("label", "photo-range");
  const strengthInput = el("input");
  strengthInput.type = "range";
  strengthInput.min = "10";
  strengthInput.max = "100";
  strengthInput.value = String(Math.round(strength * 100));
  strengthInput.setAttribute("aria-label", "Effect strength");
  scrollSafe(strengthInput);
  strengthInput.oninput = () => {
    strength = Number(strengthInput.value) / 100;
    if (mode !== "tilt") renderStatic();
  };
  strengthWrap.append(strengthLabel, strengthInput);

  const orbitBtn = button(autoOrbit ? "Pause tilt" : "Auto-tilt", () => {
    autoOrbit = !autoOrbit;
    orbitBtn.textContent = autoOrbit ? "Pause tilt" : "Auto-tilt";
    if (autoOrbit) startLoop();
  });

  const hint = el(
    "span",
    "note",
    reducedMotion ? "Drag across the photo to tilt in 3D." : "Move across the photo to tilt in 3D.",
  );

  const baseName = stem(file.name);
  const saveClipBtn = button(
    "Save 3D clip",
    () =>
      ctx.run(async (job) => {
        const wasOrbit = autoOrbit;
        autoOrbit = false;
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
        try {
          const { blob, ext } = await recordOrbitClip(job, stage, drawTilt);
          job.signal.throwIfAborted();
          await save(blob, `${baseName}-3d.${ext}`);
        } finally {
          autoOrbit = wasOrbit;
          if (mode === "tilt") startLoop();
        }
      }),
    true,
  );

  const savePngBtn = button(
    "Save PNG",
    () =>
      ctx.run(async (job) => {
        const suffix = mode === "blur" ? "-portrait" : mode === "depth" ? "-depth" : "-3d";
        const fileBlob = await png(stage);
        job.signal.throwIfAborted();
        await save(fileBlob, `${baseName}${suffix}.png`);
      }),
    false,
  );

  // Sample switcher so people can try multiple multi-plane scenes in one tap.
  const sampleButtons = DEPTH_SAMPLES.map((s) => {
    const active = file.name === s.file;
    const btn = button(
      s.label,
      () =>
        ctx.run(async (job) => {
          job.status(`Loading ${s.label}…`);
          const nextFile = await fetchSampleFile(s, job.signal);
          job.signal.throwIfAborted();
          await run(job, [nextFile]);
        }),
      active,
    );
    btn.setAttribute("aria-pressed", String(active));
    return btn;
  });

  const syncModeUI = () => {
    const isTilt = mode === "tilt";
    const isBlur = mode === "blur";
    orbitBtn.hidden = !isTilt;
    saveClipBtn.hidden = !isTilt;
    savePngBtn.className = isTilt ? "studio-btn" : "studio-btn primary";
    strengthWrap.hidden = mode === "depth";
    strengthLabel.textContent = isTilt ? "3D depth" : "Blur strength";
    stage.style.cursor = isTilt ? "grab" : isBlur ? "crosshair" : "default";
    hint.textContent = isTilt
      ? reducedMotion
        ? "Drag across the photo to tilt in 3D."
        : "Move across the photo to tilt in 3D."
      : isBlur
        ? "Tap anywhere on the photo to move focus."
        : "Bright areas are closer; dark areas are farther away.";
    if (isTilt) {
      startLoop();
    } else {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      renderStatic();
    }
  };

  modeSelect.onchange = () => {
    mode = modeSelect.value;
    syncModeUI();
  };

  ctx.cleanup(() => {
    disposed = true;
    if (rafId) cancelAnimationFrame(rafId);
    renderer.dispose();
    photoCanvas.width = photoCanvas.height = 0;
    bgPhotoCanvas.width = bgPhotoCanvas.height = 0;
    depthCanvas.width = depthCanvas.height = 0;
    stage.width = stage.height = 0;
  });

  drawTilt(0.4, -0.18);
  syncModeUI();

  ctx.show(
    stage,
    line(modeSelect, orbitBtn, saveClipBtn, savePngBtn),
    line(strengthWrap),
    line(el("span", "note", "Samples:"), ...sampleButtons),
    hint,
  );
}
