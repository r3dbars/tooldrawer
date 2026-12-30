// Edit Video from a terminal or an agent. The website's own editor runs in the
// installed Google Chrome, with no window and an empty temporary profile. The
// video goes from the disk into that page and back. Nothing else is reachable
// from the page, so it cannot leave this computer.
import { assertOutputPathAllowed, ensureReadableFile, resolveOutputPath } from "../core/io.mjs";
import { inputError, networkError, ToolError, unsupportedError } from "../core/errors.mjs";
import { CHROME_ARGS, LOOPBACK, chromeLaunchError, loadChrome } from "../core/chrome.mjs";
import { ensureReadableVideo, VIDEO_HINT, source } from "../core/video-input.mjs";
import { CLI_ERROR_CODES, coded } from "../core/reasons.mjs";
import { captionFileKey, readCachedCaptionWords, writeCachedCaptionWords } from "../core/caption-cache.mjs";
import { layoutError, subtitleWords, timingError } from "../core/subtitle-input.mjs";
import { checkFacts, saveMp4 } from "../core/video-output.mjs";
import { describeCuts, listWords, readAnalysis, readCuts, saveAnalysis } from "../core/edit-words.mjs";
import { readWordTimes } from "../shared/caption-paint.js";
import { decodeTranscript, TRANSCRIPT_ENCODING_ADVICE } from "../shared/formats.js";
import { applyEdits, createEdits } from "../shared/edits.js";

const START_MS = 60_000;
// A half-hour video on a slow computer, after a slow first download, still fits.
const LIMIT_MS = 4 * 60 * 60_000;
// The download only copies a finished file from one place on this disk to another.
const COPY_MS = 10 * 60_000;
const CLOSE_MS = 5000;

// ---- Runs inside the page, so each must stay self-contained ----
async function editInPage({ agent, edits }) {
  try {
    const { run } = await import(agent);
    const [file] = document.querySelector("input[type=file]").files;
    let told = -1;
    const { blob, ...facts } = await run(file, edits, (fraction) => {
      if (fraction < 1 && fraction - told < 0.01) return;
      told = fraction;
      globalThis.tooldrawerProgress(fraction).catch(() => {});
    });
    if (!blob) return { facts };
    globalThis.tooldrawerVideo = blob;
    return { facts, size: blob.size };
  } catch (error) {
    return { failure: { message: String(error?.message ?? error), code: error?.code, plain: error?.plain === true } };
  }
}

function saveInPage() {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(globalThis.tooldrawerVideo);
  link.download = "edited.mp4";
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

/** A failure the page reported, as this package's error. Only wording written for people is passed on. */
export function pageError({ message, code, plain } = {}, tool = "edit-video") {
  // The page's sentence is shared with Remove Fillers & Pauses.
  const text = !plain || !message ? "Could not edit this video."
    : tool === "add-captions" ? message.replace(/no words to edit\.$/, "no words to caption.") : message;
  const hint = code === "empty_input" && /no sound|sound .*empty|no speech/i.test(text)
    ? tool === "add-captions" ? "Choose a video with speech or supply timed words." : "Choose a video with speech."
    : code === "too_large" ? "Trim the video to 30 minutes or less, or export a smaller copy."
    : VIDEO_HINT;
  const error = INPUT_CODES.has(code) ? inputError(text, hint)
    : UNSUPPORTED_CODES.has(code) ? unsupportedError(text, `Use Chrome with H.264 and AAC encoding on macOS or Windows, or open https://tooldrawer.app/${tool}.`)
    : NETWORK_CODES.test(code) ? networkError(text, "Check your connection and run the command again.")
    : new ToolError(text, { hint: "Run the command again. If it keeps happening, try a shorter video or an MP4 copy.", cause: plain ? undefined : message });
  return CLI_ERROR_CODES.includes(code) ? coded(error, code) : error;
}

/** Why Chrome could not be opened. */
export function launchError(cause, tool = "edit-video") {
  return chromeLaunchError(tool, cause);
}

/** True for the editor's own server and for data the page made itself. */
export function insidePage(url, base) {
  return url.startsWith(base) || url.startsWith("data:") || url.startsWith(`blob:${new URL(base).origin}/`);
}

function editorAddress(url) {
  const { protocol, hostname } = new URL(url);
  if (protocol !== "http:" || !LOOPBACK.includes(hostname) || !url.endsWith("/")) {
    throw new ToolError("Could not start the local video editor.");
  }
  return url;
}

// One line for each step. The fractions are HEARD and LOOKED in the website's
// src/tools/edit-video/agent.js.
export const progressMessage = (fraction, analyzeOnly = false) => fraction < 0.03 ? "Reading the sound"
  : fraction < 0.7 ? "Finding fillers and pauses" : analyzeOnly ? "Listing the words" : "Making the new video";

const loadServer = async () => (await import("../core/video-server.mjs")).startVideoServer;

// Waits for cleanup, but never forever.
async function settle(work, timeout) {
  let timer;
  await Promise.race([Promise.resolve(work).catch(() => {}), new Promise((resolve) => { timer = setTimeout(resolve, timeout); })]);
  clearTimeout(timer);
}

/** `parts` replaces the browser, the server or the time limit in tests. */
export function editVideo(options, parts) {
  return runVideo(options, parts);
}

const styles = { highlight: "mark", karaoke: "sing", classic: "classic", stack: "stack", editorial: "serif", solo: "solo" };
const colors = { gold: "#ffdc41", mint: "#77ffbc", pink: "#ff98d1", sky: "#92e4ff", white: "#ffffff" };

async function readSidecar(path, subtitles = false) {
  const { readFile, stat } = await import("node:fs/promises");
  const maxReviewBytes = 4_000_000;
  if ((await stat(path)).size > maxReviewBytes) throw inputError("Choose a review file up to 4 MB.", "Use only the timed words, layout or settings for this video.");
  const bytes = await readFile(path);
  let raw;
  // JSON and subtitles share the decoder, which strips a byte order mark.
  try { raw = decodeTranscript(bytes); }
  catch { throw inputError(TRANSCRIPT_ENCODING_ADVICE, "Export the timed words, subtitles or layout again, then pass the new copy."); }
  if (subtitles && /\.(srt|vtt)$/i.test(path)) return subtitleWords(raw);
  try {
    return JSON.parse(raw);
  } catch {
    throw inputError("Choose a readable JSON file.", "Check that the file finished saving and contains valid JSON.");
  }
}

export async function captionConfig(file) {
  const data = await readSidecar(await ensureReadableFile(file));
  const keys = ["style", "color", "position", "maxWords", "maxLines", "fontSize", "font", "textColor", "highlightColor", "safeMargin"];
  if (!data || Array.isArray(data) || typeof data !== "object" || Object.entries(data).some(([key, value]) =>
    !keys.includes(key) || !["string", "number"].includes(typeof value))) {
    throw inputError("Use only caption style settings in the JSON file.", "Allowed keys: " + keys.join(", "));
  }
  return data;
}

async function probeDuration(inputPath, signal) {
  try {
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const { stdout } = await promisify(execFile)(
      "ffprobe",
      ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", ...source(inputPath)],
      { signal, timeout: 5000, windowsHide: true },
    );
    const duration = Number(String(stdout).trim());
    return Number.isFinite(duration) && duration > 0 ? duration : null;
  } catch {
    signal?.throwIfAborted();
    return null;
  }
}

export async function addCaptions({
  style = "highlight", color = "gold", wordsPath, layoutPath, position = "auto", cache = true, full = false,
  maxWords, maxLines, fontSize, font, textColor, highlightColor, safeMargin, previewStart = 0, previewDuration, dryRun = false, configPath, ...options
} = {}, parts) {
  if (!Object.hasOwn(styles, style) || !Object.hasOwn(colors, color)) {
    throw inputError("Unknown caption style or color.", "See tooldrawer add-captions --help.");
  }
  if (!["auto", "top", "center", "bottom"].includes(position) || typeof cache !== "boolean") throw inputError("Choose a valid caption position and cache setting.");
  for (const [key, value, min, max] of [["maxWords", maxWords, 1, 12], ["maxLines", maxLines, 1, 2], ["fontSize", fontSize, 8, 256]]) {
    if (value !== undefined && (!Number.isInteger(value) || value < min || value > max)) throw inputError(key + " must be an integer from " + min + " to " + max + ".");
  }
  if (safeMargin !== undefined && (!Number.isFinite(safeMargin) || safeMargin < 0 || safeMargin > 0.4)) throw inputError("Use a safe margin between 0 and 40%.");
  if (font !== undefined && (typeof font !== "string" || !/^[a-zA-Z][a-zA-Z0-9 -]{0,63}$/.test(font))) throw inputError("Choose an installed font family by name.");
  for (const tint of [textColor, highlightColor]) {
    if (tint !== undefined && (typeof tint !== "string" || !/^#[a-f0-9]{6}$/i.test(tint))) throw inputError("Use a six-digit hex color such as #FFD700.");
  }
  if (!Number.isFinite(previewStart) || previewStart < 0 || (previewStart && previewDuration === undefined) ||
      (previewDuration !== undefined && (!Number.isFinite(previewDuration) || previewDuration <= 0))) {
    throw inputError("Choose a non-negative preview start and a positive duration in seconds.");
  }
  const captions = { position, cache, dryRun, previewStart, previewDuration, style: styles[style], color: highlightColor ?? colors[color], includeWords: full === true,
    maxWords, maxLines, fontSize, font, textColor, safeMargin };
  const inputs = configPath ? [await ensureReadableFile(configPath)] : [];
  if (wordsPath !== undefined) {
    const path = await ensureReadableFile(wordsPath);
    inputs.push(path);
    const data = await readSidecar(path, true);
    captions.timings = data?.words ?? data;
    if (/\.(srt|vtt)$/i.test(path)) captions.fromVtt = true;
    if (!Array.isArray(captions.timings)) throw timingError("Choose a JSON array of timed words or a full caption result.");
    try {
      readWordTimes(captions.timings, Infinity);
    } catch {
      throw timingError();
    }
  }
  if (layoutPath !== undefined) {
    const path = await ensureReadableFile(layoutPath);
    inputs.push(path);
    const data = await readSidecar(path);
    const scenes = data?.scenes ?? data;
    if (!Array.isArray(scenes) || scenes.length === 0 || scenes.some((row, i) =>
      !Number.isFinite(row?.start) || !Number.isFinite(row.end) || row.start < 0 || row.end <= row.start ||
      (i && row.start < scenes[i - 1].end) || !["split", "follow", "fit", "slides"].includes(row.layout))) {
      throw layoutError("Choose ordered, non-overlapping scenes with start, end and layout from Reframe Video.");
    }
    captions.scenes = scenes.map(({ start, end, layout }) => ({ start, end, layout }));
  }
  const result = await runVideo(options, parts, captions, inputs);
  if (result.words) {
    const { phrases, subtitles } = await import("../shared/formats.js");
    const { roundedSubtitleCues, SAMPLE_RATE } = await import("../core/subtitle-clock.mjs");
    // A preview's duration can be shorter than the original word timeline.
    const samples = Math.max(1, Math.round(result.words.at(-1).end * SAMPLE_RATE));
    result.srt = subtitles(roundedSubtitleCues(phrases(result.words), samples));
  }
  return result;
}

async function runVideo({
  inputPath,
  outputPath,
  removeFillers = true,
  shortenPauses = true,
  analyzeOnly = false,
  cuts = [],
  offline = false,
  overwrite = false,
  onProgress = () => {},
  signal,
} = {}, parts = {}, captions, inputs = []) {
  signal?.throwIfAborted();
  for (const [name, value] of Object.entries({ removeFillers, shortenPauses, analyzeOnly, offline, overwrite })) {
    if (typeof value !== "boolean") throw inputError(`${name} must be true or false.`, "Pass a boolean, not text or a number.");
  }
  const asked = readCuts(cuts);
  if (analyzeOnly && (asked.length || outputPath?.trim?.())) {
    throw inputError("analyzeOnly lists the words and saves no video.", "Omit cuts and outputPath, then pass them in the next call.");
  }
  if (!removeFillers && !shortenPauses && !asked.length && !analyzeOnly) {
    throw inputError("Nothing to edit: removeFillers and shortenPauses are both false.", "Set at least one of them to true, or pass cuts.");
  }
  const tool = captions ? "add-captions" : "edit-video";
  const absInput = await ensureReadableVideo(inputPath, signal);
  const inputPaths = [absInput, ...inputs];
  const outPath = analyzeOnly ? undefined : await assertOutputPathAllowed(resolveOutputPath(absInput, outputPath, "mp4", captions ? "-captioned" : "-edited"), {
    overwrite, inputPaths,
  });
  const analysis = captions ? null : await readAnalysis(absInput, signal);
  if (analyzeOnly && analysis) return listWords(absInput, analysis, true);
  if (asked.length && !analysis) {
    throw inputError("The words in this video have no numbers yet, or the file changed since they were listed.",
      "Call this again with analyzeOnly: true (CLI: --analyze-only), then choose cuts from the transcript it returns.");
  }
  const chosenCuts = asked.length ? describeCuts(asked, analysis.pieces) : [];
  const edits = {
    removeFillers, shortenPauses, ...(analyzeOnly && { analyzeOnly }), ...(analysis && { analysis }),
    ...(asked.length && { cuts: asked.map(({ from, to }) => [from - 1, to - 1]) }),
  };
  if (asked.length) {
    const tried = createEdits(structuredClone(analysis.pieces), analysis.length);
    applyEdits(tried, edits);
    if (tried.empty) throw inputError("These cuts leave nothing in the video.", "Leave out some of the cuts.");
  }
  const finish = async (made) => {
    if (!analyzeOnly) return { ...made, ...(asked.length && { chosenCuts }) };
    await saveAnalysis(absInput, made.analysis, stop.signal);
    tell({ stage: "done", message: "Words listed", progress: 1 });
    return listWords(absInput, made.analysis, false);
  };

  // Whatever ends the job early lands in `stop`: the caller, the time limit or
  // Chrome going away. Every wait below races it.
  const stop = new AbortController();
  const stopped = new Promise((_, reject) => stop.signal.addEventListener("abort", () => reject(stop.signal.reason), { once: true }));
  stopped.catch(() => {});
  const orStop = (work) => Promise.race([work, stopped]);
  const cancel = () => stop.abort(signal.reason);
  signal?.addEventListener("abort", cancel, { once: true });
  if (signal?.aborted) cancel();
  const timer = setTimeout(() => stop.abort(coded(new ToolError("The video took too long to edit.", {
    hint: "Try a shorter video, or close other apps first.",
  }), "timeout")), parts.limitMs ?? LIMIT_MS);
  const tell = (event) => { if (!stop.signal.aborted) onProgress?.(event); };

  let launching, starting, chromeActive = true, opening = false, wroteOutput = false;
  const engine = process.env.TOOLDRAWER_VIDEO_ENGINE;
  const canRender = (parts.allowFallback ?? !parts.chromium) && engine !== "chrome";
  const needsNative = Boolean(captions?.dryRun || captions?.previewDuration);
  const render = async () => {
    const { localVideo } = await import("../core/local-video.mjs");
    return finish(await localVideo({ tool, captions, inputPaths, ...edits, inputPath: absInput, outPath, signal: stop.signal, overwrite, offline, tell }));
  };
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
    if (canRender && (needsNative || engine === "ffmpeg")) {
      const { nativeSupport } = await import("../core/native-support.mjs");
      if (!captions || (await nativeSupport(stop.signal)).captions) return await render();
      if (engine === "ffmpeg") throw unsupportedError("The FFmpeg caption engine is unavailable.", "Check tooldrawer doctor --offline --json for missing codecs, ffprobe or the platform canvas package.");
    }
    if (captions?.dryRun) throw unsupportedError("Caption preflight requires FFmpeg and ffprobe.");
    if (captions?.previewDuration) throw unsupportedError("Caption previews require FFmpeg and ffprobe.", "Install FFmpeg with libx264 and AAC.");
    if (captions && !parts.chromium && (captions.timings || captions.scenes)) {
      const duration = await probeDuration(absInput, stop.signal);
      if (duration !== null) {
        if (captions.scenes?.at(-1)?.end > duration + 0.1) throw layoutError("The layout extends past this video.");
        if (captions.timings) {
          try {
            readWordTimes(captions.timings, duration, captions.fromVtt);
          } catch {
            throw timingError();
          }
        }
      }
    }
    let captionCacheKey = null, cachedTimings = null;
    if (captions && !captions.timings && captions.cache) {
      captionCacheKey = await captionFileKey(absInput);
      cachedTimings = await readCachedCaptionWords(captionCacheKey, stop.signal);
    }
    tell({ stage: "start", message: "Opening Chrome in the background" });
    opening = true;
    const chromium = parts.chromium ?? await loadChrome(tool);
    stop.signal.throwIfAborted();
    // Chrome first: without it there is no reason to download the models. An
    // empty path means a new temporary profile, deleted on close. Unlike a
    // private window it lives on disk, so a long video does not fill the memory.
    // A program that handles these signals itself closes Chrome through `signal`.
    const unheard = (name) => process.listenerCount(name) === 0;
    launching = chromium.launchPersistentContext("", {
      channel: "chrome",
      headless: true,
      chromiumSandbox: true,
      acceptDownloads: true,
      serviceWorkers: "block",
      timeout: START_MS,
      args: CHROME_ARGS,
      handleSIGINT: unheard("SIGINT"),
      handleSIGTERM: unheard("SIGTERM"),
      handleSIGHUP: unheard("SIGHUP"),
    });
    const context = await orStop(launching).catch((error) => { throw stop.signal.aborted ? error : launchError(error, tool); });
    opening = false;
    context.on("close", () => { if (chromeActive) stop.abort(chromeStopped()); });

    const startServer = parts.startVideoServer ?? await loadServer();
    starting = startServer({ tool, offline, signal: stop.signal, onProgress: tell });
    const server = await orStop(starting);
    const base = editorAddress(server.url);
    await orStop(context.route("**/*", (route) => (insidePage(route.request().url(), base)
      ? route.continue() : route.abort("blockedbyclient")).catch(() => {})));

    const page = context.pages()[0] ?? await orStop(context.newPage());
    page.on("crash", () => { if (chromeActive) stop.abort(chromeStopped()); });
    await orStop(page.exposeFunction("tooldrawerProgress", (fraction) => {
      if (Number.isFinite(fraction)) tell({ stage: "edit", message: captions ? (fraction < 0.68 ? "Timing words" : "Adding captions") : progressMessage(fraction, analyzeOnly), progress: Math.min(0.97, Math.max(0, fraction)) });
    }));
    await orStop(page.goto(base, { waitUntil: "domcontentloaded", timeout: START_MS }));
    // Chrome opens the file itself. Its contents never pass through this process.
    await orStop(page.locator("input[type=file]").setInputFiles(absInput, { timeout: START_MS }));

    const captureWords = Boolean(captions && !captions.timings && captions.cache);
    const captionsForPage = captions ? {
      ...captions,
      ...(cachedTimings && { cachedTimings }),
      ...(captureWords && { returnWords: true }),
    } : undefined;
    const edited = await orStop(page.evaluate(editInPage, { agent: `${base}agent.js`, edits: captionsForPage ? { captions: captionsForPage } : edits }));
    if (edited.failure) {
      // A model that failed to load is the better explanation, unless the video itself is the problem.
      const cause = INPUT_CODES.has(edited.failure.code) ? null : server.error();
      throw cause instanceof ToolError ? cause : pageError(edited.failure, tool);
    }
    if (analyzeOnly) return await finish(edited.facts ?? {});
    let facts;
    if (captions) {
      const { wordCount, durationSec, width, height, analysisCached, words } = edited.facts ?? {};
      if (!Number.isSafeInteger(wordCount) || wordCount <= 0 || !Number.isFinite(durationSec) || durationSec <= 0 ||
          !Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0 ||
          ((captions.includeWords || captureWords) && (!Array.isArray(words) || words.length !== wordCount))) {
        throw new ToolError("Could not verify the captioned video.");
      }
      if (captureWords && captionCacheKey && !analysisCached) {
        await writeCachedCaptionWords(captionCacheKey, words, stop.signal);
      }
      facts = {
        wordCount,
        durationSec,
        width,
        height,
        engine: "chrome",
        analysisCached: Boolean(analysisCached),
        ...(captions.includeWords && { words }),
      };
    } else facts = checkFacts(edited.facts);

    tell({ stage: "output", message: "Saving the MP4", progress: 0.98 });
    const [download] = await orStop(Promise.all([page.waitForEvent("download", { timeout: START_MS }), page.evaluate(saveInPage)]));
    let slow;
    const copied = await orStop(Promise.race([download.path(), new Promise((_, reject) => {
      slow = setTimeout(() => reject(chromeStopped()), COPY_MS);
    })])).finally(() => clearTimeout(slow));
    wroteOutput = true;
    const saved = await saveMp4(copied, outPath, {
      expectedBytes: edited.size, overwrite, inputPaths, signal: stop.signal,
    });
    tell({ stage: "done", message: captions ? "Captioned video saved" : "Edited video saved", progress: 1 });
    return await finish({ tool, inputPath: absInput, path: saved.path, ...facts, bytes: saved.bytes, sha256: saved.sha256 });
  } catch (error) {
    signal?.throwIfAborted();
    if (stop.signal.aborted) throw stop.signal.reason;
    const chromeUnsupported = !wroteOutput && (error?.errCode === "not_supported" || error?.code === "not_supported");
    if ((opening || chromeUnsupported) && canRender && !process.env.TOOLDRAWER_CHROME_PATH?.trim() && !engine) {
      const { nativeSupport, supportsNativeVideo } = await import("../core/native-support.mjs");
      if ((!captions && opening) || supportsNativeVideo(tool, await nativeSupport(stop.signal))) {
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
    // Start both cleanups immediately, including when the caller cancels during
    // startup. A late launch still closes. Playwright owns the temporary Chrome
    // process and enforces its own launch and shutdown deadlines. Don't block
    // the MCP queue for their entire duration.
    await closeChrome();
  }
}
