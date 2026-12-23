// What each tool can open, what it saves and one useful next step. The planner
// and agents use it to chain tools through files, so list only file types a
// tool can really open. Kept free of imports so it loads instantly.

// WAV is read directly. ffmpeg reads the rest, using only the sound of a video.
const RECORDINGS = [".wav", ".mp3", ".m4a", ".aac", ".ogg", ".opus", ".flac", ".mp4", ".m4v", ".mov", ".webm", ".mkv"];
// Still images. HEIC is missing on purpose: its codec is not bundled.
const IMAGES = [".png", ".jpg", ".jpeg", ".webp", ".avif", ".tif", ".tiff", ".gif"];

const COMPOSITIONS = {
  speak: {
    // A text file goes in through --text-file. Subtitles would have their times read aloud.
    accepts: [".txt"],
    produces: [".wav"],
    purpose: "Read an English script of up to 30,000 characters aloud and save the voiceover as a WAV.",
    next: [{ tool: "transcribe", goal: "Make timed subtitles that match the voiceover." }],
  },
  transcribe: {
    accepts: RECORDINGS,
    produces: [".txt", ".srt", ".vtt", ".json"],
    purpose: "Turn an English recording of up to 12 hours into a transcript or timed subtitles.",
    next: [{ tool: "speak", goal: "Read a TXT transcript of up to 30,000 characters aloud in a clear preset voice." }],
  },
  cutout: {
    accepts: IMAGES,
    produces: [".png"],
    purpose: "Remove the background from a photo and save the main subject as a PNG.",
    next: [{ tool: "upscale", goal: "Enlarge a small cutout, up to 1,024 pixels per side and 600,000 pixels in total." }],
  },
  "clean-audio": {
    accepts: RECORDINGS,
    produces: [".wav"],
    purpose: "Reduce background noise in a voice recording of up to 12 hours and save the sound as a WAV.",
    next: [{ tool: "transcribe", goal: "Make a transcript or subtitles that match the cleaned recording." }],
  },
  upscale: {
    accepts: IMAGES,
    produces: [".png"],
    purpose: "Enlarge a still image of up to 12 MB, 1,024 pixels per side and 600,000 pixels in total, and save it as a PNG.",
    next: [{ tool: "cutout", goal: "Remove the background from the enlarged image." }],
  },
  "edit-video": {
    accepts: [".mp4", ".mov", ".webm"],
    produces: [".mp4"],
    purpose: "Cut filler words and long pauses from an English talking-head video of up to 30 minutes and save an edited MP4.",
    next: [{ tool: "transcribe", goal: "Make subtitles that match the edited video." }],
  },
  "add-captions": {
    accepts: [".mp4", ".mov", ".webm"],
    produces: [".mp4"],
    purpose: "Burn styled English captions into an MP4 without changing the timeline.",
    next: [{ tool: "transcribe", goal: "Save a separate transcript of the captioned video." }],
  },
  "reframe-video": {
    accepts: [".mp4", ".mov", ".webm"],
    produces: [".mp4"],
    purpose: "Crop a wide video of up to 30 minutes into a vertical 9:16 MP4 that follows the speaker.",
    next: [{ tool: "add-captions", goal: "Burn word highlights into the vertical video." },
      { tool: "transcribe", goal: "Make subtitles that match the vertical video." }],
  },
};

/**
 * The file contract for a CLI command, or null for an unknown name. Each call
 * returns a fresh copy. A match on file type does not check length or size.
 */
export function compositionFor(cliName) {
  return Object.hasOwn(COMPOSITIONS, cliName) ? structuredClone(COMPOSITIONS[cliName]) : null;
}
