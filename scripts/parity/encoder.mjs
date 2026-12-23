// What a surface hands to the browser's video encoder: its settings, and every full-size frame with
// its time and quality. That is the last thing our code decides. The saved picture is compared scaled
// down, where a crop a fraction of a pixel off nearly disappears. Here one changed pixel shows.
//
// The website and panels are recorded in tests/qa/parity.spec.mjs. The command and the MCP tool
// start their own Chrome, so runPackage preloads this file into them with NODE_OPTIONS.
import { createRequire } from "node:module";
import { writeFile } from "node:fs/promises";

// Runs in the page before its own code, so it must stay self-contained. It only watches: the
// encoder gets the very same frames and settings. Each encoder has its own list, because a page may
// use more than one.
export function watchEncoder() {
  if (typeof VideoEncoder === "undefined") return;
  const { configure, encode } = VideoEncoder.prototype, encoders = [], known = new WeakMap();
  const listOf = encoder => {
    if (!known.has(encoder)) {
      const record = { settings: [], frames: [] };
      encoders.push(record);
      known.set(encoder, record);
    }
    return known.get(encoder);
  };
  let work = Promise.resolve();
  VideoEncoder.prototype.configure = function (config) {
    listOf(this).settings.push(JSON.stringify(config));
    return configure.call(this, config);
  };
  VideoEncoder.prototype.encode = function (frame, options) {
    // The options are written down now: they hold this frame's quality (`avc.quantizer`).
    const copy = frame.clone(), { frames } = listOf(this), at = frames.push(null) - 1, asked = JSON.stringify(options ?? {});
    work = work.then(async () => {
      try {
        const rgba = new Uint8Array(copy.allocationSize({ format: "RGBA" }));
        await copy.copyTo(rgba, { format: "RGBA" });
        const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", rgba));
        frames[at] = { at: copy.timestamp, duration: copy.duration, width: copy.displayWidth, height: copy.displayHeight, options: asked,
          sha256: Array.from(hash, b => b.toString(16).padStart(2, "0")).join("") };
      } catch { /* Left null, which never counts as equal. */ } finally { copy.close(); }
    });
    return encode.call(this, frame, options);
  };
  globalThis.parityEncoder = async () => { await work; return { encoders }; };
}

// The record of the one page or frame that saved a video, or null.
export async function encoderRecord(frames) {
  const found = [];
  for (const frame of frames) {
    const record = await frame.evaluate(() => globalThis.parityEncoder?.()).catch(() => null);
    if (record?.encoders.some(encoder => encoder.frames.length)) found.push(record);
  }
  return found.length === 1 ? found[0] : null;
}

// Before it saves, the tool encodes one picture of random dots twice, to see whether H.264 here
// follows a chosen quality (tryQuality() in src/tools/reframe-video/media.js). Each time is an encoder
// of its own with one key frame at 0 and no length. A frame of a video always has a length.
const isTest = ({ frames: [frame, ...more] }) => !!frame && !more.length && frame.at === 0 && frame.duration === null && JSON.parse(frame.options).keyFrame === true;

// What must be the same on two surfaces, or null when the record cannot vouch for the file. Only the
// random dots are left out: how many tests ran, their settings and their quality still count.
function encoderInput({ encoder, video }, pixels) {
  const all = encoder?.encoders;
  if (!Array.isArray(all) || !all.every(one => Array.isArray(one?.settings) && one.settings.length &&
    Array.isArray(one.frames) && one.frames.every(frame => frame?.sha256 && Number.isFinite(frame.at) &&
      frame.width > 0 && frame.height > 0 && typeof frame.options === "string"))) return null;
  const tests = all.filter(isTest), saved = all.filter(one => !isTest(one));
  // Another encoder means a second try at saving, or something this file knows nothing about.
  if (saved.length !== 1) return null;
  const [{ settings, frames }] = saved;
  if (!frames.length || frames.length !== video.times.length || frames.some(frame => !(frame.duration > 0))) return null;
  const withoutPixels = frame => ({ ...frame, sha256: undefined });
  return JSON.stringify([tests.map(test => [test.settings, withoutPixels(test.frames[0])]), settings, pixels ? frames : frames.map(withoutPixels)]);
}

// 1 when two surfaces gave the encoder the same settings, options and frames.
export function sameEncoderInput(a, b, { pixels = true } = {}) {
  try {
    const [x, y] = [a, b].map(result => encoderInput(result, pixels));
    return x !== null && x === y ? 1 : 0;
  } catch {
    return 0; // An unreadable record can never establish a match.
  }
}

// The environment that makes a package process write the record to `file`.
export const recordEnv = (env, file) => ({ ...env, PARITY_ENCODER: file,
  NODE_OPTIONS: `${env.NODE_OPTIONS ?? ""} --import=${import.meta.url}`.trim() });

if (process.env.PARITY_ENCODER) {
  const { chromium } = createRequire(new URL("../../packages/tooldrawer/package.json", import.meta.url))("playwright-core");
  const launch = chromium.launchPersistentContext;
  chromium.launchPersistentContext = async function (...args) {
    if (process.env.PARITY_SOFTWARE === "1") {
      const options = args[1] ?? {};
      args[1] = { ...options, args: [...(options.args ?? []), "--disable-accelerated-video-encode", "--disable-accelerated-2d-canvas"] };
    }
    const context = await launch.apply(this, args), close = context.close;
    await context.addInitScript(watchEncoder);
    context.close = async function (...rest) {
      try {
        const record = await encoderRecord(context.pages());
        if (record) await writeFile(process.env.PARITY_ENCODER, JSON.stringify(record));
      } finally {
        await close.apply(this, rest);
      }
    };
    return context;
  };
}
