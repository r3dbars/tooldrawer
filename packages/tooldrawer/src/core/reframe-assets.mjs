// The model files Reframe Video needs, kept in the reframe-video folder of the
// model cache. Each comes from its publisher at a pinned revision, never from
// the ToolDrawer mirror. The pins are the website's own, read on first use:
// `--mode fit` needs no model and must work without them.
import { createHash } from "node:crypto";
import { readFile, readdir, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { REFRAME_FOLDER, fetchWithAllowedRedirects, getCacheDir, getFallbackCacheDirs, saveModel } from "./assets.mjs";
import { assetLookup, download as measureDownload } from "./diagnostics.mjs";
import { networkError, ToolError } from "./errors.mjs";
import { atomicWriteFile, sha256, stderrLog } from "./io.mjs";
import { withModelLock } from "./model-lock.mjs";
import { coded, httpCode, nodeErrorCode } from "./reasons.mjs";

const BLOCK = 4 * 2 ** 20; // One hash in `parts` covers this much.
const STALLED_MS = 30_000;
const WAITS_MS = [500, 2000, 5000];
// Too slow, too early, too many: the refusals that pass by themselves.
const BUSY = [408, 425, 429];
// A busy host may name its own wait. Longer than this and the person should decide.
const LONGEST_WAIT_MS = 30_000;
// What is left of a download that nobody went on with, for example of an older model.
const ABANDONED_MS = 7 * 86_400_000;

// A checkout keeps some files outside this package. An installed copy must not
// look there: the same steps up lead into somebody else's project.
export const IN_CHECKOUT = !import.meta.url.includes("/node_modules/");
const PINS = ["../shared/reframe-origins.json", ...IN_CHECKOUT ? ["../../../../src/tools/reframe-video/origins.json"] : []];

export const reframeCacheDir = () => join(getCacheDir(), REFRAME_FOLDER);

let pinned;
async function readPins() {
  for (const place of PINS) {
    try {
      return JSON.parse(await readFile(new URL(place, import.meta.url), "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  throw coded(new ToolError("Reframe Video's model list is missing.", {
    code: "runtime_missing", hint: "Reinstall the tooldrawer package.",
  }), "module_load_failed");
}

/**
 * Every pinned file as { name, url, bytes, sha256, parts }. `name` is
 * "<model>/<file>", and `url` is the exact address the browser worker asks for.
 * `origins` replaces the pins in tests.
 */
export async function reframeModels(origins) {
  const pins = origins ?? await (pinned ??= readPins().catch(error => { pinned = undefined; throw error; }));
  return Object.entries(pins).flatMap(([key, { base, repo = "onnx-community/" + key, revision, files }]) =>
    Object.entries(files).map(([file, { bytes, sha256: digest, parts }]) => ({
      name: `${key}/${file}`, url: (base ?? `https://huggingface.co/${repo}/resolve/${revision}/`) + file, bytes, sha256: digest, parts,
    })));
}

const partHash = bytes => createHash("sha256").update(bytes).digest("base64");
const partialPath = (dir, model) => join(dir, `.download-${model.sha256}.part`);

// Edit Video shares a file or two, so its copies count as well.
const places = model => [...new Set([reframeCacheDir(), getCacheDir(), ...getFallbackCacheDirs()])].map(dir => join(dir, model.sha256 + ".bin"));

async function findSaved(model) {
  for (const path of places(model)) {
    const info = await stat(path).catch(() => null);
    if (!info?.isFile() || info.size !== model.bytes) continue;
    const bytes = await readFile(path).catch(() => null);
    if (bytes && sha256(bytes) === model.sha256) return { path, bytes };
  }
  return null;
}

// Retry-After holds seconds or a date.
function askedWait(headers) {
  const text = headers.get("retry-after")?.trim();
  if (!text) return 0;
  const ms = /^\d+$/.test(text) ? Number(text) * 1000 : Date.parse(text) - Date.now();
  return ms > 0 ? Math.min(ms, LONGEST_WAIT_MS) : 0;
}

// One request. state.checked is how much of state.bytes passed its part hashes.
async function transfer(model, state, { onProgress, signal }) {
  const controller = new AbortController(), cancel = () => controller.abort(signal.reason);
  signal?.addEventListener("abort", cancel, { once: true });
  const fail = (message, code, status) => coded(networkError(message, "Check your connection and run the command again.", { model: model.name }), code, status);
  let timer;
  const patient = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(fail(`The download of ${model.name} stalled.`, "stalled")), STALLED_MS);
  };
  try {
    signal?.throwIfAborted();
    patient();
    const response = await fetchWithAllowedRedirects(model.url, {
      signal: controller.signal,
      headers: { "accept-encoding": "identity", ...state.checked && { range: `bytes=${state.checked}-` } },
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => {});
      state.wait = askedWait(response.headers);
      throw fail(`Download failed with HTTP ${response.status} for ${model.name}.`, httpCode(response.status) ?? "fetch_failed", response.status);
    }
    // A host that ignores Range sends the whole file again.
    if (response.status !== 206) state.checked = 0;
    else if (!response.headers.get("content-range")?.startsWith(`bytes ${state.checked}-`)) {
      await response.body.cancel().catch(() => {});
      throw fail(`The download of ${model.name} continued at the wrong place.`, "size_mismatch");
    }
    let used = state.checked;
    for await (const piece of response.body) {
      patient();
      if (used + piece.length > model.bytes) {
        state.checked = 0;
        throw fail(`The download of ${model.name} is larger than expected.`, "size_mismatch");
      }
      state.bytes.set(piece, used);
      used += piece.length;
      for (let end; used >= (end = Math.min(state.checked + BLOCK, model.bytes)) && state.checked < model.bytes; state.checked = end) {
        if (partHash(state.bytes.subarray(state.checked, end)) !== model.parts[state.checked / BLOCK]) {
          throw fail(`The download of ${model.name} failed its integrity check.`, "hash_mismatch");
        }
      }
      onProgress?.({ modelKey: model.name.split("/")[0], fileName: model.name.slice(model.name.indexOf("/") + 1), loaded: used, total: model.bytes });
    }
    if (used !== model.bytes) throw fail(`The download of ${model.name} ended early.`, "truncated");
    if (sha256(state.bytes) !== model.sha256) {
      state.checked = 0;
      throw fail(`The download of ${model.name} failed its integrity check.`, "hash_mismatch");
    }
  } catch (error) {
    signal?.throwIfAborted();
    const cause = controller.signal.aborted ? controller.signal.reason : error;
    controller.abort(); // Stops a body nobody will read.
    throw cause instanceof ToolError ? cause : fail(`Could not download ${model.name}.`, nodeErrorCode(cause));
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}

// Other HTTP 4xx and a redirect to a strange host would only repeat.
const mayPass = error => error?.code === "network_error" && error.errCode && (!(error.status < 500) || BUSY.includes(error.status));

// Only files with our own name for a part, and only old ones: another command may
// be about to go on with a fresh one.
async function dropAbandoned(dir, now = Date.now()) {
  for (const name of await readdir(dir).catch(() => [])) {
    if (!/^\.download-[0-9a-f]{64}\.part$/.test(name)) continue;
    const path = join(dir, name), info = await stat(path).catch(() => null);
    if (info && now - info.mtimeMs > ABANDONED_MS) await unlink(path).catch(() => {});
  }
}

// There is no second host to fall back on, so wait and ask the same one again.
// Each try goes on after the last part that passed its check, and so does the
// next command: that much is kept beside the cache when this one gives up. The
// count starts over when a try got further, so a shaky line still gets there.
async function download(model, dir, options) {
  const { signal, waits = WAITS_MS } = options, state = { bytes: Buffer.alloc(model.bytes), checked: 0, wait: 0 };
  const partial = dir && model.bytes > BLOCK ? partialPath(dir, model) : null;
  const kept = partial && await readFile(partial).catch(() => null);
  if (kept?.length < model.bytes) {
    for (let end = BLOCK; end <= kept.length && partHash(kept.subarray(end - BLOCK, end)) === model.parts[end / BLOCK - 1]; end += BLOCK) state.checked = end;
    state.bytes.set(kept.subarray(0, state.checked));
  }
  try {
    for (let failures = 0, furthest = state.checked; ;) {
      try {
        state.wait = 0;
        await transfer(model, state, options);
        break;
      } catch (error) {
        failures = state.checked > furthest ? 1 : failures + 1;
        furthest = Math.max(furthest, state.checked);
        if (signal?.aborted || failures > waits.length || !mayPass(error)) throw error;
        await delay(Math.max(waits[failures - 1], state.wait), undefined, { signal });
      }
    }
  } catch (error) {
    if (partial && state.checked) await atomicWriteFile(partial, state.bytes.subarray(0, state.checked)).catch(() => {});
    throw error;
  }
  if (partial) await unlink(partial).catch(() => {});
  if (dir) await dropAbandoned(dir);
  return state.bytes;
}

// A full disk or a locked folder: the checked bytes in memory still work.
const unwritable = error => ["quota_exceeded", "permission_denied"].includes(error?.errCode ?? nodeErrorCode(error));
let warned = false;
function warnUnsaved(dir) {
  if (!warned) stderrLog(`Warning: cannot save models in ${dir}. They are used for this run only and download again next time. Free some space, or set TOOLDRAWER_CACHE_DIR to a folder you can write to.`);
  warned = true;
}

/**
 * One entry of reframeModels() as checked bytes, downloaded first if needed.
 * Returns { path, bytes, sha256, cached, source }. `path` is null when the cache cannot
 * be written, and `bytes` then holds the only copy.
 */
export function reframeModel(model, options = {}) {
  const { offline = false, onProgress, signal } = options, slash = model.name.indexOf("/");
  const get = async dir => (await measureDownload(async () => ({ bytes: await download(model, dir, options) }), [])).bytes;
  return assetLookup(async () => {
    signal?.throwIfAborted();
    const done = (found, cached) => ({ ...found, sha256: model.sha256, cached, source: cached ? "cache" : "network" });
    const saved = await findSaved(model);
    if (saved) return done(saved, true);
    if (offline) {
      throw coded(networkError("Reframe Video's models are not on this computer yet, and offline mode is on.",
        "While online, run `tooldrawer cache prepare reframe-video`, then try again offline. To keep the whole picture without any model, use --mode fit.", { model: model.name }), "offline");
    }
    const dir = reframeCacheDir();
    let entered = false;
    try {
      return await withModelLock(dir, model.sha256, signal, async () => {
        entered = true;
        const meanwhile = await findSaved(model);
        if (meanwhile) return done(meanwhile, true);
        const bytes = await get(dir);
        const path = await saveModel(dir, model.sha256, bytes).catch(error => {
          if (!unwritable(error)) throw error;
          warnUnsaved(dir);
          return null;
        });
        return done({ path, bytes }, false);
      }, () => onProgress?.({ stage: "wait", message: "Waiting for another ToolDrawer download to finish" }));
    } catch (error) {
      if (entered || signal?.aborted) throw error;
      if (unwritable(error)) {
        warnUnsaved(dir);
        return done({ path: null, bytes: await get(null) }, false);
      }
      throw coded(new ToolError(`The model cache is not a folder: ${dir}`, {
        code: "cache_error", hint: "Set TOOLDRAWER_CACHE_DIR to a folder you can write to.", cause: error,
      }), nodeErrorCode(error));
    }
  }, [], { key: model.name.slice(0, slash), file: model.name.slice(slash + 1) });
}

/** Puts every model in the cache, one at a time to limit memory. Offline, it only checks that they are there. */
export async function prepareReframeModels({ offline = false, signal, onProgress, origins, waits } = {}) {
  const files = [];
  for (const model of await reframeModels(origins)) {
    const { path, cached } = await reframeModel(model, { offline, signal, onProgress, waits });
    files.push({ name: model.name, sha256: model.sha256, bytes: model.bytes, path, cached });
  }
  return { cacheDir: reframeCacheDir(), files };
}

/** What is saved, by size only. Loading a file always checks its hash. */
export async function reframeCacheStatus({ origins } = {}) {
  const files = await Promise.all((await reframeModels(origins)).map(async model => {
    const found = await Promise.all(places(model).map(path => stat(path).then(info => info.isFile() && info.size === model.bytes, () => false)));
    return { name: model.name, bytes: model.bytes, cached: found.includes(true) };
  }));
  const missingBytes = files.reduce((sum, file) => sum + (file.cached ? 0 : file.bytes), 0);
  return { cacheDir: reframeCacheDir(), ready: !missingBytes, missingBytes, files };
}
