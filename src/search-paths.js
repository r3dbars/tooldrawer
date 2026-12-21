// Task pages: each one opens an existing tool under the words people search with.
// Path -> [tool id, link text]. Kept tiny because the app and the tool guides
// import it; the page copy lives in search-pages.js, which only the Worker loads.
export const SEARCH_PATHS = Object.freeze({
  "/free-text-to-speech": ["voice", "Free text to speech with WAV download"],
  "/ai-voiceover": ["voice", "Make a voiceover for a video"],
  "/free-transcription": ["transcribe", "Transcribe without uploading"],
  "/remove-background": ["cutout", "Remove a background without uploading"],
  "/remove-background-noise": ["clean-audio", "Remove background noise from a recording"],
  "/upscale-small-image": ["upscale", "Enlarge a small image up to 3×"],
  "/youtube-transcript": ["youtube", "Get a YouTube transcript with timestamps"],
});

/** The tool id a task page opens, or undefined for any other path. */
export function searchPageTool(pathname) {
  const clean = String(pathname || "").replace(/\/+$/, "").toLowerCase();
  return Object.hasOwn(SEARCH_PATHS, clean) ? SEARCH_PATHS[clean][0] : undefined;
}

/** Task pages for one tool, as [path, link text] pairs. */
export function searchPagesFor(toolId) {
  return Object.entries(SEARCH_PATHS).filter(([, [id]]) => id === toolId).map(([path, [, text]]) => [path, text]);
}
