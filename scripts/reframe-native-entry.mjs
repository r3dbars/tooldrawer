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
// ffprobe, or a decoder. Older native plans could omit the entire lead
// or count the lead or segment origin twice.
export async function analysisTimingIssue(file, duration, maxOverrun) {
  const input = new Input({ source: new BlobSource(file), formats: [MP4, QTFF, MATROSKA, WEBM] });
  try {
    if (!await input.canRead()) return null;
    const [video, audio] = await Promise.all([input.getPrimaryVideoTrack(), input.getPrimaryAudioTrack()]);
    if (!video || !audio) return null;
    const [first, sound] = await Promise.all([video.getFirstTimestamp(), audio.getFirstTimestamp()]);
    if (first <= 0) return null;
    const start = Math.max(0, Math.min(first, sound)), plannedEnd = start + duration;
    // Native plans use the track header. Browser plans use packet times,
    // which can differ on variable-rate footage. Accept either full span.
    const end = await video.getDurationFromMetadata();
    const roundedEnd = plannedEnd + 0.000002; // ffprobe rounds both times to microseconds.
    const checkLead = first > start && (end == null || roundedEnd < end);
    if (!checkLead && maxOverrun == null) return null;
    const pictureEnd = await video.computeDuration();
    if (checkLead && roundedEnd < pictureEnd) return "short";
    // A browser plan may include an audio tail. Only reject an explicit
    // plan that runs past both tracks by more than the export allowance.
    if (maxOverrun != null && plannedEnd - pictureEnd > maxOverrun &&
        plannedEnd - await audio.computeDuration() > maxOverrun) return "long";
    return null;
  } finally {
    input.dispose();
  }
}
