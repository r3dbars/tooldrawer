// Messages for load-check.js. Speech to Text needs only these when it opens.
export const UNCHECKED = "Could not check that this file is complete. Check your connection, then try again.";
export const CHECKING = "Checking file…";
// For every tool, when a download host answers with 500 or above. A lost connection has no such number.
export const DOWNLOADS_DOWN = "ToolDrawer’s downloads aren’t working right now. Try again in a few minutes.";
// Thrown by mp4-audio.js, which loads only for a video the browser cannot decode.
export const NO_AUDIO_TRACK = "This video has no audio track. Choose a video with sound or an audio file.";
export const DECODE_INTERRUPTED = "The browser stopped reading the video. Keep this tab active and try again.";
