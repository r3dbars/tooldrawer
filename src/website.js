// The website is curated independently of the full MCP registry and direct URLs.
// Insertion order is shared by the homepage and the standalone tool switcher.
export const websiteApps = Object.freeze({
  voice: "Text to Speech",
  transcribe: "Speech to Text",
  cutout: "Background Remover",
  "clean-audio": "Audio Enhancer",
  upscale: "Image Upscaler",
  youtube: "YouTube Transcript",
});

export function websiteIcon(id) {
  return `/art/flat/${id}.svg`;
}

export function exactApp(query) {
  const term = query.trim().toLowerCase();
  return Object.keys(websiteApps).find(id => websiteApps[id].toLowerCase() === term);
}
