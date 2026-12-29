// The limits that several files enforce or name. Clean Audio's in-memory window
// stays in sound.js (CLEAN_MAX_SECONDS). Numbers alone and no imports, because
// the video editor bundled for the CLI reads this too.

// Speech to Text reads and decodes the whole file in memory, so a larger one
// is refused before reading starts. A microphone take stops itself at the limit.
export const MAX_FILE_MB = 500;
export const MAX_RECORDING_MINUTES = 60;

// The npm package, skills, guides and some pages repeat the limits below in words.
// tests/tool-facts.test.mjs names every line that still states another number.

// The three video tools refuse a longer video before they start work.
export const MAX_VIDEO_MINUTES = 30;

// Image Upscaler. Same 4× Real-ESRGAN path on the website, in chat and in the CLI.
// The pixel limit is for the CLI and for phones and tablets, until a larger photo has been tried on
// a real one. The website and chat take any photo within the side limit on a computer.
export const MAX_UPSCALE_MB = 12;
export const MAX_UPSCALE_SIDE = 1024;
export const MAX_UPSCALE_PIXELS = 600000;

// Browser audio tools. Clean Up Audio and Remove Background Music both decode in
// memory, so a larger file is refused before mixing. Clean Up Audio then chunks
// a recording longer than CLEAN_MAX_SECONDS up to this wall clock.
export const MAX_BROWSER_AUDIO_MB = 200;
export const MAX_CLEAN_AUDIO_HOURS = 2;

// Remove Background Music on the website. Phones get a shorter window.
export const MAX_REMOVE_MUSIC_MINUTES = 15;
export const MAX_REMOVE_MUSIC_PHONE_MINUTES = 5;

// Identify Speakers. Same cap on the page, panels, CLI and local MCP.
export const MAX_SPEAKERS = 8;
