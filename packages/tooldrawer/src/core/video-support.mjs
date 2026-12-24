// Can Google Chrome on this computer save the MP4 the video tools make? Chrome
// is asked directly, because the answer depends on the encoders in that copy and
// not only on the system: Chrome for Linux usually has no AAC encoder. It opens
// with no window, an empty temporary profile and no way to reach the network.
// No model and no video is involved.
import { ToolError, unsupportedError } from "./errors.mjs";
import { nativeSupport, supportsNativeVideo } from "./native-support.mjs";
import { chromeLaunchError, loadChrome } from "./chrome.mjs";

const PAGE = "https://localhost/"; // Answered below. Encoders need a secure address.
// A cold Chrome launch can take longer on Windows. Give it the same start
// budget as edit-video and reframe-video, then bound the encoder check separately.
const START_MS = 60_000, ASK_MS = 20_000, CLOSE_MS = 3000;

// Runs inside the page, so it must stay self-contained. These are the formats
// src/tools/edit-video/media.js asks for, at the smallest size it falls back to.
async function askInPage() {
  const can = async (encoder, config) => {
    try { return (await encoder.isConfigSupported(config)).supported === true; } catch { return false; }
  };
  return {
    h264: await can(globalThis.VideoEncoder, { codec: "avc1.64001f", width: 1280, height: 720, bitrate: 2_100_000 }),
    aac: await can(globalThis.AudioEncoder, { codec: "mp4a.40.2", sampleRate: 48000, numberOfChannels: 2, bitrate: 192_000 }),
  };
}

async function within(ms, work) {
  let timer;
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new DOMException("Chrome did not answer.", "TimeoutError")), ms);
    });
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * { chrome, error }. `chrome` is "ready", "missing" (not installed), "no_mp4"
 * (it has no H.264 or AAC encoder) or "failed" (it did not start or answer, so
 * nothing is known about its encoders). `error` says what to do, or is null.
 * "failed" also has `reason` ("start_timeout", "start_failed", "page_timeout" or
 * "page_failed"), `ms` and, if Chrome quit, `chromeExit`. Chrome's own words stay
 * out, because they hold paths.
 * canReframeAac marks the partial case where Reframe can still copy existing
 * AAC packets or save a silent video (src/tools/reframe-video/media.js).
 * `tool` is the one the error should name. `chromium` replaces the browser in tests.
 */
export async function checkVideoSupport({ signal, chromium, tool, checkNative = nativeSupport } = {}) {
  signal?.throwIfAborted();
  // Doctor needs the real Chrome verdict. A tool-specific cache preparation
  // can proceed when the same native engine used at runtime is available.
  if (tool && !chromium && process.env.TOOLDRAWER_VIDEO_ENGINE !== "chrome" && !process.env.TOOLDRAWER_CHROME_PATH?.trim()) {
    const native = await checkNative(signal);
    if (supportsNativeVideo(tool, native)) return { chrome: "skipped", error: null };
  }
  tool ??= "edit-video";
  let context;
  const began = performance.now();
  try {
    chromium ??= await loadChrome(tool);
    context = await chromium.launchPersistentContext("", {
      channel: "chrome", headless: true, chromiumSandbox: true, serviceWorkers: "block", timeout: START_MS,
      args: ["--mute-audio", "--host-resolver-rules=MAP * ~NOTFOUND"],
    });
    signal?.throwIfAborted();
    const found = await within(ASK_MS, (async () => {
      await context.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
      const page = context.pages()[0] ?? await context.newPage();
      await page.goto(PAGE);
      return page.evaluate(askInPage);
    })());
    signal?.throwIfAborted();
    if (found.h264 && found.aac) return { chrome: "ready", error: null };
    if (found.h264) {
      const error = tool === "reframe-video" ? null : unsupportedError(`Chrome cannot make new AAC sound for ${tool}.`,
        `Use a Mac or Windows computer for ${tool}. Here, reframe-video can copy compatible AAC audio or save a silent video.`);
      return { chrome: "no_mp4", canReframeAac: true, error };
    }
    return { chrome: "no_mp4", error: unsupportedError("Chrome on this computer cannot make H.264 video.",
      "Run the video commands with Google Chrome on a Mac or Windows computer.") };
  } catch (cause) {
    signal?.throwIfAborted();
    const error = chromeLaunchError(tool, cause);
    if (error.code === "unsupported") return { chrome: "missing", error };
    const exit = /process did exit: exitCode=(\d+)/.exec(String(cause?.message))?.[1];
    return {
      chrome: "failed",
      reason: `${context ? "page" : "start"}_${cause?.name === "TimeoutError" ? "timeout" : "failed"}`,
      ms: Math.round(performance.now() - began),
      ...(exit && { chromeExit: Number(exit) }),
      error: context ? new ToolError("Google Chrome opened but did not answer.", { hint: error.hint, cause }) : error,
    };
  } finally {
    if (context) await within(CLOSE_MS, context.close()).catch(() => {});
  }
}
