// Reframe Video from a terminal or an agent. The website's own reframer runs in
// the installed Google Chrome, with no window and an empty temporary profile.
// The video goes from the disk into that page and back. Nothing else is
// reachable from the page, so it cannot leave this computer.
import { assertOutputPathAllowed, ensureReadableFile, resolveOutputPath } from "../core/io.mjs";
import { inputError, networkError, ToolError, unsupportedError } from "../core/errors.mjs";
import { CLI_ERROR_CODES, coded } from "../core/reasons.mjs";
import { saveMp4 } from "../core/video-output.mjs";

const WEB = "https://tooldrawer.app/reframe-video";
const MODES = ["auto", "split", "fit"], LAYOUTS = ["follow", "split", "fit", "mixed"];
const START_MS = 60_000;
// A half-hour video on a slow computer, after a slow first download, still fits.
const LIMIT_MS = 4 * 60 * 60_000;
// The download only copies a finished file from one place on this disk to another.
const COPY_MS = 10 * 60_000;
const CLOSE_MS = 5000;

const LOOPBACK = ["127.0.0.1", "localhost", "[::1]"];
const CHROME_ARGS = [
  "--mute-audio", "--no-proxy-server", "--webrtc-ip-handling-policy=disable_non_proxied_udp",
  // A second lock behind the request filter, for anything Chrome itself might look up.
  `--host-resolver-rules=MAP * ~NOTFOUND , ${LOOPBACK.map((host) => `EXCLUDE ${host}`).join(" , ")}`,
];

// ---- Runs inside the page, so each must stay self-contained ----
async function reframeInPage({ agent, options }) {
  try {
    const { run } = await import(agent);
    const [file] = document.querySelector("input[type=file]").files;
    let told = -1;
    const { blob, plan, ...facts } = await run(file, options, (fraction) => {
      if (fraction < 1 && fraction - told < 0.01) return;
      told = fraction;
      globalThis.tooldrawerProgress(fraction).catch(() => {});
    });
    globalThis.tooldrawerVideo = blob;
    return { facts, size: blob.size };
  } catch (error) {
    return { failure: { message: String(error?.message ?? error), code: error?.code, plain: error?.plain === true } };
  }
}

function saveInPage() {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(globalThis.tooldrawerVideo);
  link.download = "vertical.mp4";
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
export function pageError({ message, code, plain } = {}) {
  const text = plain && message ? message : "Could not reframe this video.";
  const error = INPUT_CODES.has(code) ? inputError(text, "Use a wide MP4, MOV or WebM video up to 30 minutes long.")
    : UNSUPPORTED_CODES.has(code) ? unsupportedError(text, `Use Chrome with H.264 and AAC encoding on macOS or Windows, or open ${WEB}.`)
    : NETWORK_CODES.test(code) ? networkError(text, "Check your connection and run the command again.")
    : new ToolError(text, { hint: "Run the command again. If it keeps happening, try a shorter video or an MP4 copy.", cause: plain ? undefined : message });
  return CLI_ERROR_CODES.includes(code) ? coded(error, code) : error;
}

/** Why Chrome could not be opened. */
export function launchError(cause) {
  if (/distribution '.*' is not (found|supported)/.test(String(cause?.message))) {
    return unsupportedError("Reframe Video needs Google Chrome on this computer.",
      `Install it from https://www.google.com/chrome and run the command again, or use ${WEB}.`);
  }
  return coded(new ToolError("Google Chrome could not start.", { hint: `Update Chrome and try again, or use ${WEB}.`, cause }), "worker_failed");
}

/** True for the reframer's own server and for data the page made itself. */
export function insidePage(url, base) {
  return url.startsWith(base) || url.startsWith("data:") || url.startsWith(`blob:${new URL(base).origin}/`);
}

/** What the page says about the new video, in a fixed order. Anything that cannot be true is an error. */
export function checkReframeFacts(facts) {
  const whole = (key, least) => Number.isSafeInteger(facts?.[key]) && facts[key] >= least;
  const known = ["width", "height", "originalWidth", "originalHeight", "shots"].every((key) => whole(key, 1)) &&
    ["speakerCuts", "wholePictureScenes"].every((key) => whole(key, 0)) &&
    Number.isFinite(facts.durationSec) && facts.durationSec > 0 &&
    facts.width * 16 === facts.height * 9 && LAYOUTS.includes(facts.layout);
  if (!known) {
    throw new ToolError("The vertical video did not come out right.", {
      hint: "Nothing was saved. Run the command again, or try an MP4 copy of the video.",
    });
  }
  const { width, height, originalWidth, originalHeight, durationSec, shots, speakerCuts, layout, wholePictureScenes } = facts;
  return {
    width, height, originalWidth, originalHeight, durationSec: Number(durationSec.toFixed(3)),
    shots, speakerCuts, layout, wholePictureScenes,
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
const progressMessage = (fraction, mode) => fraction < 0.01 ? "Opening the video"
  : mode !== "fit" && fraction < 0.7 ? "Finding scenes and people" : "Making the vertical video";

async function loadChromium() {
  try {
    return (await import("playwright-core")).chromium;
  } catch (cause) {
    throw new ToolError("The video reframer is not installed completely.", { hint: "Reinstall the tooldrawer package.", cause });
  }
}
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
 * what was used. `parts` replaces the browser, the server or the time limits in tests.
 */
export async function reframeVideo({
  inputPath,
  outputPath,
  mode = "auto",
  offline = false,
  overwrite = false,
  onProgress = () => {},
  signal,
} = {}, parts = {}) {
  signal?.throwIfAborted();
  if (!MODES.includes(mode)) throw inputError("mode must be auto, split or fit.", "Leave it out to follow the speaker.");
  for (const [name, value] of Object.entries({ offline, overwrite })) {
    if (typeof value !== "boolean") throw inputError(`${name} must be true or false.`, "Pass a boolean, not text or a number.");
  }
  const absInput = await ensureReadableFile(inputPath);
  const outPath = await assertOutputPathAllowed(resolveOutputPath(absInput, outputPath, "mp4", "-vertical"), {
    overwrite, inputPaths: [absInput],
  });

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

  let launching, starting;
  try {
    tell({ stage: "start", message: "Opening Chrome in the background" });
    const chromium = parts.chromium ?? await loadChromium();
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
    const context = await orStop(launching).catch((error) => { throw stop.signal.aborted ? error : launchError(error); });
    context.on("close", () => stop.abort(chromeStopped()));

    const startServer = parts.startReframeServer ?? await loadServer();
    // A missing model ends the job at once. The page could carry on without the
    // one that hears who speaks, and the result would look finished.
    starting = startServer({ mode, offline, signal: stop.signal, onProgress: tell, onFailure: (error) => stop.abort(error) });
    const server = await orStop(starting);
    const base = reframerAddress(server.url);
    await orStop(context.route("**/*", (route) => (insidePage(route.request().url(), base)
      ? route.continue() : route.abort("blockedbyclient")).catch(() => {})));

    const page = context.pages()[0] ?? await orStop(context.newPage());
    page.on("crash", () => stop.abort(chromeStopped()));
    await orStop(page.exposeFunction("tooldrawerProgress", (fraction) => {
      if (Number.isFinite(fraction)) tell({ stage: "edit", message: progressMessage(fraction, mode), progress: Math.min(0.97, Math.max(0, fraction)) });
    }));
    await orStop(page.goto(base, { waitUntil: "domcontentloaded", timeout: START_MS }));
    // Chrome opens the file itself. Its contents never pass through this process.
    await orStop(page.locator("input[type=file]").setInputFiles(absInput, { timeout: START_MS }));

    const made = await orStop(page.evaluate(reframeInPage, { agent: `${base}reframe-agent.js`, options: { mode } }));
    if (made.failure) throw pageError(made.failure);
    const facts = checkReframeFacts(made.facts);

    tell({ stage: "output", message: "Saving the MP4", progress: 0.98 });
    const [download] = await orStop(Promise.all([page.waitForEvent("download", { timeout: START_MS }), page.evaluate(saveInPage)]));
    let slow;
    const copied = await orStop(Promise.race([download.path(), new Promise((_, reject) => {
      slow = setTimeout(() => reject(chromeStopped()), COPY_MS);
    })])).finally(() => clearTimeout(slow));
    const saved = await saveMp4(copied, outPath, {
      expectedBytes: made.size, overwrite, inputPaths: [absInput], signal: stop.signal,
    });
    tell({ stage: "done", message: "Vertical video saved", progress: 1 });
    return { tool: "reframe-video", inputPath: absInput, path: saved.path, ...facts, bytes: saved.bytes, sha256: saved.sha256 };
  } catch (error) {
    signal?.throwIfAborted();
    if (stop.signal.aborted) throw stop.signal.reason;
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
    await settle(Promise.allSettled([
      launching?.then(context => context.close()),
      starting?.then(server => server.close()),
    ]), parts.closeMs ?? CLOSE_MS);
  }
}
