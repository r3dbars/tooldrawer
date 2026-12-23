// Names a tool used before it took its current one. Saved prompts, host
// payloads and searches can still use them, so they keep resolving.
export const FORMER_NAMES = Object.freeze({
  transcribe: ["Transcribe", "Audio Transcriber"],
  "clean-audio": ["Clean Audio", "Audio Enhancer"],
  cutout: ["Cutout"],
  upscale: ["Photo Upscaler"],
  "edit-video": ["Edit Video"],
});

// What the first use of each tool downloads. Every surface reads these, and
// tests/tool-facts.test.mjs holds them to the compressed bytes in model-files.json.
// Text to Speech uses the smaller file on a GPU and the larger one on a CPU.
export const DOWNLOAD_SIZE = Object.freeze({
  voice: "32–35 MB",
  transcribe: "21 MB",
  "clean-audio": "3 MB",
  cutout: "30 MB",
  // A 240 KB model plus the 2 MB compressed ONNX runtime.
  upscale: "2.2 MB",
  // The speech model plus the smaller ones that place each cut.
  "add-captions": "547 MB",
  "edit-video": "580 MB",
  // Six small files that find scenes, faces, people, speech and who is talking.
  "reframe-video": "23 MB",
  // TinyCLIP vision-text model plus its tokenizer.
  "find-moments": "61 MB",
  // Nemotron-3-Diarization 4-bit streaming speaker model.
  "identify-speakers": "75 MB",
  // SCNet sparse music-and-voice separation model.
  "remove-music": "39 MB",
});

// Speech to Text reads and decodes the whole file in memory, so a larger one
// is refused before reading starts. A microphone take stops itself at the limit.
export const MAX_FILE_MB = 500;
export const MAX_RECORDING_MINUTES = 60;

// Edit Video and Reframe Video refuse a longer video before they start work.
export const MAX_VIDEO_MINUTES = 30;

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
  {
    ...drawer({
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
    size: DOWNLOAD_SIZE.cutout,
  },
  {
    ...drawer({
      id: "edit-video",
      name: "Remove Fillers & Pauses",
      category: "Video",
      model: "Cohere Transcribe 2 Nano",
      tagline: "Cut words, ums and long pauses from an English video by editing its transcript.",
      keywords: "video transcript edit cut delete words filler ums uhs hesitation pauses silences interview talking footage mp4 mov webm",
      examplePrompt: "Remove the ums and long pauses from my interview video",
      accept: "video/*",
      pick: "Choose a video",
      formats: `English MP4, MOV or WebM, up to ${MAX_VIDEO_MINUTES} minutes. Use Chrome on a computer. Not tested on phones yet.`,
    }),
    size: DOWNLOAD_SIZE["edit-video"],
  },
  {
    ...drawer({
      id: "add-captions",
      name: "Add Captions",
      category: "Video",
      model: "Cohere Transcribe 2 Nano",
      tagline: "Add word-by-word captions to an English video.",
      keywords: "caption captions subtitle subtitles burn overlay animated karaoke highlight video mp4",
      examplePrompt: "Add word-by-word captions to my video",
      accept: "video/*,.json",
      pick: "Choose a video",
      formats: `English MP4, MOV or WebM, up to ${MAX_VIDEO_MINUTES} minutes. Use Chrome on a computer.`,
    }),
    multiple: true,
    size: DOWNLOAD_SIZE["add-captions"],
  },
  {
    ...drawer({
      id: "reframe-video",
      name: "Reframe Video",
      category: "Video",
      model: "LeanScene, YuNet, D-FINE Nano, LR-ASD, Silero VAD",
      tagline: "Turn a wide video into a vertical one that follows the speaker.",
      keywords: "video reframe vertical portrait 9:16 16:9 horizontal landscape widescreen crop resize split",
      examplePrompt: "Make my wide interview video vertical and follow the speaker",
      accept: "video/*",
      pick: "Choose a video",
      formats: `MP4, MOV or WebM, up to ${MAX_VIDEO_MINUTES} minutes. Use Chrome on a computer. Not tested on phones yet.`,
    }),
    size: DOWNLOAD_SIZE["reframe-video"],
  },
  {
    ...drawer({
      id: "find-moments",
      name: "Find Video Moments",
      category: "Video",
      model: "TinyCLIP ViT-40M-32",
      tagline: "Find scenes or highlight moments in a video by description or example frame.",
      keywords: "video moments search find scene clip highlight timestamp vod stream footage visual query mp4 mov webm",
      examplePrompt: "Find the moments in my video where someone holds up a red shoe",
      accept: "video/*",
      pick: "Choose a video",
      formats: "MP4, MOV or WebM, up to 60 minutes",
    }),
    size: DOWNLOAD_SIZE["find-moments"],
  },
  {
    ...drawer({
      id: "identify-speakers",
      name: "Identify Speakers",
      category: "Audio",
      model: "Nemotron-3-Diarization",
      tagline: "Label who spoke when across an audio or video recording.",
      keywords: "speaker speakers diarize diarization who spoke when speaker turns interview meeting podcast label voices overlap",
      examplePrompt: "Identify who spoke when in my interview recording",
      accept: "audio/*,video/*,.json,.srt,.vtt",
      pick: "Choose a recording",
      formats: "WAV, MP3, M4A or video (plus optional .json, .srt or .vtt transcript) · up to 8 speakers",
    }),
    multiple: true,
    size: DOWNLOAD_SIZE["identify-speakers"],
  },
  {
    ...drawer({
      id: "remove-music",
      name: "Remove Background Music",
      category: "Audio",
      model: "SCNet",
      tagline: "Remove background music from a recording and keep the voice.",
      keywords: "remove music soundtrack vocal vocals instrumental isolate voice separate song stem karaoke dialogue background music",
      examplePrompt: "Remove the background music from my podcast recording and keep the voice",
      accept: media,
      pick: "Choose file",
      formats: "WAV, MP3, M4A or video, up to 15 min · exports WAV in browser",
    }),
    size: DOWNLOAD_SIZE["remove-music"],
  },
  {
    ...drawer({
      id: "upscale",
      name: "Image Upscaler",
      category: "Images",
      model: typeof __SITE_BUILD__ !== "undefined" ? "Real-ESRGAN General x4v3" : "ESPCN",
      tagline: typeof __SITE_BUILD__ !== "undefined" ? "Enlarge a small photo to four times its size." : "Enlarge a small photo to three times its size.",
      keywords: "upscale enlarge bigger sharper sharpen enhance photo image picture thumbnail resolution pixels 3x small",
      examplePrompt: "Make this small photo bigger and sharper",
      accept: "image/jpeg,image/png,image/webp",
      pick: "Choose a small photo",
      formats: "JPG, PNG or WebP · up to 0.6 MP and 1,024 px per side",
    }),
    size: DOWNLOAD_SIZE.upscale,
  },
];
