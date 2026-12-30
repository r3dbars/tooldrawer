// `tooldrawer doctor`: can this machine run the local tools right now, and do
// the CLI and the website pin the same models? With --read-only the
// cache and runtime checks use no writes or subprocesses. The
// only requests are one HEAD to the model host, one GET of the site's
// /api/status and one GET of the latest version on npm; all are skipped with
// --offline. Nothing about the person's files is read or sent. For the video tools it
// opens Chrome in the background for a moment, with the network blocked.
// Each of the 11 tools gets ready / needs-model-download / degraded / unavailable
// plus a next step. Diagnostics labels never include a cache path or file name.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, statfs, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { findTool } from "../catalog.mjs";
import { inspectStorage, inspectRuntime, runtimeFix } from "./doctor-local.mjs";
import { supportsNativeVideo } from "./native-support.mjs";
import manifestFile from "../shared/model-files.json" with { type: "json" };
import { MODEL_ORIGIN, findCachedAsset, getCacheDir, inspectCachedAsset } from "./assets.mjs";
import { doctorTelemetry, qaHeaders } from "./diagnostics.mjs";
import { EXIT_CODES, ToolError, inputError, serializeError } from "./errors.mjs";
import { inspectModels } from "./prepare.mjs";
import { MIN_NODE, compareVersions } from "../version.mjs";

export const DEFAULT_SITE = "https://tooldrawer.app";
// Platforms with prebuilt ONNX Runtime and sharp binaries.
export const SUPPORTED_PLATFORMS = ["darwin-arm64", "linux-x64", "linux-arm64", "win32-x64", "win32-arm64"];
export const TOOL_IDS = Object.freeze([
  "speak", "transcribe", "cutout", "upscale", "clean-audio",
  "add-captions", "edit-video", "reframe-video",
  "find-moments", "identify-speakers", "remove-music",
]);
export { TOOL_READINESS } from "../catalog.mjs";
const ONNX_TOOLS = new Set([
  "speak", "transcribe", "cutout", "upscale", "add-captions", "edit-video", "reframe-video",
  "find-moments", "identify-speakers", "remove-music",
]);
const OPTIONAL_FFMPEG = new Set(["transcribe", "clean-audio", "identify-speakers", "remove-music"]);
const REQUIRES_FFMPEG = new Set(["find-moments"]);
const VIDEO_CLI = new Set(["edit-video", "add-captions", "reframe-video"]);
const NPM_LATEST = "https://registry.npmjs.org/tooldrawer/latest";
const GB = 1024 ** 3;
const VIDEO_TOOLS = "edit-video, add-captions and reframe-video";
// SHA-256 of the lock's compact JSON; /api/status reports the same digest.
export function manifestDigest(manifest = manifestFile) {
  return createHash("sha256").update(JSON.stringify(manifest)).digest("hex");
}

// A global npm install, as opposed to the npx cache, a project's node_modules, a
// pnpm store or a checkout. `npx tooldrawer` runs a global copy without looking
// for a newer one.
export function isGlobalInstall(file = fileURLToPath(import.meta.url), exists = existsSync) {
  const [, root] = /^(.*)[\\/]node_modules[\\/]tooldrawer[\\/]/.exec(file) ?? [];
  return Boolean(root) && !/[\\/](?:_npx|\.pnpm)[\\/]/.test(file) && !exists(join(root, "package.json"));
}

export function diskBand(freeBytes) {
  if (!Number.isFinite(freeBytes) || freeBytes < 0) return "unknown";
  if (freeBytes < GB) return "under_1gb";
  if (freeBytes < 5 * GB) return "1_5gb";
  if (freeBytes < 20 * GB) return "5_20gb";
  return "over_20gb";
}

// https only, except a local dev server.
export function resolveSite(raw = process.env.TOOLDRAWER_SITE) {
  const value = String(raw ?? "").trim() || DEFAULT_SITE;
  let url;
  try { url = new URL(value); } catch { url = null; }
  const local = url && url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (!url || !(url.protocol === "https:" || local) || url.username || url.password) {
    throw inputError(`Invalid site "${value}".`, "Use an https:// address, or http://localhost:<port> for a local dev server.");
  }
  return url.origin;
}

// Model rows in the same shape /api/status reports, for comparison.
export function modelRows(manifest = manifestFile) {
  return Object.fromEntries(Object.entries(manifest).map(([id, model]) => {
    const files = Object.values(model.files || {});
    return [id, {
      revision_short: typeof model.revision === "string" ? model.revision.slice(0, 12) : null,
      files: files.length,
      bytes: files.reduce((n, f) => n + f.bytes, 0),
    }];
  }));
}

export function compareModels(local, remote) {
  const mismatches = [];
  const theirs = new Map((Array.isArray(remote) ? remote : []).filter(m => m && typeof m.id === "string").map(m => [m.id, m]));
  for (const [id, mine] of Object.entries(local)) {
    const other = theirs.get(id);
    if (!other) { mismatches.push({ id, field: "missing_on_site" }); continue; }
    for (const field of ["revision_short", "files", "bytes"]) {
      if (other[field] !== mine[field]) mismatches.push({ id, field });
    }
  }
  for (const id of theirs.keys()) if (!Object.hasOwn(local, id)) mismatches.push({ id, field: "missing_in_cli" });
  return mismatches;
}

// The smallest pinned object on the mirror, the same one /api/status probes.
export function probePath(manifest = manifestFile) {
  let best = null;
  for (const model of Object.values(manifest || {})) {
    for (const [name, file] of Object.entries(model?.files || {})) if (!best || file.bytes < best[1].bytes) best = [name, file];
  }
  return best ? "/v1/" + best[1].sha256 + (best[0].endsWith(".gz") ? "/" + best[0] : ".bin") : null;
}

function videoQuality(tool, video, native) {
  const chrome = video?.chrome;
  const unchecked = !video || chrome === "unknown";
  const nativeReady = Boolean(native && supportsNativeVideo(tool, native));
  if (chrome === "ready") return nativeReady ? "full" : "chrome";
  if (nativeReady) return "native";
  if (tool === "reframe-video" && video?.canReframeAac) return "copy-aac";
  if (unchecked) return "unknown";
  return "none";
}

function firstFix(fixes) {
  const seen = new Set();
  for (const fix of fixes) {
    if (!fix || seen.has(fix)) continue;
    seen.add(fix);
    return fix;
  }
  return null;
}

// Combine machine checks and one tool's cache into ready / needs-model-download /
// degraded / unavailable. Callers pass `native` only after FFmpeg was probed.
export function scoreTool({
  tool,
  models = "ready",
  nodeOk = true,
  platformOk = true,
  cacheWritable = true,
  diskLow = false,
  runtime, installed = runtime, freeBytes, missingBytes = 0, voice, inputTypes, scriptCaptions,
  native = undefined,
  video = undefined,
} = {}) {
  const blockers = [];
  const warnings = [];
  const fixes = [];
  const warningFixes = [];
  const noteBlock = (id, fix) => { blockers.push(id); if (fix) fixes.push(fix); };
  const noteWarn = (id, fix) => { warnings.push(id); if (fix) warningFixes.push(fix); };

  if (!nodeOk) noteBlock("node", `Install Node ${MIN_NODE} or newer.`);
  const repair = installed && runtimeFix(tool, installed);
  if (repair) noteBlock("runtime", repair);
  if (runtime) {
    if (freeBytes >= 0 && missingBytes > freeBytes) {
      noteBlock("disk", `Insufficient space. Make room for about ${Math.ceil(missingBytes / 1e6)} MB of model files or change TOOLDRAWER_CACHE_DIR.`);
    }
    if (VIDEO_CLI.has(tool)) noteWarn("codecs_unchecked", "Run \`tooldrawer doctor --offline\` to test video encoders locally.");
  }
  if (!platformOk && ONNX_TOOLS.has(tool)) {
    noteWarn("platform", "Model tools need " + SUPPORTED_PLATFORMS.join(", ") + ".");
  }
  if (native && REQUIRES_FFMPEG.has(tool) && !native.ffmpeg) {
    noteBlock("ffmpeg", "Install ffmpeg (for example `brew install ffmpeg` on macOS) and try again.");
  }
  if (native && !native.ffmpeg && OPTIONAL_FFMPEG.has(tool)) {
    if (!inputTypes) noteWarn("ffmpeg", "Install ffmpeg to read formats other than WAV.");
    else if (inputTypes.some(ext => ext !== ".wav")) noteBlock("ffmpeg", "Install ffmpeg or use PCM WAV recordings.");
  }
  if (native && !native.ffmpeg && inputTypes?.some(ext => ext === ".heic" || ext === ".heif")) {
    noteBlock("ffmpeg", "Install ffmpeg with HEVC support or use JPEG photos.");
  }
  if (VIDEO_CLI.has(tool)) {
    const quality = videoQuality(tool, video, native);
    if (quality === "none") {
      const chromeHint = video?.error?.hint
        || (video?.chrome === "missing"
          ? `Install Google Chrome from www.google.com/chrome, or install FFmpeg with libx264 and AAC.`
          : `Use Google Chrome on a Mac or Windows computer, or install FFmpeg with libx264 and AAC.`);
      noteBlock(video?.chrome === "no_mp4" || video?.chrome === "missing" || video?.chrome === "failed" ? "chrome" : "ffmpeg", chromeHint);
    } else if (quality === "native" || quality === "copy-aac") {
      noteWarn("chrome", quality === "copy-aac"
        ? "Chrome cannot make new AAC sound. reframe-video can copy compatible AAC or save a silent video."
        : "Chrome cannot save an H.264/AAC MP4. This tool can still run through FFmpeg, with limits.");
    }
  }
  if ((models === "missing" || models === "corrupt") && !cacheWritable) {
    noteBlock("cache", "Set TOOLDRAWER_CACHE_DIR to a writable folder.");
  } else if (!cacheWritable && !(runtime && models === "bundled")) {
    noteWarn("cache", "Set TOOLDRAWER_CACHE_DIR to a writable folder so models can be updated.");
  }
  const prepare = runtime ? "When online, run" : "Run";
  const command = `tooldrawer cache prepare ${tool}${voice ? " --voice " + voice : ""}`;
  if (models === "corrupt") {
    noteBlock("models", `${prepare} \`${command}\` to replace the damaged model files.`);
  }
  if (diskLow && models === "missing" && !blockers.includes("disk")) {
    noteWarn("disk", "Free some space before the first download.");
  }

  let status = "ready";
  if (blockers.length) status = "unavailable";
  else if (models === "missing") status = "needs-model-download";
  else if (warnings.length) status = "degraded";

  let fix = firstFix(fixes) ?? firstFix(warningFixes);
  if (status === "needs-model-download") {
    fix = `${prepare} \`${command}\` to download and verify the model files.`;
    if (scriptCaptions) {
      warnings.push("script_captions_possible");
      fix = `Short narrations can use the script for captions. Try offline first. If recognition is needed, run \`${command}\` when online.`;
    }
  }
  return { status, blockers, warnings, fix };
}

function toolReadiness({ row, missingBytes }, environment) {
  const { tool, status: models, files, verified, found, corrupt } = row;
  return {
    tool, mcp: findTool(tool).mcpName, models, files, verified,
    ...(found !== undefined && { found }), ...(corrupt && { corrupt }),
    ...(environment.runtime && { missingBytes }),
    ...scoreTool({ tool, models, missingBytes, ...environment }),
  };
}

// Only the steps left after file and checkpoint checks. No probes, model
// preparation or reporting. Keep a completed batch independent of the cache.
export async function inspectBatchReadiness(steps, {
  signal, runtimeCheck = inspectRuntime, storageCheck = inspectStorage, inspectAsset,
} = {}) {
  const { inventory, missingBytes, downloads, estimatedDownloadBytes } = await inspectModels(steps, { signal, inspectAsset });
  if (!inventory.length) {
    return { readiness: { status: "no-work", tools: [], missingBytes }, downloads, estimatedDownloadBytes };
  }
  const runtime = await runtimeCheck(steps.map(step => step.tool));
  const { cache, freeBytes } = inventory.some(entry => entry.row.files)
    ? await storageCheck(getCacheDir())
    : { cache: { writable: true }, freeBytes: NaN };
  const environment = {
    nodeOk: compareVersions(process.versions.node, MIN_NODE) >= 0,
    platformOk: SUPPORTED_PLATFORMS.includes(process.platform + "-" + process.arch),
    cacheWritable: cache.writable, diskLow: diskBand(freeBytes) === "under_1gb",
    native: runtime, runtime, freeBytes,
  };
  const tools = inventory.map((entry, i) => {
    const voice = entry.voiceId;
    const { inputTypes, scriptCaptions } = steps[i];
    return {
      ...toolReadiness(entry, { ...environment, voice, inputTypes, scriptCaptions }),
      ...(voice && { voice }),
    };
  });
  // Two models may fit individually but exceed the available space together.
  const short = freeBytes >= 0 && missingBytes > freeBytes;
  const status = short ? "unavailable" : ["unavailable", "needs-model-download", "degraded", "ready"]
    .find(state => tools.some(t => t.status === state));
  const readiness = { status, tools, missingBytes };
  if (short) readiness.fix = `Make room for about ${Math.ceil(missingBytes / 1e6)} MB of model files or change TOOLDRAWER_CACHE_DIR.`;
  signal?.throwIfAborted();
  return { readiness, downloads, estimatedDownloadBytes };
}

function summarizeTools(tools) {
  const summary = { ready: 0, needs_model_download: 0, degraded: 0, unavailable: 0 };
  for (const tool of tools || []) {
    if (tool.status === "needs-model-download") summary.needs_model_download++;
    else if (Object.hasOwn(summary, tool.status)) summary[tool.status]++;
  }
  return summary;
}

async function timed(fn, now) {
  const start = now();
  try { return { value: await fn(), ms: Math.round(now() - start) }; }
  catch (error) { return { error, ms: Math.round(now() - start) }; }
}

async function probeStorage(cacheDir, fs = { mkdir, writeFile, unlink, statfs }) {
  const cache = { status: "ok", dir: cacheDir, writable: false };
  try {
    await fs.mkdir(cacheDir, { recursive: true });
    const probe = join(cacheDir, `.doctor-${process.pid}-${Date.now()}.tmp`);
    await fs.writeFile(probe, "", { mode: 0o600 });
    await fs.unlink(probe);
    cache.writable = true;
  } catch {
    cache.status = "fail";
    cache.message = "The model cache is not writable.";
    cache.hint = "Set TOOLDRAWER_CACHE_DIR to a writable folder.";
  }
  let freeBytes = NaN;
  try {
    const info = await fs.statfs(cache.writable ? cacheDir : join(cacheDir, ".."));
    freeBytes = Number(info.bavail) * Number(info.bsize);
  } catch { /* Reported as unknown. */ }
  return { cache, freeBytes };
}

export async function runDoctor({
  offline = false,
  readOnly = false,
  runtimeCheck = inspectRuntime,
  site = DEFAULT_SITE,
  version = null,
  fetch: fetchImpl = globalThis.fetch,
  fs,
  cacheDir = getCacheDir(),
  findAsset = findCachedAsset,
  inspectAsset = null,
  reframeStatus, findMomentsStatus, identifySpeakersStatus, removeMusicStatus,
  manifest = manifestFile,
  nodeVersion = process.versions.node,
  platform = process.platform,
  arch = process.arch,
  globalInstall = isGlobalInstall(),
  timeoutMs = 5000,
  now = () => performance.now(),
  checkNative = null,
  checkVideo = null, // checkVideoSupport from video-support.mjs. The command passes it.
} = {}) {
  if (readOnly) {
    offline = true;
    site = DEFAULT_SITE;
    checkVideo = checkNative = null;
  }
  const installed = await runtimeCheck();
  const runtime = readOnly ? installed : null;
  const problems = [];
  const note = (check, status, message, hint = null) => problems.push({ check, status, message, hint });
  const inspectOne = async (key, file, opts = {}) => {
    try {
      if (inspectAsset) return await inspectAsset(key, file, opts);
      if (findAsset === findCachedAsset) return await inspectCachedAsset(key, file, opts);
      const found = await findAsset(key, file, opts);
      if (found) return { status: opts.sizeOnly ? "found" : "verified" };
      return { status: "missing" };
    } catch {
      return { status: "missing" };
    }
  };

  // Node
  const nodeOk = compareVersions(nodeVersion, MIN_NODE) >= 0;
  const node = { status: nodeOk ? "ok" : "fail", version: nodeVersion, required: ">=" + MIN_NODE };
  if (!nodeOk) note("node", "fail", `Node ${nodeVersion} is older than ${MIN_NODE}.`, `Install Node ${MIN_NODE} or newer.`);

  // Platform
  const platformOk = SUPPORTED_PLATFORMS.includes(platform + "-" + arch);
  const platformCheck = { status: platformOk ? "ok" : "warn", os: platform, arch };
  if (!platformOk) note("platform", "warn", `${platform} ${arch} has no prebuilt ONNX Runtime; model tools may not start.`,
    "Image tools still work. Model tools need " + SUPPORTED_PLATFORMS.join(", ") + ".");

  const { cache, freeBytes } = readOnly
    ? await inspectStorage(cacheDir, fs)
    : await probeStorage(cacheDir, fs);
  if (cache.message) note("cache", cache.status, cache.message, cache.hint);
  const band = diskBand(freeBytes);
  const disk = { status: band === "unknown" ? "skipped" : band === "under_1gb" ? "warn" : "ok", free_band: band };
  if (band === "under_1gb") note("disk", "warn", "Less than 1 GB free for model files.", "Free some space before the first download.");

  // Whether Chrome can save the video tools' MP4, whatever is in the cache. Never a
  // failure: every other tool works without Chrome.
  const support = checkVideo ? await checkVideo() : null;
  const video = { status: !support ? "skipped" : support.error ? "warn" : "ok", chrome: support?.chrome ?? "unknown" };
  const native = checkNative ? await checkNative() : undefined;
  if (native) video.native = native;
  if (support?.canReframeAac) video.canReframeAac = true;
  // Why nothing is known: fixed words and numbers, see video-support.mjs.
  for (const key of ["reason", "ms", "chromeExit"]) if (support?.[key] !== undefined) video[key] = support[key];
  if (support?.error) note("video", "warn", video.canReframeAac ? support.error.message : `${video.native?.captions ? "Chrome fallback" : VIDEO_TOOLS}: ${support.error.message}`, support.error.hint);

  const ffmpeg = native
    ? { status: native.ffmpeg ? "ok" : "warn", ffmpeg: Boolean(native.ffmpeg), ffprobe: Boolean(native.ffprobe),
      h264: Boolean(native.h264), aac: Boolean(native.aac), canvas: Boolean(native.canvas),
      captions: Boolean(native.captions), speakerTracking: Boolean(native.speakerTracking) }
    : { status: "skipped" };
  if (native && !native.ffmpeg) {
    note("ffmpeg", "warn", "FFmpeg is not on PATH.",
      "Install ffmpeg to search video and to read audio formats other than WAV. Video tools can still use Chrome.");
  }

  const { inventory } = await inspectModels(TOOL_IDS.map(tool => ({ tool })), {
    inspectAsset: inspectOne, sizeOnlyVideo: !offline,
    statuses: { "reframe-video": reframeStatus, "find-moments": findMomentsStatus,
      "identify-speakers": identifySpeakersStatus, "remove-music": removeMusicStatus },
  });
  const tools = inventory.map(({ row }) => row);
  const sizes = new Map(inventory.map(({ row, totalBytes }) =>
    [row.tool, row.tool === "edit-video" ? Math.round(totalBytes / 1e7) * 10 : Math.round(totalBytes / 1e6)]));
  const missing = tools.filter(t => t.status === "missing");
  const damaged = tools.filter(t => t.status === "corrupt");
  // The video and HF-origin tools' models come from their publishers, not from the model host below.
  const needsHost = [...missing, ...damaged].some(t => t.model !== null);
  const models = { status: missing.length || damaged.length ? "warn" : "ok", tools };
  const chromeBlocksDownload = (t) =>
    Boolean(VIDEO_CLI.has(t.tool) && support?.error && !supportsNativeVideo(t.tool, video.native) && !(t.tool === "reframe-video" && video.canReframeAac));
  for (const t of readOnly ? [] : missing) {
    if (runtimeFix(t.tool, installed)) continue;
    const mb = sizes.get(t.tool);
    const sizeChecked = t.verified === null;
    note("models", "warn", `${t.tool}: ${sizeChecked ? t.found : t.verified} of ${t.files} model files ${sizeChecked ? "found" : "verified"} in the cache.`,
      chromeBlocksDownload(t) ? `Sort out Chrome before downloading them (about ${mb} MB in all).`
        : `Run \`tooldrawer cache prepare ${t.tool}\` to download and verify them now${sizeChecked ? ` (about ${mb} MB in all)` : ""}.`);
  }
  for (const t of readOnly ? [] : damaged) {
    note("models", "warn", `${t.tool}: ${t.corrupt} of ${t.files} model files failed an integrity check.`,
      cache.writable
        ? `Run \`tooldrawer cache prepare ${t.tool}\` to replace the damaged files.`
        : `Set TOOLDRAWER_CACHE_DIR to a writable folder. When online, run \`tooldrawer cache prepare ${t.tool}\`.`);
  }

  // Model host
  const network = { status: "skipped", host: new URL(MODEL_ORIGIN).host, ms: null };
  if (!offline) {
    const result = await timed(async () => {
      const path = probePath(manifest);
      if (!path) throw Error("no probe");
      const res = await fetchImpl(MODEL_ORIGIN + path,
        { method: "HEAD", redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
      if (res.status !== 200) throw Error("HTTP " + res.status);
    }, now);
    network.ms = result.ms;
    if (result.error) {
      network.status = needsHost ? "fail" : "warn";
      note("network", network.status, `Could not reach ${network.host}.`,
        needsHost ? "Check your connection; missing models cannot download." : "Cached tools still work offline.");
    } else {
      network.status = "ok";
    }
  }

  // The site's /api/status against this CLI's pinned models
  const siteCheck = { status: "skipped", url: site + "/api/status", release: null, version: null,
    manifest_match: null, mismatches: [] };
  if (!offline) {
    const result = await timed(async () => {
      const headers = { accept: "application/json", ...(site === DEFAULT_SITE ? qaHeaders() : {}) };
      const res = await fetchImpl(siteCheck.url, { headers, redirect: "error",
        signal: AbortSignal.timeout(timeoutMs) });
      if (res.status !== 200 && res.status !== 503) throw Object.assign(Error("HTTP " + res.status), { status: res.status });
      return res.json();
    }, now);
    const body = result.value;
    if (result.error || !body || typeof body !== "object" || !Array.isArray(body.models)) {
      siteCheck.status = "warn";
      note("site", "warn", result.error?.status === 404 ? `${site} has no /api/status yet.` : `Could not read ${siteCheck.url}.`,
        "This does not affect local tools.");
    } else {
      siteCheck.release = typeof body.release === "string" ? body.release : null;
      siteCheck.version = typeof body.version === "string" ? body.version : null;
      siteCheck.manifest_match = body.manifest_sha === manifestDigest(manifest);
      siteCheck.mismatches = siteCheck.manifest_match ? [] : compareModels(modelRows(manifest), body.models);
      siteCheck.status = siteCheck.manifest_match ? "ok" : "warn";
    }
  }

  // This copy against the latest release on npm. The website can change its
  // models without a new package, so only an old copy is told to update.
  const release = { status: "skipped", version, latest: null, global: globalInstall };
  let old = false;
  if (!offline) {
    const result = await timed(async () => {
      const res = await fetchImpl(NPM_LATEST, { redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
      if (res.status !== 200) throw Error("HTTP " + res.status);
      return (await res.json()).version;
    }, now);
    if (typeof result.value === "string") {
      release.latest = result.value;
      old = Boolean(version) && compareVersions(version, release.latest) < 0;
      release.status = old ? "warn" : "ok";
    }
    if (siteCheck.manifest_match === false) {
      note("site", "warn", `${site} pins different model files than this CLI` +
        (siteCheck.mismatches.length ? ` (${[...new Set(siteCheck.mismatches.map(m => m.id))].join(", ")}).` : "."),
        old ? "Run `npx -y tooldrawer@latest` for the current release."
          : "This does not affect local tools. They use the files this release was tested with.");
    }
    if (old) {
      note("release", "warn", `This is ToolDrawer ${version}. npm has ${release.latest}.`, globalInstall
        ? "A global install is why: `npx tooldrawer` runs it and skips newer releases. Remove it with `npm uninstall -g tooldrawer`, or run `npx -y tooldrawer@latest`."
        : "Run `npx -y tooldrawer@latest` for the current release.");
    }
  }

  const scoreEnv = {
    nodeOk,
    platformOk,
    cacheWritable: cache.writable,
    diskLow: band === "under_1gb",
    native: runtime ?? native,
    video: support?.error
      ? { ...video, error: { hint: support.error.hint } }
      : video,
  };
  const toolsReady = inventory.map(entry => {
    const result = toolReadiness(entry, { ...scoreEnv, runtime, installed, freeBytes });
    if ((readOnly || result.blockers.includes("runtime")) && result.fix) note("tools", "warn", `${result.tool} (${result.models} models).`, result.fix);
    return result;
  });
  const summary = summarizeTools(toolsReady);

  // The first failure decides the exit code: an old Node, then the cache, then the network.
  const failed = problems.find(p => p.status === "fail");
  const code = { node: "unsupported", cache: "cache_error", network: "network_error" }[failed?.check];
  const error = failed && serializeError(new ToolError(failed.message, { code, hint: failed.hint })).error;
  const report = {
    ...(readOnly && { readOnly: true }),
    ok: !failed,
    version,
    exitCode: error?.exitCode ?? EXIT_CODES.OK,
    summary,
    tools: toolsReady,
    checks: { node, platform: platformCheck, cache, disk, ...(runtime && { runtime }), ffmpeg, models, video, tools: toolsReady, network, site: siteCheck, release },
    problems,
    ...(error && { error }),
  };
  report.labels = doctorTelemetry(report);
  if (readOnly) delete report.labels.process;
  return report;
}

const MARK = { ok: "ok  ", warn: "warn", fail: "FAIL", skipped: "skip" };
const CHROME_TEXT = { ready: "can save an H.264/AAC MP4", missing: "is not installed", no_mp4: "cannot save an H.264/AAC MP4",
  failed: "did not start or answer, so its video support is unknown", unknown: "was not checked" };
const BAND_TEXT = { under_1gb: "under 1 GB", "1_5gb": "1-5 GB", "5_20gb": "5-20 GB", over_20gb: "over 20 GB", unknown: "unknown" };
const READY_MARK = { ready: "ok", "needs-model-download": "warn", degraded: "warn", unavailable: "fail" };

function formatFfmpeg(ffmpeg) {
  if (!ffmpeg?.ffmpeg) return "FFmpeg: not on PATH";
  const bits = [];
  if (ffmpeg.ffprobe) bits.push("ffprobe");
  if (ffmpeg.h264) bits.push("libx264");
  if (ffmpeg.aac) bits.push("AAC");
  if (ffmpeg.captions) bits.push("captions renderer");
  if (ffmpeg.speakerTracking) bits.push("speaker tracking");
  return bits.length ? `FFmpeg: on PATH (${bits.join(", ")})` : "FFmpeg: on PATH (no libx264/AAC encoders)";
}

function formatSummary(summary = {}) {
  const ready = summary.ready ?? 0;
  const total = TOOL_IDS.length;
  if (ready === total) return `${ready} of ${total} tools ready`;
  const parts = [`${ready} of ${total} tools ready`];
  if (summary.needs_model_download) parts.push(`${summary.needs_model_download} need a model download`);
  if (summary.degraded) parts.push(`${summary.degraded} degraded`);
  if (summary.unavailable) parts.push(`${summary.unavailable} unavailable`);
  return parts.join(", ");
}

export function formatDoctor(report) {
  const c = report.checks;
  const line = (status, text) => `[${MARK[status] ?? status}] ${text}`;
  const byTool = Object.fromEntries((report.tools || []).map(t => [t.tool, t]));
  const lines = [`tooldrawer doctor${report.version ? " v" + report.version : ""}`, ""];
  lines.push(line(c.node.status, `Node ${c.node.version} (needs ${c.node.required})`));
  lines.push(line(c.platform.status, `${c.platform.os} ${c.platform.arch}`));
  if (report.readOnly) {
    lines.push(line(c.cache.status, c.cache.message ? c.cache.message + " " + c.cache.hint : "Cache permissions allow reading and writing."));
    lines.push(line(c.runtime.status, `FFmpeg ${c.runtime.ffmpeg ? "found" : "not found"}, ffprobe ${c.runtime.ffprobe ? "found" : "not found"}. No programs or codecs tested.`));
  } else lines.push(line(c.cache.status, `Cache ${c.cache.dir} ${c.cache.writable ? "is writable" : "is not writable"}`));
  lines.push(line(c.disk.status, `Free disk: ${BAND_TEXT[c.disk.free_band] ?? c.disk.free_band}`));
  if (c.ffmpeg && c.ffmpeg.status !== "skipped") lines.push(line(c.ffmpeg.status, formatFfmpeg(c.ffmpeg)));
  for (const t of c.models.tools) {
    const readiness = byTool[t.tool];
    const status = READY_MARK[readiness?.status] ?? (t.status === "missing" || t.status === "corrupt" ? "warn" : "ok");
    const files = t.status === "bundled" ? `${t.tool}: bundled, nothing to download`
      : t.status === "corrupt" ? `${t.tool}: ${t.corrupt} of ${t.files} model files failed an integrity check`
      : t.verified === null ? `${t.tool}: ${t.found} of ${t.files} model files found (hashes are checked when it runs)`
      : `${t.tool}: ${t.verified} of ${t.files} model files verified`;
    lines.push(line(status, readiness ? `${files} (${readiness.status})` : files));
    if (report.readOnly && readiness?.fix) lines.push("       " + readiness.fix);
  }
  if (c.video.native?.speakerTracking) lines.push(line("ok", "Reframe Video can track speakers locally without Chrome."));
  if (c.video.native?.captions) lines.push(line("ok", "Add Captions can use FFmpeg and ffprobe without Chrome."));
  lines.push(line(c.video.status, c.video.canReframeAac
    ? "Chrome lacks the AAC encoder for edit-video and add-captions. reframe-video can copy compatible AAC sound or save a silent video."
    : `${c.video.native?.captions ? "Chrome fallback" : VIDEO_TOOLS}: Google Chrome ${CHROME_TEXT[c.video.chrome]}`));
  lines.push(line(c.network.status, c.network.status === "skipped" ? `Model host ${c.network.host}: skipped (--offline)`
    : `Model host ${c.network.host}${c.network.status === "ok" ? " reachable" : " unreachable"} (${c.network.ms} ms)`));
  lines.push(line(c.site.status, c.site.status === "skipped" ? `Site status: skipped (--offline)`
    : c.site.manifest_match === true ? `${c.site.url} pins the same models (release ${c.site.release})`
      : c.site.manifest_match === false ? `${c.site.url} pins different models` : `${c.site.url} unavailable`));
  lines.push(line(c.release.status, c.release.latest ? `Latest release on npm: ${c.release.latest}`
    : `Latest release on npm: ${report.checks.network.status === "skipped" ? "skipped (--offline)" : "unavailable"}`));
  const hints = report.problems.filter(p => p.hint && !(report.readOnly && ["cache", "tools"].includes(p.check)));
  if (hints.length) {
    lines.push("");
    for (const p of hints) lines.push(`${p.message} ${p.hint}`);
  }
  lines.push("", formatSummary(report.summary));
  if (!report.readOnly) lines.push(report.ok ? "OK" : "Not ready");
  return lines.join("\n");
}
