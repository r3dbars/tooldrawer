import { imageGenerator } from "./tools/image-generator-meta.js";

// Only the website directory and homepage link to this beta. Keep it out of
// websiteApps, which also drives catalog discovery and the chat build.
export const desktopBeta = typeof __FLUX_BETA__ !== "undefined" && __FLUX_BETA__ === true
  ? {
      ...imageGenerator,
      tagline: `Describe a picture and save it as a PNG. Desktop beta, ${imageGenerator.size} download.`,
      aliases: "image generator|image generation|generate image|generate an image|create an image|make an image|text to image|flux",
    }
  : null;

// The website is curated independently of the full MCP registry and direct URLs.
// Insertion order is shared by the homepage and the standalone tool switcher.
import { MAX_SPEAKERS } from "./tools/limits.js";

export const websiteApps = Object.freeze({
  voice: "Text to Speech",
  transcribe: "Speech to Text",
  cutout: "Background Remover",
  "clean-audio": "Clean Up Audio",
  upscale: "Image Upscaler",
  "edit-video": "Remove Fillers & Pauses",
  "add-captions": "Add Captions",
  "reframe-video": "Reframe Video",
  "find-moments": "Find Video Moments",
  "identify-speakers": "Identify Speakers",
  "remove-music": "Remove Background Music",
});

// The line under a tool's name on its own page. The server sends it and the app
// keeps it, so the page does not jump when the app starts. Other tools show their
// tagline.
export const websiteIntros = Object.freeze({
  "generate-image": "Describe a scene to create a picture on this device.",
  voice: "Paste text, pick a voice and listen.",
  transcribe: "",
  cutout: "Cut out the subject of a photo.",
  upscale: "Enlarge a small photo to four times its size.",
  "clean-audio": "",
  "edit-video": "Cut words, ums and long pauses from an English video.",
  "reframe-video": "Turn a wide video into a vertical one that follows the speaker.",
  "find-moments": "Search a video by description, photo or highlights to jump straight to key moments.",
  "identify-speakers": `Detect up to ${MAX_SPEAKERS} speakers, see who spoke when and rename each voice.`,
  "remove-music": "Separate voice from background music and save a clean voice track.",
});

// The catalog describes each tool as it runs in chat and in the terminal. Image
// Upscaler uses the same Real-ESRGAN facts on every surface; websiteFacts keeps
// the /tools.json `web` field stable.
export const websiteFacts = Object.freeze({
  "generate-image": imageGenerator,
  upscale: { model: "Real-ESRGAN General x4v3", size: "8 MB", tagline: websiteIntros.upscale },
});

export { websiteArt, websiteIcon } from "./website-art.js";
