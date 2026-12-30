import { MAX_VIDEO_MINUTES } from "../limits.js";

// Reframing decodes, draws and encodes the picture in this browser. Sound is left
// out on purpose: a silent video needs no sound codec, and AAC is copied as it is.
// openVideo() settles the real answer for each file.
const NEEDS = ["VideoDecoder", "VideoEncoder", "OffscreenCanvas"];
export function canReframeVideo(scope = globalThis) {
  try { return NEEDS.every(name => typeof scope[name] === "function"); }
  catch { return false; }
}
export const MAX_REFRAME_MINUTES = MAX_VIDEO_MINUTES;
// As VIDEO_FOLDER in ../edit-video/support.js.
export const REFRAME_FOLDER = "reframed-videos";
// A phone or tablet, where memory is short and every model stays on the processor. Some
// tablets call themselves a Mac or a Linux computer, and only a touch screen tells them
// apart. Ask on the page: a worker has no maxTouchPoints, so an iPad there looks like a Mac.
export const handheld = (n = navigator) => /Android|iPhone|iPad|iPod/.test(n?.userAgent ?? "")
  || (n?.maxTouchPoints ?? 0) > 1 && /Macintosh|X11; Linux/.test(n?.userAgent ?? "");
// The analysis and the saved file count from the first picture or sound, `start` seconds
// into the file. A <video> usually counts from the file's own zero. This is how far
// ahead its clock is. `first` is the earliest the clock goes: Chrome will not go before
// `start` in such a file. Failing that, the length it gives tells. The length alone will
// not do, because for an MP4 Chrome gives the wrong one until it has read the end.
export const previewLead = ({ first = 0, duration }, start, length) =>
  start > 0 && (first > start / 2 || duration === Infinity || Math.abs(duration - start - length) < Math.abs(duration - length)) ? start : 0;
