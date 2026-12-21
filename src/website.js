// The website is curated independently of the full MCP registry and direct URLs.
// Insertion order is shared by the homepage and the standalone tool switcher.
export const websiteApps = Object.freeze({
  voice: "Text to Speech",
  transcribe: "Speech to Text",
  cutout: "Background Remover",
  "clean-audio": "Clean Up Audio",
  upscale: "Image Upscaler",
});

export function websiteIcon(id) {
  return `/art/flat/${id}.svg`;
}
