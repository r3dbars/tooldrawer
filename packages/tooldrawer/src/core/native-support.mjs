import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

// Probe the actual binary on PATH. Distribution builds differ in codecs.
export async function nativeSupport(signal) {
  const query = async (cmd, args) => {
    try {
      return (await run(cmd, args, { signal, timeout: 5000, windowsHide: true })).stdout;
    } catch {
      signal?.throwIfAborted();
      return "";
    }
  };
  const [list, probe, canvas] = await Promise.all([
    query("ffmpeg", ["-hide_banner", "-encoders"]), query("ffprobe", ["-version"]),
    import("./caption-render.mjs").then(() => true, () => false),
  ]);
  const h264 = /\blibx264\b/.test(list), aac = /\baac\b/.test(list);
  const captions = !!probe && h264 && aac && canvas;
  const speakerTracking = captions && await import("../video-runtime/reframe-native.js").then(() => true, () => false);
  return { speakerTracking, ffmpeg: !!list, ffprobe: !!probe, h264, aac, canvas, captions };
}

export function supportsNativeVideo(tool, native) {
  if (tool === "edit-video") return Boolean(native?.ffprobe && native.h264 && native.aac);
  if (tool === "add-captions") return Boolean(native?.captions);
  return tool === "reframe-video" && Boolean(native?.speakerTracking);
}
