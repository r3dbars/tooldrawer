// Names a tool used before it took its current one. Saved prompts, host
// payloads and searches can still use them, so they keep resolving.
export const FORMER_NAMES = Object.freeze({
  transcribe: ["Transcribe", "Audio Transcriber"],
  "clean-audio": ["Clean Audio", "Audio Enhancer"],
  cutout: ["Cutout"],
  upscale: ["Photo Upscaler"],
});

// Shared by the website, MCP discovery, and the in-app switcher.
function drawer({ id, name, category, model, tagline, keywords, examplePrompt, accept, pick, formats }) {
  const aliases = FORMER_NAMES[id] || [];
  return {
    id,
    name,
    category,
    model,
    tagline,
    description: tagline,
    fullName: name,
    examplePrompt,
    accept,
    pick,
    formats,
    tags: [...keywords.split(" "), ...aliases.map(a => a.toLowerCase())],
    aliases,
    status: "live",
    mcpToolName: id.replaceAll("-", "_"),
    art: id,
    path: "/" + id,
  };
}

const media = "audio/*,video/*";

export const DRAWERS = [
  drawer({
    id: "clean-audio",
    name: "Clean Up Audio",
    category: "Audio",
    model: "RNNoise",
    tagline: "Reduce background noise in a recording.",
    keywords: "clean noise noisy mic denoise hiss podcast recording remove reduce reduction suppress static",
    examplePrompt: "Clean up a noisy voice memo",
    accept: media,
    pick: "Choose file",
    formats: "WAV, MP3, M4A or video",
  }),
  drawer({
    id: "cutout",
    name: "Background Remover",
    category: "Images",
    model: "OR-MBG",
    tagline: "Remove the background and save a transparent PNG.",
    keywords: "background remove remover cutout photo transparent png picture isolate subject",
    examplePrompt: "Remove the background from a photo",
    accept: "image/*",
    pick: "Choose a photo",
    formats: "JPG, PNG or WebP",
  }),
  {
    ...drawer({
      id: "upscale",
      name: "Image Upscaler",
      category: "Images",
      model: "Real-ESRGAN",
      tagline: "Enlarge a small photo to three times its size.",
      keywords: "upscale enlarge bigger sharper sharpen enhance photo image picture thumbnail resolution pixels 3x small",
      examplePrompt: "Make this small photo bigger and sharper",
      accept: "image/jpeg,image/png,image/webp",
      pick: "Choose a small photo",
      formats: "JPG, PNG or WebP · up to 0.6 MP and 1,024 px per side",
    }),
    // First use, compressed: the CPU build (2.0 MB runtime, 4.5 MB fp32 model)
    // or the WebGPU build (4.6 MB runtime, 2.3 MB fp16 model).
    size: "7 MB",
  },
];
