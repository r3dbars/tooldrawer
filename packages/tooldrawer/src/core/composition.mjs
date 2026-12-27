// What each tool can open, what it saves and one useful next step. The planner
// and agents use it to chain tools through files, so list only file types a
// tool can really open. Kept free of imports so it loads instantly.

const FORMAT_LABEL = Object.freeze({
  ".wav": "WAV", ".mp3": "MP3", ".m4a": "M4A", ".aac": "AAC", ".ogg": "OGG", ".opus": "OPUS",
  ".flac": "FLAC", ".mp4": "MP4", ".m4v": "M4V", ".mov": "MOV", ".webm": "WebM", ".mkv": "MKV",
  ".png": "PNG", ".jpg": "JPEG", ".jpeg": "JPEG", ".webp": "WebP", ".avif": "AVIF",
  ".tif": "TIFF", ".tiff": "TIFF", ".gif": "GIF",
  ".txt": "TXT", ".md": "MD", ".srt": "SRT", ".vtt": "VTT", ".json": "JSON",
});

// WAV is read directly. ffmpeg reads the rest, using only the sound of a video.
export const RECORDINGS = Object.freeze([
  ".wav", ".mp3", ".m4a", ".aac", ".ogg", ".opus", ".flac", ".mp4", ".m4v", ".mov", ".webm", ".mkv",
]);
// Still images. HEIC and HEIF require ffmpeg with HEVC.
export const IMAGES = Object.freeze([".png", ".jpg", ".jpeg", ".webp", ".heic", ".heif", ".avif", ".tif", ".tiff", ".gif"]);
export const EDIT_VIDEO = Object.freeze([".mp4", ".mov", ".webm"]);
export const FIND_MOMENTS_VIDEO = Object.freeze([".mp4", ".mov", ".mkv", ".webm", ".m4v"]);

export function formatLabels(exts) {
  return [...new Set(exts.map((ext) => FORMAT_LABEL[ext] ?? ext.replace(/^\./, "").toUpperCase()))];
}

export function formatList(exts) {
  const labels = formatLabels(exts);
  if (labels.length <= 1) return labels[0] ?? "";
  if (labels.length === 2) return `${labels[0]} or ${labels[1]}`;
  return `${labels.slice(0, -1).join(", ")} or ${labels.at(-1)}`;
}

export function recordingFormats() {
  return `WAV natively; ${formatList(RECORDINGS.filter((ext) => ext !== ".wav"))} via ffmpeg`;
}

// Copy and catalog numbers. Enforcement lives beside each tool; tests/surface-parity.test.mjs
// holds these to src/tools/limits.js and packages/tooldrawer/src/core/audio.mjs.
export const MAX_SPEECH_CHARS = 30_000;
export const MAX_AUDIO_HOURS = 12;
export const MAX_VIDEO_MINUTES = 30;
export const MAX_UPSCALE_MB = 12;
export const MAX_UPSCALE_SIDE = 1024;
export const MAX_UPSCALE_PIXELS = 600_000;
export const MAX_SPEAKERS = 8;

/**
 * Default destination extension for remove-music when the caller does not pick one.
 * Stream-copy keeps WebM and MKV; other video containers become MP4 (including MOV and M4V).
 */
export function defaultRemoveMusicOutputExt(inputExt) {
  const ext = String(inputExt || "").toLowerCase();
  if (!FIND_MOMENTS_VIDEO.includes(ext)) return ".wav";
  if (ext === ".webm" || ext === ".mkv") return ext;
  return ".mp4";
}

const COMPOSITIONS = {
  speak: {
    // A text file goes in through --text-file. Subtitles would have their times read aloud.
    accepts: [".txt"],
    produces: [".wav"],
    purpose: `Read an English script of up to ${MAX_SPEECH_CHARS.toLocaleString("en-US")} characters aloud and save the voiceover as a WAV.`,
    next: [{ tool: "transcribe", goal: "Make timed subtitles that match the voiceover." }],
  },
  transcribe: {
    accepts: [...RECORDINGS],
    produces: [".txt", ".srt", ".vtt", ".json", ".md"],
    purpose: `Turn up to ${MAX_AUDIO_HOURS} hours of English speech into a plain text transcript (TXT or MD), JSON or timed subtitles.`,
    next: [{ tool: "speak", goal: `Read a TXT transcript of up to ${MAX_SPEECH_CHARS.toLocaleString("en-US")} characters aloud in a clear preset voice.` }],
  },
  cutout: {
    accepts: [...IMAGES],
    produces: [".png"],
    purpose: "Remove the background from a photo and save the main subject as a PNG.",
    next: [{ tool: "upscale", goal: `Enlarge a small cutout, up to ${MAX_UPSCALE_SIDE.toLocaleString("en-US")} pixels per side and ${MAX_UPSCALE_PIXELS.toLocaleString("en-US")} pixels in total.` }],
  },
  "clean-audio": {
    accepts: [...RECORDINGS],
    produces: [".wav"],
    purpose: `Reduce background noise in a voice recording of up to ${MAX_AUDIO_HOURS} hours and save the sound as a WAV.`,
    next: [
      { tool: "transcribe", goal: "Make a transcript or subtitles that match the cleaned recording." },
      { tool: "identify-speakers", goal: "Detect who speaks and when in the cleaned recording." },
    ],
  },
  upscale: {
    accepts: [...IMAGES],
    produces: [".png"],
    purpose: `Enlarge a still image of up to ${MAX_UPSCALE_MB} MB, ${MAX_UPSCALE_SIDE.toLocaleString("en-US")} pixels per side and ${MAX_UPSCALE_PIXELS.toLocaleString("en-US")} pixels in total, and save it as a PNG.`,
    next: [{ tool: "cutout", goal: "Remove the background from the enlarged image." }],
  },
  "edit-video": {
    accepts: [...EDIT_VIDEO],
    produces: [".mp4"],
    purpose: `Cut filler words and long pauses from an English talking-head video of up to ${MAX_VIDEO_MINUTES} minutes and save an edited MP4.`,
    next: [
      { tool: "transcribe", goal: "Make subtitles that match the edited video." },
      { tool: "identify-speakers", goal: "Label who speaks and when in the edited video." },
    ],
  },
  "add-captions": {
    accepts: [...EDIT_VIDEO],
    produces: [".mp4"],
    purpose: "Burn styled English captions into an MP4 without changing the timeline.",
    next: [{ tool: "transcribe", goal: "Save a separate transcript of the captioned video." }],
  },
  "reframe-video": {
    accepts: [...EDIT_VIDEO],
    produces: [".mp4", ".json"],
    purpose: `Crop a wide video of up to ${MAX_VIDEO_MINUTES} minutes into a vertical 9:16 MP4 that follows the speaker, with optional scene analysis JSON via CLI --analysis-out.`,
    next: [{ tool: "add-captions", goal: "Burn word highlights into the vertical video." },
      { tool: "transcribe", goal: "Make subtitles that match the vertical video." }],
  },
  "find-moments": {
    accepts: [...FIND_MOMENTS_VIDEO],
    produces: [".json", ".mp4", ".jpg"],
    purpose: "Search a local video by text query, reference photo or highlights and return ranked timestamps or exported clips.",
    next: [
      { tool: "reframe-video", goal: "Crop an exported moment clip into a vertical 9:16 MP4 that follows the speaker." },
      { tool: "edit-video", goal: "Remove filler words and long pauses from an exported moment clip." },
      { tool: "add-captions", goal: "Burn word-timed English captions into an exported moment clip." },
    ],
  },
  "identify-speakers": {
    accepts: [...RECORDINGS],
    produces: [".json", ".srt", ".vtt", ".txt"],
    purpose: `Detect up to ${MAX_SPEAKERS} speakers and their speaking turns in a local audio or video recording.`,
    next: [{ tool: "speak", goal: "Read a plain TXT speaker transcript aloud in a clear preset voice." }],
  },
  "remove-music": {
    accepts: [...RECORDINGS],
    produces: [".wav", ".mp4", ".mov", ".mkv", ".webm", ".m4v"],
    purpose: "Separate speech from background music locally and save a clean stereo WAV or stream-copied video.",
    next: [
      { tool: "transcribe", goal: "Turn the separated voice track into a transcript or timed subtitles." },
      { tool: "clean-audio", goal: "Reduce residual background noise or shorten long pauses in the separated voice track." },
      { tool: "identify-speakers", goal: "Detect who speaks and when on the separated voice track." },
      { tool: "edit-video", goal: "Cut filler words and long pauses from the music-free video." },
    ],
  },
};

/**
 * The file contract for a CLI command, or null for an unknown name. Each call
 * returns a fresh copy. A match on file type does not check length or size.
 */
export function compositionFor(cliName) {
  return Object.hasOwn(COMPOSITIONS, cliName) ? structuredClone(COMPOSITIONS[cliName]) : null;
}
