// Prefer local FFmpeg and ONNX. Keep the isolated Chrome runtime as an alternative.
import { ensureReadableVideo, VIDEO_HINT } from "../core/video-input.mjs";
import { openAsBlob, rmSync } from "node:fs";
import { lstat, mkdir, mkdtemp, stat, readFile, readdir, readlink, rm } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { noteFallbacks } from "../core/diagnostics.mjs";
import { assertOutputPathAllowed, localPath, OutputRecoveryError, resolveOutputPath, withOutputGroup } from "../core/io.mjs";
import { inputError, networkError, ToolError, unsupportedError } from "../core/errors.mjs";
import { chromeLaunchError, loadChrome } from "../core/chrome.mjs";
import { CLI_ERROR_CODES, coded, nodeErrorCode } from "../core/reasons.mjs";
import {
  computeAnalysisKey,
  dropCachedAnalysis,
  encodeCacheEnvelope,
  MAX_JSON_BYTES,
  readCachedAnalysis,
  readExternalAnalysis,
  speakerCheckFailed,
  validateAnalysisObject,
  videoSource,
  writeCachedAnalysis,
  writeExternalAnalysis,
} from "../core/reframe-analysis-cache.mjs";
import { saveMp4 } from "../core/video-output.mjs";
import { overridesNeedAnalysis, planForAgent, validateOverrides } from "../shared/reframe-video/agent-plan.js";

const WEB = "https://tooldrawer.app/reframe-video";
const MODES = ["auto", "split", "fit"];
const SIZES = [undefined, 720, 1080];
const LAYOUTS = ["follow", "split", "fit", "mixed"];
const SCENE_LAYOUTS = ["follow", "split", "slides", "fit"];
const SCENE_SIDES = ["left", "right", "middle"];
const START_MS = 60_000;
// A half-hour video on a slow computer, after a slow first download, still fits.
const LIMIT_MS = 4 * 60 * 60_000;
const PLAN_TOLERANCE_SEC = 0.15;
// The download only copies a finished file from one place on this disk to another.
const COPY_MS = 10 * 60_000;
const CLOSE_MS = 5000;

const LOOPBACK = ["127.0.0.1", "localhost", "[::1]"];
// Nothing here is about graphics on purpose. Chrome offers a real graphics card to
// WebGPU by itself, and offers its slow software one only to --enable-unsafe-webgpu.
const CHROME_ARGS = [
  "--mute-audio", "--no-proxy-server", "--webrtc-ip-handling-policy=disable_non_proxied_udp",
  // A second lock behind the request filter, for anything Chrome itself might look up.
  `--host-resolver-rules=MAP * ~NOTFOUND , ${LOOPBACK.map((host) => `EXCLUDE ${host}`).join(" , ")}`,
];

// ---- Chrome's temporary home ----
// Named after the process that made it. A killed command cannot tidy up, so the next
// one removes what it left. Playwright's own folders look alike whoever made them,
// and other programs use them, so those are never touched.
const HOME = "tooldrawer-reframe-chrome-", OURS = /^tooldrawer-reframe-chrome-(\d+)-\w+$/;
// Chrome can outlive a killed command for a moment.
const STALE_MS = 10 * 60_000;

const running = (pid) => {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code !== "ESRCH"; }
};
const REMOVE = { recursive: true, force: true, maxRetries: 10, retryDelay: 200 };

/** Removes homes whose command and Chrome are both gone, and says how many. */
export async function sweepChromeHomes(root = tmpdir(), { now = Date.now(), staleMs = STALE_MS, host = hostname() } = {}) {
  let removed = 0;
  for (const entry of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    const owner = entry.isDirectory() && OURS.exec(entry.name)?.[1];
    if (!owner || running(Number(owner))) continue;
    const dir = join(root, entry.name), profile = join(dir, "profile");
    const infos = await Promise.all([dir, profile].map((path) => lstat(path).catch(() => null)));
    if (!infos[0] || infos[0].uid !== (process.getuid?.() ?? infos[0].uid)) continue;
    if (now - Math.max(...infos.map((info) => info?.mtimeMs ?? 0)) < staleMs) continue;
    // On macOS and Linux this link names the computer and then the process id of the
    // Chrome that uses the profile. A shared folder can hold another computer's Chrome,
    // whose process id says nothing here, so that one is left alone.
    const lock = await readlink(join(profile, "SingletonLock")).catch(() => ""), cut = lock.lastIndexOf("-");
    if (lock && lock.slice(0, cut) !== host) continue;
    const chrome = Number(lock.slice(cut + 1));
    if (chrome && running(chrome)) continue;
    if (await rm(dir, REMOVE).then(() => true, () => false)) removed++;
  }
  return removed;
}

async function makeChromeHome(root) {
  const dir = await mkdtemp(join(root, `${HOME}${process.pid}-`)); // Only this person can open it.
  const profile = join(dir, "profile"), files = join(dir, "files");
  await Promise.all([mkdir(profile), mkdir(files)]);
  return { dir, profile, files };
}

// ---- Runs inside the page, so each must stay self-contained ----
async function reframeInPage({ agent, options, captureAnalysis }) {
  try {
    const { run } = await import(agent);
    const [file] = document.querySelector("input[type=file]").files;
    let told = -1;
    const { blob, plan, analysis, ...facts } = await run(file, options, (fraction) => {
      if (fraction < 1 && fraction - told < 0.01) return;
      told = fraction;
      globalThis.tooldrawerProgress(fraction).catch(() => {});
    });
    if (analysis?.doubtful) facts.doubtful = true;
    let hasAnalysis = false;
    if (captureAnalysis && analysis) {
      globalThis.tooldrawerAnalysis = analysis;
      hasAnalysis = true;
    }
    if (blob) {
      globalThis.tooldrawerVideo = blob;
      return { facts, size: blob.size, hasAnalysis };
    }
    return { facts, hasAnalysis };
  } catch (error) {
    return { failure: { message: String(error?.message ?? error), code: error?.code, plain: error?.plain === true, override: error?.override === true } };
  }
}

function saveInPage() {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(globalThis.tooldrawerVideo);
  link.download = "vertical.mp4";
  document.body.append(link);
  link.click();
}

async function saveAnalysisInPage() {
  const json = JSON.stringify(globalThis.tooldrawerAnalysis);
  const stream = new Blob([json], { type: "application/json" }).stream().pipeThrough(new CompressionStream("gzip"));
  const gzBlob = await new Response(stream).blob();
  const link = document.createElement("a");
  link.href = URL.createObjectURL(gzBlob);
  link.download = "analysis.json.gz";
  document.body.append(link);
  link.click();
}

// ---- Errors in words a person can act on ----
const INPUT_CODES = new Set(["too_large", "empty_input", "unsupported_format", "decode_failed", "invalid_input"]);
const UNSUPPORTED_CODES = new Set(["not_supported", "wasm_unsupported"]);
const NETWORK_CODES = /^(http_\w+|fetch_failed|offline|dns_failed|tls_failed|connection_reset|stalled|timeout)$/;

const chromeStopped = (cause) => coded(new ToolError("Chrome stopped before the video was finished.", {
  hint: "Close other apps and try again, or try a shorter video.", cause,
}), "worker_crashed");

const OVERRIDE_HINT = "Check the scene numbers, times and people with --analyze-only (analyzeOnly in MCP). Use the same mode, size and autoSplit settings.";

/** A failure the page reported, as this package's error. Only wording written for people is passed on. */
export function pageError({ message, code, plain, override } = {}) {
  const text = plain && message ? message : "Could not reframe this video.";
  if (code === "invalid_input" && override) return inputError(text, OVERRIDE_HINT);
  const hint = code === "too_large" ? "Trim the video to 30 minutes or less, or export a smaller copy."
    : code === "decode_failed" ? VIDEO_HINT : "Use a wide MP4, MOV or WebM video up to 30 minutes long.";
  const error = INPUT_CODES.has(code) ? inputError(text, hint)
    : UNSUPPORTED_CODES.has(code) ? unsupportedError(text, `Use Chrome with H.264 and AAC encoding on macOS or Windows, or open ${WEB}.`)
    : NETWORK_CODES.test(code) ? networkError(text, "Check your connection and run the command again.")
    : new ToolError(text, { hint: "Run the command again. If it keeps happening, try a shorter video or an MP4 copy.", cause: plain ? undefined : message });
  return CLI_ERROR_CODES.includes(code) ? coded(error, code) : error;
}

/** Why Chrome could not be opened. */
export function launchError(cause) {
  return chromeLaunchError("reframe-video", cause);
}

/** True for the reframer's own server and for data the page made itself. */
export function insidePage(url, base) {
  return url.startsWith(base) || url.startsWith("data:") || url.startsWith(`blob:${new URL(base).origin}/`);
}

function checkScenes(scenes) {
  if (!Array.isArray(scenes) || scenes.length === 0) return null;
  const cleaned = [];
  // Without overrides scenes count 1, 2, 3. Afterwards numbers may be missing, never reordered.
  const edited = scenes.some((s) => s?.edited === true);
  let last = 0;
  for (let i = 0; i < scenes.length; i++) {
    const s = scenes[i];
    if (!s || typeof s !== "object" || Array.isArray(s)) return null;
    if (edited ? s.scene !== null && !(Number.isSafeInteger(s.scene) && s.scene > last) : s.scene !== i + 1) return null;
    last = s.scene ?? last;
    if (typeof s.start !== "number" || !Number.isFinite(s.start) || s.start < 0) return null;
    if (typeof s.end !== "number" || !Number.isFinite(s.end) || s.end <= s.start) return null;
    if (!SCENE_LAYOUTS.includes(s.layout)) return null;
    if (s.speaker !== null && !SCENE_SIDES.includes(s.speaker)) return null;
    if (!Array.isArray(s.people)) return null;
    const people = [];
    for (const p of s.people) {
      if (!p || typeof p !== "object" || typeof p.id !== "string" || !p.id || !SCENE_SIDES.includes(p.side) || ![true, false, null].includes(p.speaking)) {
        return null;
      }
      people.push({ id: p.id, side: p.side, speaking: p.speaking });
    }
    if (typeof s.why !== "string" || !s.why) return null;
    if (s.edited !== undefined && s.edited !== true) return null;
    cleaned.push({
      scene: s.scene,
      start: Number(s.start.toFixed(3)),
      end: Number(s.end.toFixed(3)),
      layout: s.layout,
      speaker: s.speaker,
      people,
      why: s.why,
      ...(s.edited === true ? { edited: true } : {}),
    });
  }
  return cleaned;
}

// The shape every other fallback has: what gave way, what took over and a fixed reason.
const SPEAKER_FALLBACK = Object.freeze({ from: "speaker_check", to: "largest_face", reason: "speaker_check_failed" });

// Only there when it went wrong. Without it, a shot that follows the wrong person
// looks like a choice.
const speakerDoubt = ({ speakerChecked, speakerCheckedTo }) => speakerChecked === false ? {
  speakerChecked: false,
  ...(Number.isFinite(speakerCheckedTo) && speakerCheckedTo > 0 && { speakerCheckedTo: Number(speakerCheckedTo.toFixed(3)) }),
  fallbacks: [{ ...SPEAKER_FALLBACK }],
} : {};

/**
 * What a reply must say when the speaker check did not finish: the fields of the
 * result that a short receipt leaves out, and a `warning` in plain words. Empty when
 * all is well. `supplied` means the analysis came from a file, where running the same
 * command again changes nothing.
 */
export function speakerNotice({ speakerChecked, speakerCheckedTo, fallbacks } = {}, { supplied = false } = {}) {
  if (speakerChecked !== false) return {};
  const at = Math.floor(speakerCheckedTo ?? 0), clock = `${Math.floor(at / 60)}:${String(at % 60).padStart(2, "0")}`;
  const what = at > 0
    ? `Couldn't check who is speaking after ${clock}, so scenes with several people after that follow the largest face.`
    : "Couldn't check who is speaking, so scenes with several people follow the largest face.";
  return {
    speakerChecked,
    ...(speakerCheckedTo !== undefined && { speakerCheckedTo }),
    fallbacks,
    warning: `${what} ${supplied ? "The supplied analysis has this gap. Leave it out to check again." : "Nothing was kept for the next run, so run it again to retry."} Scene numbers can change. Use start and end for edits.`,
  };
}

/**
 * Everything a reply must say about a result that is saved but not as good as it looks:
 * speakerNotice(), and how long a damaged original made the picture stand still. One
 * `warning` holds it all.
 */
export function resultNotice(result = {}, options) {
  if (result.layout === "fit" && result.speakerChecked === false && result.localFit) return { speakerChecked: false, warning: "FFmpeg kept the whole picture. Speaker tracking was unavailable." };
  const { warning, ...fields } = speakerNotice(result, options), { frozenSeconds } = result;
  const frozen = frozenSeconds > 0 && `Part of the original is damaged, so about ${Math.max(0.1, Number(frozenSeconds.toFixed(1)))} s of the new video shows a still picture. Check it before you share it.`;
  const said = [warning, frozen].filter(Boolean).join(" ");
  return { ...fields, ...(frozen && { frozenSeconds }), ...(said && { warning: said }) };
}

/** What the page says about the new video (or scene plan), in a fixed order. Anything that cannot be true is an error. */
export function checkReframeFacts(facts, { analyzeOnly = false, needsAnalysis = true, overrides = [] } = {}) {
  const whole = (key, least) => Number.isSafeInteger(facts?.[key]) && facts[key] >= least;
  const scenes = facts?.scenes === undefined ? undefined : checkScenes(facts.scenes);
  const dimsOk = analyzeOnly
    ? ["originalWidth", "originalHeight", "shots"].every((key) => whole(key, 1))
    : ["width", "height", "originalWidth", "originalHeight", "shots"].every((key) => whole(key, 1)) &&
      facts.width * 16 === facts.height * 9;
  const known = dimsOk &&
    ["speakerCuts", "wholePictureScenes"].every((key) => whole(key, 0)) &&
    Number.isFinite(facts.durationSec) && facts.durationSec > 0 &&
    LAYOUTS.includes(facts.layout) &&
    Array.isArray(scenes);
  if (!known) {
    throw new ToolError("The vertical video did not come out right.", {
      hint: "Nothing was saved. Run the command again, or try an MP4 copy of the video.",
    });
  }
  // A retry can split the picture differently. Keep the time ranges, but never
  // offer a number that could point at a different stretch on the next call.
  if (!needsAnalysis || facts.speakerChecked === false || facts.doubtful) {
    if (overrides.some(o => o.scene !== undefined)) {
      throw inputError("Scene numbers are unavailable for this analysis.", "Use start and end instead of scene for each edit.");
    }
    for (const scene of scenes) scene.scene = null;
  }
  const { width, height, originalWidth, originalHeight, durationSec, shots, speakerCuts, layout, wholePictureScenes } = facts;
  if (analyzeOnly) {
    return {
      analyzedOnly: true,
      originalWidth,
      originalHeight,
      durationSec: Number(durationSec.toFixed(3)),
      shots,
      speakerCuts,
      layout,
      wholePictureScenes,
      ...speakerDoubt(facts),
      scenes,
    };
  }
  return {
    width,
    height,
    originalWidth,
    originalHeight,
    durationSec: Number(durationSec.toFixed(3)),
    // Only there when some of the original was too damaged to read.
    ...(Number.isFinite(facts.frozenSeconds) && facts.frozenSeconds > 0 && { frozenSeconds: Number(facts.frozenSeconds.toFixed(2)) }),
    shots,
    speakerCuts,
    layout,
    wholePictureScenes,
    ...speakerDoubt(facts),
    scenes,
  };
}

function reframerAddress(url) {
  const { protocol, hostname } = new URL(url);
  if (protocol !== "http:" || !LOOPBACK.includes(hostname) || !url.endsWith("/")) {
    throw new ToolError("Could not start the local video reframer.");
  }
  return url;
}

// One line for each step. The fractions are OPENED and ANALYZED in the website's
// src/tools/reframe-video/agent.js.
const progressMessage = (fraction, needsAnalysis, reused, analyzeOnly) => fraction < 0.01 ? "Opening the video"
  : analyzeOnly ? "Finding scenes and people"
  : needsAnalysis && !reused && fraction < 0.7 ? "Finding scenes and people"
  : "Making the vertical video";

const loadServer = async () => (await import("../core/reframe-server.mjs")).startReframeServer;

// Waits for cleanup, but never forever.
async function settle(work, timeout) {
  let timer;
  await Promise.race([Promise.resolve(work).catch(() => {}), new Promise((resolve) => { timer = setTimeout(resolve, timeout); })]);
  clearTimeout(timer);
}

/**
 * `mode` is a request: "auto" follows the speaker, "split" stacks two people and
 * "fit" keeps the whole picture, which needs no model. `layout` in the result is
 * what was used. `speakerChecked: false` in the result means the check of who is
 * speaking did not finish; speakerNotice() puts that in words. `parts` replaces the
 * browser, the server, the origins, the temporary folder or the time limits in tests.
 */
export async function reframeVideo({
  inputPath,
  outputPath,
  mode = "auto",
  size,
  autoSplit = true,
  analyzeOnly = false,
  overrides = [],
  overridesPath,
  analysisIn,
  analysisOut,
  useAnalysisCache = true,
  offline = false,
  overwrite = false,
  onProgress = () => {},
  signal,
} = {}, parts = {}) {
  signal?.throwIfAborted();
  if (!MODES.includes(mode)) throw inputError("mode must be auto, split or fit.", "Leave it out to follow the speaker.");
  if (!SIZES.includes(size)) throw inputError("size must be 720 or 1080.", "Leave it out to match the source resolution.");
  for (const [name, value] of Object.entries({ autoSplit, analyzeOnly, useAnalysisCache, offline, overwrite })) {
    if (typeof value !== "boolean") throw inputError(`${name} must be true or false.`, "Pass a boolean, not text or a number.");
  }
  let cleanOverrides;
  try {
    cleanOverrides = validateOverrides(overrides);
  } catch (err) {
    throw inputError(err.message, "Check each override's scene or start/end, layout, speaker, offsetX and panel.");
  }
  if (analyzeOnly && outputPath !== undefined && outputPath !== null && String(outputPath).trim() !== "") {
    throw inputError(
      "Cannot combine outputPath with analyzeOnly.",
      "Omit outputPath to inspect scenes, or omit analyzeOnly to save the MP4.",
    );
  }

  const absInput = await ensureReadableVideo(inputPath, signal);
  const inputPaths = [absInput];
  if (overridesPath) inputPaths.push(overridesPath);
  if (typeof analysisIn === "string" && analysisIn.trim()) inputPaths.push(localPath(analysisIn));
  const outPath = analyzeOnly
    ? null
    : await assertOutputPathAllowed(resolveOutputPath(absInput, outputPath, "mp4", "-vertical"), {
        overwrite, inputPaths,
      });
  const analysisInputs = outPath ? [...inputPaths, outPath] : inputPaths;
  const analysisOutPath = analysisOut !== undefined && analysisOut !== null && String(analysisOut).trim() !== ""
    ? await assertOutputPathAllowed(resolveOutputPath(absInput, analysisOut, "json"), {
        overwrite, inputPaths: analysisInputs,
      })
    : null;

  const needsAnalysis = mode !== "fit" || overridesNeedAnalysis(cleanOverrides);
  let cachedAnalysis = null;
  let analysisSource = null;
  let cacheMeta = null;
  let source = null;

  if (analysisIn !== undefined && analysisIn !== null && String(analysisIn).trim() !== "") {
    const ext = await readExternalAnalysis(analysisIn, absInput, { signal });
    cachedAnalysis = ext.analysis;
    analysisSource = "external";
    source = ext.source;
  } else if (needsAnalysis && analysisOutPath) {
    // Before anything looks at the video. If it changes later, the saved file will not match it.
    source = await videoSource(absInput, signal);
  }
  if (!cachedAnalysis && needsAnalysis && useAnalysisCache) {
    cacheMeta = await computeAnalysisKey(absInput, parts.origins);
    const hit = await readCachedAnalysis(cacheMeta.key, { expectedPinHash: cacheMeta.modelPinHash });
    if (hit) {
      cachedAnalysis = hit;
      analysisSource = "cache";
    }
  }

  // A matching source hash doesn't tell us whether an older analyzer
  // measured the playback span correctly. Check before planning or copying.
  if (cachedAnalysis) {
    const { analysisTimingIssue } = await import("../video-runtime/reframe-native.js");
    const duration = cachedAnalysis.duration ?? cachedAnalysis.length ?? cachedAnalysis.shots.at(-1).end;
    const issue = await analysisTimingIssue(await openAsBlob(absInput), duration,
      analysisSource === "external" ? PLAN_TOLERANCE_SEC : null);
    signal?.throwIfAborted();
    if (issue === "long") throw inputError("The analysis does not match this video.");
    let stale = issue === "short";
    if (stale) {
      // FFmpeg can round a fractional movie tick to zero or exclude Opus
      // pre-roll. Require a match on its own clock, never a wider tolerance.
      const native = await import("../core/native-reframe.mjs")
        .then(({ inspectVideo }) => inspectVideo(absInput, signal)).catch(() => null);
      if (native && Math.abs(duration - native.video.duration) <= 0.000002) stale = false;
    }
    signal?.throwIfAborted();
    if (stale) {
      if (analysisSource === "external") throw inputError("The analysis misses speech before the first picture.",
        "Leave out --analysis-in to check this video again.");
      await dropCachedAnalysis(cacheMeta.key);
      cachedAnalysis = analysisSource = null;
    }
  }

  // Plan from a saved analysis right away. It shows a wrong override before Chrome has
  // to open, and a saved analysis that is damaged in a way its checks do not see.
  let planned = null;
  if (cachedAnalysis && (analyzeOnly || needsAnalysis)) {
    try {
      planned = planForAgent(cachedAnalysis, { mode, size, autoSplit, overrides: cleanOverrides });
    } catch (err) {
      if (err?.code === "invalid_input") throw inputError(err.message, OVERRIDE_HINT);
      if (analysisSource === "external") {
        throw inputError("The analysis file is damaged.", "Leave it out to look at the video again.");
      }
      // Our own copy is no good. Look at the video again.
      await dropCachedAnalysis(cacheMeta.key);
      cachedAnalysis = analysisSource = null;
    }
  }

  // A checked analysis needs neither Chrome nor a model to inspect.
  if (analyzeOnly && cachedAnalysis) {
    const durationSec = cachedAnalysis.duration ?? cachedAnalysis.length ?? planned.plan.segments.at(-1)?.end ?? 0;
    const facts = checkReframeFacts({
      analyzedOnly: true,
      originalWidth: cachedAnalysis.width,
      originalHeight: cachedAnalysis.height,
      durationSec,
      ...planned.summary,
      ...(speakerCheckFailed(cachedAnalysis) && { speakerChecked: false, speakerCheckedTo: cachedAnalysis.speakerCheckedTo }),
      doubtful: cachedAnalysis.doubtful,
      scenes: planned.scenes,
    }, { analyzeOnly: true, needsAnalysis, overrides: cleanOverrides });
    noteFallbacks(facts.fallbacks);
    const savedAnalysisPath = analysisOutPath
      ? await writeExternalAnalysis(analysisOutPath, cachedAnalysis, source, { overwrite, inputPaths: analysisInputs, signal })
      : null;
    onProgress?.({ stage: "done", message: "Scene plan ready", progress: 1 });
    return {
      tool: "reframe-video",
      inputPath: absInput,
      ...facts,
      analysisCached: true,
      ...(savedAnalysisPath ? { analysisPath: savedAnalysisPath } : {}),
    };
  }

  const analysisBytes = needsAnalysis && cachedAnalysis
    ? Buffer.from(JSON.stringify(cachedAnalysis), "utf8")
    : null;
  const captureAnalysis = needsAnalysis && !cachedAnalysis && (useAnalysisCache || Boolean(analysisOutPath));

  // Whatever ends the job early lands in `stop`: the caller, the time limit, a
  // model that could not be had or Chrome going away. Every wait below races it.
  const stop = new AbortController();
  const stopped = new Promise((_, reject) => stop.signal.addEventListener("abort", () => reject(stop.signal.reason), { once: true }));
  stopped.catch(() => {});
  const orStop = (work) => Promise.race([work, stopped]);
  const cancel = () => stop.abort(signal.reason);
  signal?.addEventListener("abort", cancel, { once: true });
  if (signal?.aborted) cancel();
  const timer = setTimeout(() => stop.abort(coded(new ToolError("The video took too long to reframe.", {
    hint: "Try a shorter video, or close other apps first.",
  }), "timeout")), parts.limitMs ?? LIMIT_MS);
  const tell = (event) => { if (!stop.signal.aborted) onProgress?.(event); };

  const root = parts.tempDir ?? tmpdir(), swept = sweepChromeHomes(root).catch(() => 0); // Beside the job, never ahead of it.
  let launching, starting, home;
  // The last chance when something else ends this process. Playwright, which starts
  // listening later, stops Chrome in the same moment, so this may leave a little.
  const leave = () => { try { if (home) rmSync(home.dir, REMOVE); } catch { /* The next run sweeps. */ } };
  const engine = process.env.TOOLDRAWER_VIDEO_ENGINE;
  const canRender = (parts.allowFallback ?? !parts.chromium) && engine !== "chrome" && (needsAnalysis || (!analyzeOnly && !analysisIn && !analysisOut && !cleanOverrides.length));
  // Both renderers deliver the same MP4 and optional scene file together.
  const saveResult = (video, expectedBytes, analysis) => withOutputGroup({ overwrite, signal: stop.signal }, async stage => {
    const options = { overwrite, signal: stop.signal, stage };
    const saved = analyzeOnly ? null : await saveMp4(video, outPath, { ...options, expectedBytes, inputPaths });
    const analysisPath = analysisOutPath && analysis && await writeExternalAnalysis(analysisOutPath, analysis, source, {
      ...options, inputPaths: analysisInputs,
    });
    return { ...saved, ...(analysisPath && { analysisPath }) };
  });
  const render = async () => {
    const { localVideo, scratchDirectory } = await import("../core/local-video.mjs");
    const options = { signal: stop.signal, overwrite, offline, tell };
    if (!needsAnalysis) {
      const result = await localVideo({ tool: "reframe-video", size, inputPath: absInput, inputPaths, outPath, ...options });
      delete result.speakerChecked;
      return result;
    }
    const { inspectVideo, trackSpeakers, renderPlan } = await import("../core/native-reframe.mjs");
    const media = await inspectVideo(absInput, stop.signal);
    const analysis = cachedAnalysis ?? await trackSpeakers(absInput, media.video, options);
    if (analysis.width !== media.video.width || analysis.height !== media.video.height ||
        Math.abs(analysis.duration - media.video.duration) > PLAN_TOLERANCE_SEC) throw inputError("The analysis does not match this video.");
    if (!cachedAnalysis && useAnalysisCache && validateAnalysisObject(analysis)) {
      cacheMeta ??= await computeAnalysisKey(absInput, parts.origins);
      await writeCachedAnalysis(cacheMeta.key, encodeCacheEnvelope(analysis, cacheMeta));
    }
    try {
      planned ??= planForAgent(analysis, { mode, size, autoSplit, overrides: cleanOverrides });
    } catch (err) {
      if (err?.code === "invalid_input") throw inputError(err.message, OVERRIDE_HINT);
      throw err;
    }
    const facts = checkReframeFacts({
      analyzedOnly: analyzeOnly, originalWidth: analysis.width, originalHeight: analysis.height,
      width: planned.analysis.out.w, height: planned.analysis.out.h, durationSec: analysis.duration,
      ...planned.summary, scenes: planned.scenes, doubtful: analysis.doubtful,
      ...(speakerCheckFailed(analysis) && { speakerChecked: false, speakerCheckedTo: analysis.speakerCheckedTo }),
    }, { analyzeOnly, needsAnalysis, overrides: cleanOverrides });
    noteFallbacks(facts.fallbacks);
    const dir = analyzeOnly ? null : await scratchDirectory(outPath);
    try {
      const output = dir && join(dir, "vertical.mp4");
      // The plan keeps the original's length. A receipt for a new video gives that video's own.
      const plays = dir && await renderPlan(absInput, output, media, planned.plan, options);
      const saved = await saveResult(output, dir && (await stat(output)).size, analysis);
      tell({ stage: "done", message: analyzeOnly ? "Scene plan ready" : "Vertical video saved", progress: 1 });
      return { tool: "reframe-video", engine: "ffmpeg", inputPath: absInput, ...facts, ...(plays && { durationSec: Number(plays.toFixed(3)) }), ...saved,
        analysisCached: !!cachedAnalysis };
    } finally {
      // A scratch cleanup failure cannot change the outcome of the export.
      if (dir) await rm(dir, REMOVE).catch(() => {});
    }
  };
  let chromeActive = true, opening = false, wroteOutput = false;
  const closeChrome = async () => {
    chromeActive = false;
    const closingLaunch = launching, closingServer = starting;
    launching = starting = undefined;
    await settle(Promise.allSettled([
      closingLaunch?.then(context => context.close()),
      closingServer?.then(server => server.close()),
    ]), parts.closeMs ?? CLOSE_MS);
  };
  try {
    if (canRender && engine === "ffmpeg") {
      return await render();
    }
    tell({ stage: "start", message: "Opening Chrome in the background" });
    opening = true;
    const chromium = parts.chromium ?? await loadChrome("reframe-video");
    stop.signal.throwIfAborted();
    // Chrome first: without it there is no reason to download the models. The
    // profile is new and deleted afterwards. Unlike a private window it lives on
    // disk, so a long video does not fill the memory.
    home = await makeChromeHome(root).catch((cause) => {
      throw coded(new ToolError("Could not make a temporary folder for Chrome.", {
        hint: "Free some disk space, or set TMPDIR to a folder you can write to.", cause,
      }), nodeErrorCode(cause));
    });
    stop.signal.throwIfAborted();
    // A program that handles these signals itself closes Chrome through `signal`.
    const unheard = (name) => process.listenerCount(name) === 0;
    launching = chromium.launchPersistentContext(home.profile, {
      channel: "chrome",
      headless: true,
      chromiumSandbox: true,
      acceptDownloads: true,
      serviceWorkers: "block",
      timeout: START_MS,
      downloadsPath: home.files,
      artifactsDir: home.files,
      args: CHROME_ARGS,
      handleSIGINT: unheard("SIGINT"),
      handleSIGTERM: unheard("SIGTERM"),
      handleSIGHUP: unheard("SIGHUP"),
    });
    const context = await orStop(launching).catch((error) => { throw stop.signal.aborted ? error : launchError(error); });
    opening = false;
    context.on("close", () => { if (chromeActive) stop.abort(chromeStopped()); });
    process.once("exit", leave);

    const startServer = parts.startReframeServer ?? await loadServer();
    // A missing model ends the job at once. The page could carry on without the
    // one that hears who speaks, and the result would look finished.
    starting = startServer({
      mode,
      needsAnalysis,
      analysisBytes,
      offline,
      signal: stop.signal,
      onProgress: tell,
      onFailure: (error) => { if (chromeActive) stop.abort(error); },
      ...(parts.origins ? { origins: parts.origins } : {}),
    });
    const server = await orStop(starting);
    const base = reframerAddress(server.url);
    await orStop(context.route("**/*", (route) => (insidePage(route.request().url(), base)
      ? route.continue() : route.abort("blockedbyclient")).catch(() => {})));

    const page = context.pages()[0] ?? await orStop(context.newPage());
    page.on("crash", () => { if (chromeActive) stop.abort(chromeStopped()); });
    await orStop(page.exposeFunction("tooldrawerProgress", (fraction) => {
      if (Number.isFinite(fraction)) {
        tell({
          stage: "edit",
          message: progressMessage(fraction, needsAnalysis, Boolean(analysisBytes), analyzeOnly),
          progress: Math.min(0.97, Math.max(0, fraction)),
        });
      }
    }));
    await orStop(page.goto(base, { waitUntil: "domcontentloaded", timeout: START_MS }));
    // Chrome opens the file itself. Its contents never pass through this process.
    await orStop(page.locator("input[type=file]").setInputFiles(absInput, { timeout: START_MS }));

    const agentOptions = { mode };
    if (size !== undefined) agentOptions.size = size;
    if (autoSplit !== true) agentOptions.autoSplit = autoSplit;
    if (analyzeOnly) agentOptions.analyzeOnly = true;
    if (cleanOverrides.length) agentOptions.overrides = cleanOverrides;
    if (analysisBytes) {
      agentOptions.analysisUrl = `${base}analysis.json`;
      agentOptions.analysisStrict = analysisSource === "external";
    }
    if (server.gpu) agentOptions.gpu = true; // The page then looks for a real card, and works without one.

    const evalArg = { agent: `${base}reframe-agent.js`, options: agentOptions };
    if (captureAnalysis) evalArg.captureAnalysis = true;
    const made = await orStop(page.evaluate(reframeInPage, evalArg));
    if (made.failure) throw pageError(made.failure);
    const facts = checkReframeFacts(made.facts, { analyzeOnly, needsAnalysis, overrides: cleanOverrides });
    noteFallbacks(facts.fallbacks);

    let toSave = analysisOutPath && cachedAnalysis;
    if (made.hasAnalysis && captureAnalysis) {
      const [analysisDownload] = await orStop(Promise.all([
        page.waitForEvent("download", { timeout: START_MS }),
        page.evaluate(saveAnalysisInPage),
      ]));
      const downloadedPath = await orStop(analysisDownload.path());
      if (downloadedPath) {
        try {
          const gzBytes = await readFile(downloadedPath);
          const jsonBytes = gzBytes.length >= 2 && gzBytes[0] === 0x1f && gzBytes[1] === 0x8b
            ? gunzipSync(gzBytes, { maxOutputLength: MAX_JSON_BYTES })
            : gzBytes;
          const freshAnalysis = JSON.parse(jsonBytes.toString("utf8"));
          if (validateAnalysisObject(freshAnalysis)) {
            // An analysis that is not fit to keep encodes to null, and null is not written.
            if (useAnalysisCache) {
              cacheMeta ??= await computeAnalysisKey(absInput, parts.origins);
              await writeCachedAnalysis(cacheMeta.key, encodeCacheEnvelope(freshAnalysis, cacheMeta));
            }
            if (analysisOutPath) toSave = freshAnalysis;
          }
        } catch (err) {
          if (analysisOutPath) throw err;
        }
      }
    }
    if (analysisOutPath && needsAnalysis && !toSave) {
      throw new ToolError("The scene analysis could not be saved.", { hint: "Nothing was saved. Look at the video again." });
    }
    if (analyzeOnly) {
      wroteOutput = true;
      const saved = await saveResult(null, null, toSave);
      tell({ stage: "done", message: "Scene plan ready", progress: 1 });
      return {
        tool: "reframe-video",
        inputPath: absInput,
        ...facts,
        analysisCached: Boolean(analysisBytes),
        ...saved,
      };
    }

    tell({ stage: "output", message: "Saving the MP4", progress: 0.98 });
    const [download] = await orStop(Promise.all([page.waitForEvent("download", { timeout: START_MS }), page.evaluate(saveInPage)]));
    let slow;
    const copied = await orStop(Promise.race([download.path(), new Promise((_, reject) => {
      slow = setTimeout(() => reject(chromeStopped()), COPY_MS);
    })])).finally(() => clearTimeout(slow));
    wroteOutput = true;
    const saved = await saveResult(copied, made.size, toSave);
    tell({ stage: "done", message: "Vertical video saved", progress: 1 });
    return {
      tool: "reframe-video",
      inputPath: absInput,
      ...facts,
      ...saved,
      analysisCached: Boolean(analysisBytes),
    };
  } catch (error) {
    if (error instanceof OutputRecoveryError) throw error;
    signal?.throwIfAborted();
    if (stop.signal.aborted) throw stop.signal.reason;
    const chromeUnsupported = !wroteOutput && (error?.errCode === "not_supported" || error?.code === "not_supported");
    if ((opening || chromeUnsupported) && canRender && !process.env.TOOLDRAWER_CHROME_PATH?.trim() && !engine) {
      const { nativeSupport } = await import("../core/native-support.mjs");
      const { ffprobe, h264, aac, speakerTracking } = await nativeSupport(stop.signal);
      if (ffprobe && h264 && aac && (!needsAnalysis || speakerTracking)) {
        await closeChrome();
        return await render();
      }
    }
    // Playwright's errors have no code. They name its own methods, which help nobody here.
    throw error instanceof ToolError || error?.code ? error : chromeStopped(error);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
    stop.abort();
    chromeActive = false;
    // Start both cleanups immediately, including when the caller cancels during
    // startup. A late launch still closes. Playwright owns the temporary Chrome
    // process and enforces its own launch and shutdown deadlines. Don't block
    // the MCP queue for their entire duration.
    await settle(Promise.allSettled([
      launching?.then(context => context.close()),
      starting?.then(server => server.close()),
      swept,
    ]).then(() => home && rm(home.dir, REMOVE)).finally(() => process.off("exit", leave)), parts.closeMs ?? CLOSE_MS);
  }
}
