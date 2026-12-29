#!/usr/bin/env node
// Builds public/edit-video-runtime/: the analysis workers of Edit Video and
// Reframe Video, and the two libraries they load by name. Run by `npm run build:ui`; the folder is ignored
// by Git. src/worker/video-runtime.js serves it.
//
// Cohere Transcribe 2 Nano with verbatim word timing is not in a published
// Transformers.js yet, so its bundle is built from one pinned upstream commit.
// The first build downloads that source (about 1 MB). The finished bundle must
// match BUNDLE_SHA256 and is kept in node_modules/.cache, so later builds work
// offline and take a fraction of a second.
//
// To move to a newer commit or esbuild, change the pin, run this script, test
// real transcripts, then copy the hash the error prints.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { isMain, readArgs } from "./args.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CACHE = path.join(ROOT, "node_modules/.cache/edit-video-runtime");
const ORT = path.join(ROOT, "node_modules/onnxruntime-web/dist");
export const OUT = path.join(ROOT, "public/edit-video-runtime");

export const TRANSFORMERS_COMMIT = "6ba6832863ce831e0b0fd357ff93e8f92232efc8";
export const BUNDLE_SHA256 = "c0bb5c7d2426d5f128ebf860871a9a189c498821678966ebf60480d5c068a60d";
const SOURCE = "https://codeload.github.com/huggingface/transformers.js/tar.gz/" + TRANSFORMERS_COMMIT;

// The processor-only build, for both tools. Then the JSPI build, which Reframe Video
// loads instead where it may use the graphics card. The asyncify and jsep ones are
// over Cloudflare's limit for one asset. ort.webgpu.min.mjs asks for asyncify by
// itself, so the worker names the .jspi files (startRuntime in
// src/tools/reframe-video/worker.js). Edit Video loads none of these three.
export const JSPI_FILES = ["ort.webgpu.min.mjs", "ort-wasm-simd-threaded.jspi.mjs", "ort-wasm-simd-threaded.jspi.wasm"];
export const ORT_FILES = ["ort.wasm.min.mjs", "ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm", ...JSPI_FILES];
export const FILES = ["worker.js", "reframe-worker.js", "moments-worker.js", "speakers-worker.js", "music-worker.js", "transformers.min.js", ...ORT_FILES];
export const MAX_ASSET_BYTES = 25 * 1024 * 1024;

const sha256 = data => createHash("sha256").update(data).digest("hex");

// Transformers.js normally carries its own WebGPU copy of ONNX Runtime. Point it
// at the file next door instead: one runtime, one WebAssembly download, one heap.
// Its fallback address is a CDN, so give it this folder before it looks.
// Load it with import(). In a worker, Firefox checks a file's static imports
// against worker-src, which a chat may limit to blob:. These three names are
// all that Transformers.js uses.
// The question mark part of its own address goes along, so both this library and the
// worker open the one kept copy (src/tools/video-libraries.js).
const RUNTIME = `const ort = await import(new URL("./ort.wasm.min.mjs" + new URL(import.meta.url).search, import.meta.url).href);
ort.env.wasm.wasmPaths ??= new URL("./", import.meta.url).href;
export const { InferenceSession, Tensor, env } = ort;`;

// Upstream's web build drops these Node-only modules the same way.
const NODE_ONLY = /^(?:\.\/onnx-node\.js|sharp|(?:node:)?(?:fs|path|url|stream|stream\/promises))$/;
const EMPTY = "export default {}; export const Readable = { fromWeb() {} }; export const pipeline = () => {};";

export async function bundleTransformers(source) {
  const result = await build({
    absWorkingDir: source,
    entryPoints: ["src/transformers.js"],
    nodePaths: [path.join(ROOT, "node_modules")],
    bundle: true, minify: true, write: false, platform: "neutral", format: "esm", legalComments: "none", logLevel: "error",
    banner: { js: `/*! Transformers.js, commit ${TRANSFORMERS_COMMIT}. Copyright Hugging Face. Apache-2.0.\n * https://github.com/huggingface/transformers.js. Bundled by ToolDrawer to use ./ort.wasm.min.mjs. */` },
    plugins: [{
      name: "browser-cpu-runtime",
      setup(b) {
        b.onResolve({ filter: /^onnxruntime-(?:web\/webgpu|common)$/ }, () => ({ path: "runtime", namespace: "runtime" }));
        b.onLoad({ filter: /.*/, namespace: "runtime" }, () => ({ contents: RUNTIME }));
        b.onResolve({ filter: /^\.\/ort\.wasm\.min\.mjs$/ }, args => ({ path: args.path, external: true }));
        b.onResolve({ filter: NODE_ONLY }, () => ({ path: "node-only", namespace: "node-only" }));
        b.onLoad({ filter: /.*/, namespace: "node-only" }, () => ({ contents: EMPTY }));
      },
    }],
  });
  return Buffer.from(result.outputFiles[0].contents);
}

async function transformers() {
  const cached = path.join(CACHE, BUNDLE_SHA256 + ".js");
  if (existsSync(cached)) {
    const data = readFileSync(cached);
    if (sha256(data) === BUNDLE_SHA256) return data;
  }
  mkdirSync(CACHE, { recursive: true });
  const work = mkdtempSync(path.join(CACHE, "source-"));
  try {
    let archive;
    try {
      const response = await fetch(SOURCE, { signal: AbortSignal.timeout(60_000) });
      if (!response.ok) throw Error("HTTP " + response.status);
      archive = Buffer.from(await response.arrayBuffer());
    } catch (error) {
      throw Error(`Could not download the Transformers.js source for Edit Video (${error.message}). The first build needs a connection: ${SOURCE}`);
    }
    writeFileSync(path.join(work, "source.tgz"), archive);
    execFileSync("tar", ["-xzf", "source.tgz", "--strip-components=1"], { cwd: work });
    const data = await bundleTransformers(path.join(work, "packages/transformers"));
    const hash = sha256(data);
    if (hash !== BUNDLE_SHA256) throw Error(`The Transformers.js bundle for Edit Video is ${hash}, not the pinned ${BUNDLE_SHA256}. See the top of scripts/edit-video-runtime.mjs.`);
    const file = path.join(work, "bundle.js");
    writeFileSync(file, data);
    renameSync(file, cached);
    return data;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// Changes only when a library does. Part of each library's address on the website.
let libraries;
export function libraryVersion() {
  if (!libraries) {
    const hash = createHash("sha256").update(BUNDLE_SHA256);
    for (const name of ORT_FILES) hash.update(name).update(readFileSync(path.join(ORT, name)));
    libraries = hash.digest("hex").slice(0, 12);
  }
  return libraries;
}

// Each worker finds its libraries at run time from its own address, so the
// bundler never sees them. Reframe Video uses only ONNX Runtime.
export async function bundleWorker(entry = path.join(ROOT, "src/tools/edit-video/worker.js")) {
  const result = await build({
    absWorkingDir: ROOT, entryPoints: [entry],
    bundle: true, minify: true, write: false, platform: "browser", format: "esm", target: "es2022", logLevel: "error",
    define: { __VIDEO_LIBRARIES__: JSON.stringify(libraryVersion()) },
  });
  return Buffer.from(result.outputFiles[0].contents);
}

// Leaves files that have not changed alone, so `wrangler dev` does not reload.
export function writeRuntime(files, out = OUT) {
  for (const [name, data] of Object.entries(files)) {
    if (data.length > MAX_ASSET_BYTES) throw Error(`${name} is ${data.length} bytes. Cloudflare takes at most ${MAX_ASSET_BYTES} for one asset.`);
  }
  // Strip the CLI build's trailing separator so lstat checks the link itself.
  out = path.resolve(out);
  mkdirSync(out, { recursive: true });
  if (lstatSync(out).isSymbolicLink()) throw Error("Refusing to clean a video runtime folder that is a symlink.");
  for (const name of readdirSync(out)) if (!(name in files)) rmSync(path.join(out, name), { recursive: true });
  for (const [name, data] of Object.entries(files)) {
    const file = path.join(out, name);
    if (!existsSync(file) || !readFileSync(file).equals(data)) writeFileSync(file, data);
  }
}

export async function runtimeFiles() {
  const [worker, reframe, moments, speakers, music, library] = await Promise.all([
    bundleWorker(),
    bundleWorker(path.join(ROOT, "src/tools/reframe-video/worker.js")),
    bundleWorker(path.join(ROOT, "src/tools/find-moments/worker.js")),
    bundleWorker(path.join(ROOT, "src/tools/identify-speakers/worker.js")),
    bundleWorker(path.join(ROOT, "src/tools/remove-music/worker.js")),
    transformers(),
  ]);
  const files = {
    "worker.js": worker,
    "reframe-worker.js": reframe,
    "moments-worker.js": moments,
    "speakers-worker.js": speakers,
    "music-worker.js": music,
    "transformers.min.js": library,
  };
  for (const name of ORT_FILES) files[name] = readFileSync(path.join(ORT, name));
  return files;
}

export async function buildRuntime(out = OUT) {
  const files = await runtimeFiles();
  writeRuntime(files, out);
  return files;
}

if (isMain(import.meta)) {
  readArgs(null, import.meta);
  try {
    const files = await buildRuntime();
    console.log("Video runtime: " + FILES.map(name => `${name} ${(files[name].length / 1024).toFixed(0)} KB`).join(", "));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
