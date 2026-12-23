// Can Google Chrome on this computer save the MP4 the video tools make? Chrome
// is asked directly, because the answer depends on the encoders in that copy and
// not only on the system: Chrome for Linux usually has no AAC encoder. It opens
// with no window, an empty temporary profile and no way to reach the network.
// No model and no video is involved.
import { ToolError, unsupportedError } from "./errors.mjs";
import { launchError } from "../tools/edit-video.mjs";
import { launchError as reframeLaunchError } from "../tools/reframe-video.mjs";

const PAGE = "https://localhost/"; // Answered below. Encoders need a secure address.
const START_MS = 12_000, ASK_MS = 5000, CLOSE_MS = 3000;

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
    return await Promise.race([work, new Promise((_, reject) => { timer = setTimeout(() => reject(Error("Chrome did not answer.")), ms); })]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * { chrome, error }. `chrome` is "ready", "missing" (not installed), "no_mp4"
 * (it has no H.264 or AAC encoder) or "failed" (it did not start or answer, so
 * nothing is known about its encoders). `error` says what to do, or is null.
 * `tool` is the one the error should name. `chromium` replaces the browser in tests.
 */
export async function checkVideoSupport({ signal, chromium, tool = "edit-video" } = {}) {
  signal?.throwIfAborted();
  let context;
  try {
    chromium ??= (await import("playwright-core")).chromium;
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
    const lacks = [!found.h264 && "H.264 video", !found.aac && "AAC sound"].filter(Boolean).join(" or ");
    return { chrome: "no_mp4", error: unsupportedError(`Chrome on this computer cannot save an MP4 video: it cannot make ${lacks}.`,
      "Run the video commands with Google Chrome on a Mac or Windows computer.") };
  } catch (cause) {
    signal?.throwIfAborted();
    if (cause?.code === "ERR_MODULE_NOT_FOUND") {
      return { chrome: "failed", error: new ToolError("The video editor is not installed completely.", { hint: "Reinstall the tooldrawer package.", cause }) };
    }
    const error = (tool === "reframe-video" ? reframeLaunchError : launchError)(cause);
    return { chrome: error.code === "unsupported" ? "missing" : "failed", error };
  } finally {
    if (context) await within(CLOSE_MS, context.close()).catch(() => {});
  }
}
