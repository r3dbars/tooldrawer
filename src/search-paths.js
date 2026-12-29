// Task pages: each one opens an existing tool under the words people search with.
// Path -> [tool id, link text]. Kept tiny because the app and the tool guides
// import it; the page copy lives in search-pages.js, which only the Worker loads.
export const SEARCH_PATHS = Object.freeze({
  "/free-text-to-speech": ["voice", "Free text to speech with WAV download"],
  "/ai-voiceover": ["voice", "Make a voiceover for a video"],
  "/free-transcription": ["transcribe", "Transcribe without uploading"],
  "/transcribe-audio-in-claude": ["transcribe", "Transcribe a recording inside Claude"],
  "/remove-background": ["cutout", "Remove a background without uploading"],
  "/remove-background-noise": ["clean-audio", "Remove background noise from a recording"],
  "/upscale-small-image": ["upscale", "Enlarge a small image up to 4×"],
  "/word-by-word-captions": ["add-captions", "Show each word as it’s spoken"],
  "/add-captions-to-video": ["add-captions", "Add captions to a video"],
  "/remove-filler-words": ["edit-video", "Remove ums and pauses from a video"],
  "/remove-pauses-from-video": ["edit-video", "Cut long pauses from a talking-head video"],
  "/horizontal-to-vertical-video": ["reframe-video", "Turn a horizontal interview vertical"],
  "/vertical-video-9-16": ["reframe-video", "Fit a wide video into 9:16"],
  "/find-video-moments": ["find-moments", "Search a video for moments by text or photo"],
  "/find-video-highlights": ["find-moments", "Find highlight moments in a video"],
  "/who-is-speaking": ["identify-speakers", "See who spoke when in a recording"],
  "/identify-speakers-in-audio": ["identify-speakers", "Add speaker names to a transcript"],
  "/remove-background-music": ["remove-music", "Remove background music from a voice recording"],
  "/remove-music-from-video": ["remove-music", "Remove music from a video and keep the voice"],
  "/podcast-intro": ["clean-audio", "Clean a podcast and make a spoken intro"],
  "/video-dialogue": ["clean-audio", "Clean dialogue without losing video sync"],
  "/fan-noise": ["clean-audio", "Reduce fan noise behind a voice"],
  "/shorten-podcast-pauses": ["clean-audio", "Shorten long pauses in a podcast"],
  "/clean-before-transcribing": ["clean-audio", "Check whether cleanup improves a transcript"],
  "/long-interview-audio": ["clean-audio", "Clean a long interview in your browser"],
  "/clean-voice-memo": ["clean-audio", "Make a noisy voice memo easier to hear"],
  "/meeting-action-items": ["transcribe", "Find action items in a meeting recording"],
  "/verify-voice-memo": ["transcribe", "Check an address in a voice memo"],
  "/interview-quote": ["transcribe", "Check an interview quote against the audio"],
  "/local-subtitles": ["transcribe", "Make an SRT file from English speech"],
  "/lecture-notes": ["transcribe", "Make searchable notes from a lecture clip"],
  "/record-draft": ["transcribe", "Dictate a first draft in the browser"],
  "/proofread-aloud": ["voice", "Proofread a draft by listening to it"],
  "/pronounce-names": ["voice", "Test a name before saving a voiceover"],
  "/presentation-narration": ["voice", "Record narration for individual slides"],
  "/voiceover-timing": ["voice", "Fit a voiceover into a short video"],
  "/agent-narration": ["voice", "Make a spoken demo from a terminal"],
  "/audio-flashcards": ["voice", "Make spoken flashcards for English practice"],
  "/product-photo": ["cutout", "Cut out a product for a shop listing"],
  "/portrait-cutout": ["cutout", "Prepare a portrait for a speaker slide"],
  "/transparent-sticker": ["cutout", "Turn a photo into a transparent sticker"],
  "/double-image-size": ["upscale", "Double a thumbnail to an exact width"],
  "/enlarge-transparent-png": ["upscale", "Enlarge a transparent PNG for a slide"],
  "/upscale-lettering": ["upscale", "Check lettering after enlarging an image"],
});

/** The tool id a task page opens, or undefined for any other path. */
export function searchPageTool(pathname) {
  const clean = String(pathname || "").replace(/\/+$/, "").toLowerCase();
  return Object.hasOwn(SEARCH_PATHS, clean) ? SEARCH_PATHS[clean][0] : undefined;
}

/** True when this page should offer the homepage demo sample: #example or a task page. */
export function exampleLanding(location = globalThis.location) {
  if (typeof __SITE_BUILD__ === "undefined" || !location) return false;
  return location.hash === "#example" || !!searchPageTool(location.pathname);
}

/** Task pages for one tool, as [path, link text] pairs. */
export function searchPagesFor(toolId) {
  return Object.entries(SEARCH_PATHS).filter(([, [id]]) => id === toolId).map(([path, [, text]]) => [path, text]);
}
