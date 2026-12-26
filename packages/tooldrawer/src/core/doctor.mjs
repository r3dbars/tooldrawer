// `tooldrawer doctor`: can this machine run the local tools right now, and do
// the CLI and the website pin the same models? Every check is read-only. The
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
import { supportsNativeVideo } from "./native-support.mjs";
import findMomentsOrigins from "../shared/find-moments-origins.json" with { type: "json" };
import identifySpeakersOrigins from "../shared/identify-speakers-origins.json" with { type: "json" };
import removeMusicOrigins from "../shared/remove-music-origins.json" with { type: "json" };
import manifestFile from "../shared/model-files.json" with { type: "json" };
import {
  FIND_MOMENTS_FOLDER,
  IDENTIFY_SPEAKERS_FOLDER,
  MODEL_ORIGIN,
  REMOVE_MUSIC_FOLDER,
  findCachedAsset,
  getCacheDir,
  inspectCachedAsset,
} from "./assets.mjs";
import { doctorTelemetry, qaHeaders } from "./diagnostics.mjs";
import { EXIT_CODES, ToolError, inputError, serializeError } from "./errors.mjs";
import { originCacheStatus } from "./origin-assets.mjs";
import { PREPARE_TARGETS } from "./prepare.mjs";
import { reframeCacheStatus } from "./reframe-assets.mjs";
import { CAPTION_FILES, VIDEO_FILES, VIDEO_MODELS } from "./video-assets.mjs";
import { MIN_NODE, compareVersions } from "../version.mjs";

export const DEFAULT_SITE = "https://tooldrawer.app";
// Platforms with prebuilt ONNX Runtime and sharp binaries.
export const SUPPORTED_PLATFORMS = ["darwin-arm64", "linux-x64", "linux-arm64", "win32-x64", "win32-arm64"];
export const TOOL_IDS = Object.freeze([
  "speak", "transcribe", "cutout", "upscale", "clean-audio",
  "add-captions", "edit-video", "reframe-video",
  "find-moments", "identify-speakers", "remove-music",
]);
export const TOOL_READINESS = Object.freeze(["ready", "needs-model-download", "degraded", "unavailable"]);
const MCP_OF = Object.freeze({
  speak: "speak", transcribe: "transcribe", cutout: "cutout", upscale: "upscale",
  "clean-audio": "clean_audio", "add-captions": "add_captions", "edit-video": "edit_video",
  "reframe-video": "reframe_video", "find-moments": "find_moments",
  "identify-speakers": "identify_speakers", "remove-music": "remove_music",
});
const ONNX_TOOLS = new Set([
  "speak", "transcribe", "cutout", "upscale", "add-captions", "edit-video", "reframe-video",
  "find-moments", "identify-speakers", "remove-music",
]);
const OPTIONAL_FFMPEG = new Set(["transcribe", "clean-audio", "identify-speakers", "remove-music"]);
const REQUIRES_FFMPEG = new Set(["find-moments"]);
const VIDEO_CLI = new Set(["edit-video", "add-captions", "reframe-video"]);
const NPM_LATEST = "https://registry.npmjs.org/tooldrawer/latest";
const GB = 1024 ** 3;
const DEFAULT_VOICE_FILE = "voices/af_heart.bin";
const VIDEO_TOOLS = "edit-video, add-captions and reframe-video";
const VIDEO_MB = Math.round(VIDEO_MODELS.reduce((sum, { bytes }) => sum + bytes, 0) / 1e7) * 10;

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

// Which verified model files each tool needs, by tool. Bundled tools need none.
function modelPlan() {
  return Object.entries(PREPARE_TARGETS).map(([tool, [key, ...files]]) =>
    ({ tool, model: key, files: tool === "speak" ? [...files, DEFAULT_VOICE_FILE] : files }));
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
  native = undefined,
  video = undefined,
} = {}) {
  const blockers = [];
  const warnings = [];
  const fixes = [];
  const noteBlock = (id, fix) => { blockers.push(id); if (fix) fixes.push(fix); };
  const noteWarn = (id, fix) => { warnings.push(id); if (fix) fixes.push(fix); };

  if (!nodeOk) noteBlock("node", `Install Node ${MIN_NODE} or newer.`);
  if (models === "corrupt") {
    noteBlock("models", `Run \`tooldrawer cache prepare ${tool}\` to replace the damaged model files.`);
  }
  if (!platformOk && ONNX_TOOLS.has(tool)) {
    noteWarn("platform", "Model tools need " + SUPPORTED_PLATFORMS.join(", ") + ".");
  }
  if (native && REQUIRES_FFMPEG.has(tool) && !native.ffmpeg) {
    noteBlock("ffmpeg", "Install ffmpeg (for example `brew install ffmpeg` on macOS) and try again.");
  }
  if (native && OPTIONAL_FFMPEG.has(tool) && !native.ffmpeg) {
    noteWarn("ffmpeg", "Install ffmpeg to read formats other than WAV.");
  }
  if (VIDEO_CLI.has(tool)) {
    const quality = videoQuality(tool, video, native);
    if (quality === "none") {
      const chromeHint = video?.error?.hint
        || (video?.chrome === "missing"
          ? `Install Google Chrome from https://www.google.com/chrome, or install FFmpeg with libx264 and AAC.`
          : `Use Google Chrome on a Mac or Windows computer, or install FFmpeg with libx264 and AAC.`);
      noteBlock(video?.chrome === "no_mp4" || video?.chrome === "missing" || video?.chrome === "failed" ? "chrome" : "ffmpeg", chromeHint);
    } else if (quality === "native" || quality === "copy-aac") {
      noteWarn("chrome", quality === "copy-aac"
        ? "Chrome cannot make new AAC sound. reframe-video can copy compatible AAC or save a silent video."
        : "Chrome cannot save an H.264/AAC MP4. This tool can still run through FFmpeg, with limits.");
    }
  }
  if (models === "missing" && !cacheWritable) {
    noteBlock("cache", "Set TOOLDRAWER_CACHE_DIR to a writable folder.");
  } else if (!cacheWritable) {
    noteWarn("cache", "Set TOOLDRAWER_CACHE_DIR to a writable folder so models can be updated.");
  }
  if (diskLow && models === "missing") {
    noteWarn("disk", "Free some space before the first download.");
  }

  let status = "ready";
  if (blockers.length) status = "unavailable";
  else if (models === "missing") status = "needs-model-download";
  else if (warnings.length) status = "degraded";

  let fix = firstFix(fixes);
  if (status === "needs-model-download") {
    fix = `Run \`tooldrawer cache prepare ${tool}\` to download and verify the model files.`;
  }
  return { status, blockers, warnings, fix };
}

function summarizeTools(tools) {
  const summary = { ready: 0, needs_model_download: 0, degraded: 0, unavailable: 0 };
  for (const tool of tools || []) {
    if (tool.status === "needs-model-download") summary.needs_model_download++;
    else if (Object.hasOwn(summary, tool.status)) summary[tool.status]++;
  }
  return summary;
}

function modelRowStatus({ verified, files, found, corrupt, bundled }) {
  if (bundled) return "bundled";
  if (corrupt) return "corrupt";
  if (verified != null) return verified === files ? "ready" : "missing";
  return found === files ? "ready" : "missing";
}

async function timed(fn, now) {
  const start = now();
  try { return { value: await fn(), ms: Math.round(now() - start) }; }
  catch (error) { return { error, ms: Math.round(now() - start) }; }
}

export async function runDoctor({
  offline = false,
  site = DEFAULT_SITE,
  version = null,
  fetch: fetchImpl = globalThis.fetch,
  fs = { mkdir, writeFile, unlink, statfs },
  cacheDir = getCacheDir(),
  findAsset = findCachedAsset,
  inspectAsset = null,
  reframeStatus = reframeCacheStatus,
  findMomentsStatus = () => originCacheStatus(FIND_MOMENTS_FOLDER, findMomentsOrigins),
  identifySpeakersStatus = () => originCacheStatus(IDENTIFY_SPEAKERS_FOLDER, identifySpeakersOrigins),
  removeMusicStatus = () => originCacheStatus(REMOVE_MUSIC_FOLDER, removeMusicOrigins),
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

  // Cache directory
  const cache = { status: "ok", dir: cacheDir, writable: false };
  try {
    await fs.mkdir(cacheDir, { recursive: true });
    const probe = join(cacheDir, `.doctor-${process.pid}-${Date.now()}.tmp`);
    await fs.writeFile(probe, "", { mode: 0o600 });
    await fs.unlink(probe);
    cache.writable = true;
  } catch {
    cache.status = "fail";
    note("cache", "fail", "The model cache is not writable.", "Set TOOLDRAWER_CACHE_DIR to a writable folder.");
  }

  // Free disk, as a band
  let freeBytes = NaN;
  try {
    const info = await fs.statfs(cache.writable ? cacheDir : join(cacheDir, ".."));
    freeBytes = Number(info.bavail) * Number(info.bsize);
  } catch { /* Reported as unknown. */ }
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

  // Verified model files per tool. Never store a path or file name on the row.
  const tools = [];
  const pushModel = (row) => {
    tools.push(row);
    return row;
  };
  for (const plan of modelPlan()) {
    let verified = 0, corrupt = 0;
    for (const file of plan.files) {
      const verdict = await inspectOne(plan.model, file, { preferCompact: plan.tool === "speak" });
      if (verdict.status === "verified" || verdict.status === "found") verified++;
      else if (verdict.status === "corrupt") corrupt++;
    }
    pushModel({
      tool: plan.tool, model: plan.model,
      status: modelRowStatus({ verified, files: plan.files.length, corrupt }),
      files: plan.files.length, verified, ...(corrupt ? { corrupt } : {}),
    });
  }
  pushModel({ tool: "clean-audio", model: null, status: "bundled", files: 0, verified: 0 });
  // Hashing every Edit Video model would read about half a gigabyte, so this
  // looks for files of the right size. The tool checks each hash as it loads.
  let found = 0, captionCount = 0, videoCorrupt = 0, captionCorrupt = 0;
  for (const entry of VIDEO_FILES) {
    const [model, file] = entry;
    const verdict = await inspectOne(model, file, { preferCompact: false, sizeOnly: true });
    if (verdict.status === "found" || verdict.status === "verified") {
      found++;
      if (CAPTION_FILES.includes(entry)) captionCount++;
    } else if (verdict.status === "corrupt") {
      videoCorrupt++;
      if (CAPTION_FILES.includes(entry)) captionCorrupt++;
    }
  }
  pushModel({
    tool: "add-captions", model: null,
    status: modelRowStatus({ files: CAPTION_FILES.length, found: captionCount, corrupt: captionCorrupt }),
    files: CAPTION_FILES.length, verified: null, found: captionCount, ...(captionCorrupt ? { corrupt: captionCorrupt } : {}),
  });
  pushModel({
    tool: "edit-video", model: null,
    status: modelRowStatus({ files: VIDEO_FILES.length, found, corrupt: videoCorrupt }),
    files: VIDEO_FILES.length, verified: null, found, ...(videoCorrupt ? { corrupt: videoCorrupt } : {}),
  });
  const originRow = (tool, files) => {
    const count = files.filter(file => file.cached).length;
    const corrupt = files.filter(file => file.corrupt && !file.cached).length;
    return pushModel({
      tool, model: null,
      status: modelRowStatus({ files: files.length, found: count, corrupt }),
      files: files.length, verified: null, found: count, ...(corrupt ? { corrupt } : {}),
    });
  };
  const reframe = (await reframeStatus()).files;
  originRow("reframe-video", reframe);
  const originMb = {};
  for (const [tool, getStatus] of [
    ["find-moments", findMomentsStatus],
    ["identify-speakers", identifySpeakersStatus],
    ["remove-music", removeMusicStatus],
  ]) {
    const files = (await getStatus()).files;
    originRow(tool, files);
    originMb[tool] = Math.round(files.reduce((sum, { bytes }) => sum + bytes, 0) / 1e6);
  }
  const videoMb = { "add-captions": 547, "edit-video": VIDEO_MB, "reframe-video": Math.round(reframe.reduce((sum, { bytes }) => sum + bytes, 0) / 1e6) };
  const missing = tools.filter(t => t.status === "missing");
  const damaged = tools.filter(t => t.status === "corrupt");
  // The video and HF-origin tools' models come from their publishers, not from the model host below.
  const needsHost = missing.some(t => !Object.hasOwn(videoMb, t.tool) && !Object.hasOwn(originMb, t.tool))
    || damaged.some(t => !Object.hasOwn(videoMb, t.tool) && !Object.hasOwn(originMb, t.tool));
  const models = { status: missing.length || damaged.length ? "warn" : "ok", tools };
  const chromeBlocksDownload = (t) =>
    Boolean(videoMb[t.tool] && support?.error && !supportsNativeVideo(t.tool, video.native) && !(t.tool === "reframe-video" && video.canReframeAac));
  for (const t of missing) {
    const vMb = videoMb[t.tool], oMb = originMb[t.tool];
    const isVideo = vMb !== undefined, isOrigin = oMb !== undefined;
    const mb = isVideo ? vMb : oMb;
    const sizeChecked = isVideo || isOrigin;
    note("models", "warn", `${t.tool}: ${sizeChecked ? t.found : t.verified} of ${t.files} model files ${sizeChecked ? "found" : "verified"} in the cache.`,
      chromeBlocksDownload(t) ? `Sort out Chrome before downloading them (about ${mb} MB in all).`
        : `Run \`tooldrawer cache prepare ${t.tool}\` to download and verify them now${sizeChecked ? ` (about ${mb} MB in all)` : ""}.`);
  }
  for (const t of damaged) {
    note("models", "warn", `${t.tool}: ${t.corrupt} of ${t.files} model files failed an integrity check.`,
      cache.writable
        ? `Run \`tooldrawer cache prepare ${t.tool}\` to replace the damaged files.`
        : "Set TOOLDRAWER_CACHE_DIR to a writable folder, then run that prepare command.");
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
      if (!siteCheck.manifest_match) {
        note("site", "warn", `${site} pins different model files than this CLI` +
          (siteCheck.mismatches.length ? ` (${[...new Set(siteCheck.mismatches.map(m => m.id))].join(", ")}).` : "."),
          "Run `npx -y tooldrawer@latest` for the current release, or the site is mid-release.");
      }
    }
  }

  // This copy against the latest release on npm
  const release = { status: "skipped", version, latest: null, global: globalInstall };
  if (!offline) {
    const result = await timed(async () => {
      const res = await fetchImpl(NPM_LATEST, { redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
      if (res.status !== 200) throw Error("HTTP " + res.status);
      return (await res.json()).version;
    }, now);
    if (typeof result.value === "string") {
      release.latest = result.value;
      const old = version && compareVersions(version, release.latest) < 0;
      release.status = old ? "warn" : "ok";
      if (old) note("release", "warn", `This is ToolDrawer ${version}. npm has ${release.latest}.`, globalInstall
        ? "A global install is why: `npx tooldrawer` runs it and skips newer releases. Remove it with `npm uninstall -g tooldrawer`, or run `npx -y tooldrawer@latest`."
        : "Run `npx -y tooldrawer@latest` for the current release.");
    }
  }

  const scoreEnv = {
    nodeOk,
    platformOk,
    cacheWritable: cache.writable,
    diskLow: band === "under_1gb",
    native,
    video: support?.error
      ? { ...video, error: { hint: support.error.hint } }
      : video,
  };
  const toolsReady = tools.map((row) => {
    const modelsStatus = row.status === "bundled" ? "ready" : row.status === "ready" ? "ready" : row.status;
    const scored = scoreTool({ tool: row.tool, models: modelsStatus, ...scoreEnv });
    const entry = {
      tool: row.tool,
      mcp: MCP_OF[row.tool],
      status: scored.status,
      models: row.status,
      files: row.files,
      blockers: scored.blockers,
      warnings: scored.warnings,
      fix: scored.fix,
    };
    if (row.verified !== undefined) entry.verified = row.verified;
    if (row.found !== undefined) entry.found = row.found;
    if (row.corrupt) entry.corrupt = row.corrupt;
    return entry;
  });
  const summary = summarizeTools(toolsReady);

  // The first failure decides the exit code: an old Node, then the cache, then the network.
  const failed = problems.find(p => p.status === "fail");
  const code = { node: "unsupported", cache: "cache_error", network: "network_error" }[failed?.check];
  const error = failed && serializeError(new ToolError(failed.message, { code, hint: failed.hint })).error;
  const report = {
    ok: !failed,
    version,
    exitCode: error?.exitCode ?? EXIT_CODES.OK,
    summary,
    tools: toolsReady,
    checks: { node, platform: platformCheck, cache, disk, ffmpeg, models, video, tools: toolsReady, network, site: siteCheck, release },
    problems,
    ...(error && { error }),
  };
  report.labels = doctorTelemetry(report);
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
  lines.push(line(c.cache.status, `Cache ${c.cache.dir} ${c.cache.writable ? "is writable" : "is not writable"}`));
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
  const hints = report.problems.filter(p => p.hint);
  if (hints.length) {
    lines.push("");
    for (const p of hints) lines.push(`${p.message} ${p.hint}`);
  }
  lines.push("", formatSummary(report.summary), report.ok ? "OK" : "Not ready");
  return lines.join("\n");
}
