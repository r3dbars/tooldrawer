// Share the browser's analysis, crop geometry and compositor with Node.
import { Input, BlobSource, MP4, QTFF, MATROSKA, WEBM } from "mediabunny";

export { createAnalysis } from "../src/tools/reframe-video/worker.js";
export { loadLrAsd } from "../src/tools/reframe-video/lr-asd.js";
export { SOURCES } from "../src/tools/reframe-video/assets.js";
export { createScratch, paintFrame, drawRegion } from "../src/tools/reframe-video/compositor.js";
export { TALKSET_CROP } from "../src/tools/reframe-video/asd.js";
export { boxReader, putScores } from "../src/tools/reframe-video/analyze.js";
export { settle } from "../src/tools/reframe-video/settle.js";

// A variable-rate MP4's reported stream duration can already contain
// part of the lead. Measure the span of the pictures alone.
export async function pictureSpan(file) {
  const input = new Input({ source: new BlobSource(file), formats: [MP4, QTFF] });
  try {
    const [video] = await input.getVideoTracks();
    const [first, end] = await Promise.all([video.getFirstTimestamp(), video.computeDuration()]);
    return end - first;
  } finally {
    input.dispose();
  }
}

// Node can read the movie clock from this same bundle without Chrome,
// ffprobe, or a decoder. Older native plans could omit the entire lead,
// even when it was shorter than one frame.
export async function missesOpeningAudio(file, duration) {
  const input = new Input({ source: new BlobSource(file), formats: [MP4, QTFF, MATROSKA, WEBM] });
  try {
    if (!await input.canRead()) return false;
    const [video, audio] = await Promise.all([input.getPrimaryVideoTrack(), input.getPrimaryAudioTrack()]);
    if (!video || !audio) return false;
    const [first, sound] = await Promise.all([video.getFirstTimestamp(), audio.getFirstTimestamp()]);
    const start = Math.max(0, sound);
    if (first <= start) return false;
    // Native plans use the track header. Browser plans use packet times,
    // which can differ on variable-rate footage. Accept either full span.
    const end = await video.getDurationFromMetadata();
    const plannedEnd = start + duration + 0.000002; // ffprobe rounds both times to microseconds.
    if (end != null && plannedEnd >= end) return false;
    return plannedEnd < await video.computeDuration();
  } finally {
    input.dispose();
  }
}
