// Inspect metadata only. Never execute a binary found on PATH or load native code.
import { constants } from "node:fs";
import { access, lstat, stat, statfs } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { IN_CHECKOUT } from "./errors.mjs";
import { nearestFolder } from "./io.mjs";

const { R_OK, W_OK, X_OK } = constants;
const chooseCache = "Set TOOLDRAWER_CACHE_DIR to a folder you can read and write.";

export async function inspectStorage(dir, fs = { access, lstat, stat, statfs }) {
  let target = dir;
  let cache;
  try {
    target = await nearestFolder(dir, fs);
    await fs.access(target, R_OK | X_OK);
    await fs.access(target, W_OK | X_OK);
    cache = target === dir ? { status: "ok", writable: true } : {
      status: "warn", writable: true, reason: "missing",
      message: "The cache folder is missing. Its parent allows creation.",
      hint: "Choose an existing cache with TOOLDRAWER_CACHE_DIR or prepare a tool when online.",
    };
  } catch (error) {
    cache = error.code === "ENOTDIR"
      ? { status: "fail", writable: false, reason: "not_directory", message: "The cache location is not a folder.", hint: chooseCache }
      : { status: "fail", writable: false, reason: "permissions", message: "Cannot access the cache for reading and writing.", hint: chooseCache };
  }
  let freeBytes = NaN;
  try {
    const info = await fs.statfs(target);
    freeBytes = Number(info.bavail) * Number(info.bsize);
  } catch { /* Leave the free space unknown. */ }
  return { cache, freeBytes };
}

async function available(path, mode) {
  try {
    if (!(await stat(path)).isFile()) return false;
    await access(path, mode);
    return true;
  } catch { return false; }
}

async function executable(name) {
  for (const dir of (process.env.PATH || "").split(delimiter)) {
    if (dir && await available(join(dir, process.platform === "win32" ? name + ".exe" : name), X_OK)) return true;
  }
  return false;
}

export async function inspectRuntime(tools = Object.keys(dependencies)) {
  const missing = [];
  const required = new Set(tools.flatMap(tool => dependencies[tool] ?? []));
  for (const name of required) {
    if (name === "music-runtime") continue;
    try {
      if (await available(fileURLToPath(import.meta.resolve(name)), R_OK)) continue;
    } catch { /* Missing package. Never return the resolver's message. */ }
    missing.push(name);
  }
  if (required.has("music-runtime")) {
    for (const name of ["ort.wasm.min.mjs", "ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"]) {
      if (!await available(new URL("../video-runtime/" + name, import.meta.url), R_OK)) {
        missing.push("music-runtime");
        break;
      }
    }
  }
  const ffmpeg = await executable("ffmpeg"), ffprobe = await executable("ffprobe");
  return { status: missing.length || !ffmpeg || !ffprobe ? "warn" : "ok", missing, ffmpeg, ffprobe };
}

const dependencies = {
  speak: ["onnxruntime-node", "cmu-pronouncing-dictionary"], transcribe: ["onnxruntime-node"],
  cutout: ["onnxruntime-node", "sharp"], upscale: ["onnxruntime-node", "sharp"],
  "find-moments": ["onnxruntime-node", "sharp"], "identify-speakers": ["onnxruntime-node"],
  "clean-audio": ["@shiguredo/rnnoise-wasm"], "remove-music": ["music-runtime"],
};

export function runtimeFix(tool, runtime) {
  const missing = dependencies[tool]?.find(name => runtime.missing.includes(name));
  if (!missing) return null;
  const action = !IN_CHECKOUT ? "Reinstall the tooldrawer package."
    : missing === "music-runtime" ? "Run `npm run build:video-cli`."
    : "Run `npm ci --prefix packages/tooldrawer`.";
  return `The ${missing} runtime is missing or unreadable. ${action}`;
}
