import { websiteApps, websiteFacts } from "./website.js";
import { examples } from "./examples.js";
import { DOWNLOAD_SIZE, DRAWERS } from "./tools/drawers.js";
import { MAX_CLEAN_AUDIO_HOURS, MAX_FILE_MB, MAX_RECORDING_MINUTES, MAX_SPEAKERS, MAX_UPSCALE_MB, MAX_UPSCALE_PIXELS, MAX_UPSCALE_SIDE, MAX_VIDEO_MINUTES } from "./tools/limits.js";
import { KOKORO_VOICES } from "./tools/kokoro-voices.js";
import { QUICK_DOWNLOAD_SIZE, QUICK_VOICES } from "./tools/quick-voices.js";
import { SEARCH_PATHS, searchPagesFor } from "./search-paths.js";

// The model behind each tool and its license. The entry screen speaks plainly
// about privacy and download size; the technical name lives here, in How it works.
const MODELS = {
  "generate-image": websiteFacts["generate-image"].model,
  voice: "Kokoro 82M",
  transcribe: "Moonshine Tiny",
  ...Object.fromEntries(DRAWERS.map(d => [d.id, d.model])),
  upscale: websiteFacts.upscale.model,
  "reframe-video": "LR-ASD",
};
const LICENSES = {
  "generate-image": "Apache 2.0",
  voice: "Apache 2.0",
  transcribe: "MIT",
  "clean-audio": "BSD 3-Clause",
  cutout: "Apache 2.0",
  upscale: "BSD 3-Clause",
  "add-captions": "Apache 2.0",
  "edit-video": "Apache 2.0",
  "reframe-video": "MIT",
  "find-moments": "MIT",
  "identify-speakers": "OpenMDW 1.1",
  "remove-music": "MIT",
};
const names = voices => voices.map(v => v.name).join(", ");
const accent = reg => names(KOKORO_VOICES.filter(v => v.reg === reg));
export const VOICE_COUNT = KOKORO_VOICES.length + QUICK_VOICES.length;

// Shared by the Worker, the standalone router and the machine-readable catalog.
// Keep examples and instructions public and independent of the user's working data.
// The direct local preview has no published agent guide.
const previewGuide = {
    title: "Image Generator", heading: "Generate an image on this computer", linkText: "Image Generator",
    description: "Turn a description into a PNG in your browser.",
    summary: "This desktop preview uses WebGPU. Your description and picture stay in your browser.",
    steps: ["Describe a subject, a setting and a style.", "Download the model on first use.", "Check the picture and save the PNG."],
    question: "Will I need to download it again?",
    answer: "This browser can reuse the model on this site until site data is cleared or evicted.",
    input: "A description, plus an optional PNG, JPEG or WebP picture to edit", output: "Square, landscape or portrait PNG up to 1024 × 1024", limit: "Requires WebGPU, substantial GPU memory and about " +
      (typeof __FLUX_COMPACT__ !== "undefined" && __FLUX_COMPACT__ ? "4.5 GB of free storage for the standard model." : "16 GB of free storage."),
    related: ["upscale", "cutout"],
};
const guideFor = id => id === "generate-image" ? previewGuide : guides[id];

export const guides = {
  "find-moments": {
    summary: "Search a video locally by plain-English description, a reference photo or automatic visual and audio highlights. Jump straight to matching moments, save a clip or frame, and copy timestamps. Your video stays on this device.",
    input: "One MP4, MOV or WebM video, plus an optional reference photo",
    output: "Ranked timestamps with preview frames, saved MP4 clips, PNG frames or JSON timestamps",
    limit: `Videos up to ${MAX_VIDEO_MINUTES} minutes. Visual search matches what is visible on screen rather than spoken words. Check each clip before posting.`,
    modelNote: ". TinyCLIP ViT-40M-32 (MIT) indexes frames on your device so follow-up searches run in milliseconds. Full notices are at /licenses/find-moments.txt",
    downloadNote: ". Once indexed, new queries on the same video run instantly without re-scanning",
    linkText: "Find moments in a video",
    title: "Find Video Moments | Search Footage by Description or Photo",
    description: "Find specific scenes or standout highlight moments in a video on your device. Search by text or reference photo and save clips or timestamps.",
    heading: "How to find moments in a video",
    steps: [
      "Choose a video or try the sample. Your browser scans frames locally and highlights top moments automatically.",
      "Type a plain-English description or choose a reference photo to re-rank instantly, then click any thumbnail or gold marker to jump straight to that moment.",
      "Save a clip, save a still frame, or copy the timestamp list.",
    ],
    question: "Can I turn found clips into vertical shorts?",
    answer: "Yes. Save a clip here, then open it in Reframe Video and Add Captions, or run all three steps from the ToolDrawer CLI.",
    related: ["reframe-video", "add-captions", "edit-video"],
  },
  "identify-speakers": {
    summary: `Identify who spoke when in any audio or video recording, right on your device. See up to ${MAX_SPEAKERS} speakers on a color-coded timeline, listen to a short voice sample for each person, rename or merge speakers, and export JSON, SRT, VTT or TXT.`,
    input: "One WAV, MP3, M4A or video recording, plus an optional JSON, SRT or VTT transcript",
    output: "Speaker-labeled turns and speaking-time breakdown as JSON, SRT, VTT or TXT",
    limit: `Files up to ${MAX_FILE_MB} MB. Up to ${MAX_SPEAKERS} speakers per recording. Very similar voices or heavy background music can confuse boundaries, so check turns and rename speakers before exporting.`,
    modelNote: `. Nemotron-3-Diarization (OpenMDW 1.1) detects up to ${MAX_SPEAKERS} speakers including overlapping speech in any language. Full notices are at /licenses/identify-speakers.txt`,
    downloadNote: ". Works in any language without uploading your recording",
    linkText: "Identify speakers in a recording",
    title: "Identify Speakers | Local Speaker Diarization in Your Browser",
    description: "Detect who spoke when across an interview, podcast or meeting on your device. Rename speakers, inspect overlaps and export JSON, SRT, VTT or TXT.",
    heading: "How to identify speakers in a recording",
    steps: [
      "Choose an audio or video recording, or try the sample. Drop a matching transcript file alongside it if you want speaker-labeled dialogue.",
      "Click the play button on each speaker chip to hear a 3-second voice sample, then type real names to update every turn at once.",
      "Check any overlapping turns on the timeline and save as JSON, SRT, VTT or TXT.",
    ],
    question: "Can I attach a transcript to the speaker labels?",
    answer: "Yes. Transcribe the recording first in Speech to Text, then attach the JSON, SRT or VTT file here to label each line by speaker.",
    related: ["transcribe", "remove-music", "clean-audio", "voice"],
  },
  "remove-music": {
    summary: "Separate spoken voice from background music and soundtracks on your device. Flip instantly between Voice only, Original and Music only at the exact same second at matched loudness, then save a clean voice WAV or music WAV.",
    input: "One WAV, MP3, M4A or video recording with voice and background music",
    output: "A 44.1 kHz stereo Voice WAV and an optional Music-only WAV (the CLI can also copy the original video stream without re-encoding)",
    limit: "Best for separating speech or singing from music beds and soundtracks. For fan hum, mic hiss or room noise without music, use Clean Up Audio instead.",
    modelNote: ". SCNet (MIT) separates vocals from accompaniment on your device. Full notices are at /licenses/remove-music.txt",
    downloadNote: ". Runs faster than real time on most laptops",
    linkText: "Remove background music from a recording",
    title: "Remove Background Music | Isolate Voice Locally in Your Browser",
    description: "Remove background music and soundtracks from audio or video on your device. Compare Voice only, Original and Music only, then save a clean WAV.",
    heading: "How to remove background music",
    steps: [
      "Choose an audio or video file with background music, or try the sample.",
      "Press Play and switch between Voice only, Original and Music only at the same timestamp to verify the speech survived cleanly.",
      "Save the voice WAV, or open More options to save the music-only track.",
    ],
    question: "How is this different from Clean Up Audio?",
    answer: "Clean Up Audio reduces steady mic noise like fan hum, static and room hiss. Remove Background Music separates songs and music beds from dialogue.",
    related: ["clean-audio", "transcribe", "identify-speakers", "voice"],
  },
  "reframe-video": {
    summary: `Free vertical video maker, in your browser. Turn a wide video up to ${MAX_VIDEO_MINUTES} minutes into a 9:16 one that follows the person talking. Check every scene, change any of them and save the vertical copy. No account, and the video stays on your device.`,
    input: "One wide MP4, MOV or WebM video",
    output: "A vertical 9:16 video, up to 1080 × 1920, with the same length and sound. MP4 where the browser can make one, otherwise WebM",
    extra: [["Browser", "Chrome on a computer. Phones and other browsers are not tested yet"]],
    limit: `Videos up to ${MAX_VIDEO_MINUTES} minutes. It changes the shape and nothing else: no highlights, captions or music. A crop shows about a third of the width, so a 4K original looks sharper than a 1080p one. The choice of speaker can be wrong, so check each scene.`,
    modelNote: ". LeanScene, YuNet, Silero VAD and LR-ASD (MIT) find cuts and faces, detect speech and identify which face is speaking. D-FINE Nano (Apache 2.0) finds people. Full notices are at /licenses/reframe-video.txt",
    downloadNote: ". A long video takes a while, so keep the tab open",
    linkText: "Make a wide video vertical",
    title: "Reframe Video | Make a Wide Video Vertical, 9:16",
    description: "Turn a wide video into a vertical 9:16 one that follows the speaker. Check each scene, stack two people or keep the whole picture. It stays on your device.",
    heading: "How to turn a wide video vertical",
    steps: [
      `Open this page in Chrome on a computer and choose a wide video up to ${MAX_VIDEO_MINUTES} minutes long. To see how it works first, try the sample.`,
      "Play the preview. Select a section on the timeline to change who stays in frame. Pick a person or choose Split screen to stack two people. Whole picture keeps everything over a blurred copy.",
      "Switch to Preview to check the crop. Choose Save video and watch the saved file once before you post it.",
    ],
    question: "Should I cut the video first?",
    answer: "Yes. Take out ums, pauses and mistakes in Remove Fillers & Pauses, save that copy, then make it vertical here. Your original stays as it was.",
    related: ["edit-video", "add-captions", "find-moments"],
  },
  "add-captions": {
    summary: "Add captions to a video for free in your browser. Follow the speech one word at a time or highlight words in a phrase. Your video stays on this device.",
    input: "One MP4, MOV or WebM video with English speech",
    output: "A new video with permanent captions. MP4 where available, otherwise WebM",
    extra: [["Language", "English"], ["Browser", "Chrome on a computer"]],
    limit: `Up to ${MAX_VIDEO_MINUTES} minutes. Check names, numbers and timing. The saved captions are always visible. Large videos may save at a lower resolution.`,
    downloadNote: ". Both video tools share this speech model. Selecting a matching timed words JSON file alongside the video skips transcription",
    linkText: "Add captions to a video",
    title: "Add Captions to a Video | Free Word-by-Word Captions",
    description: "Add word-by-word captions to an English video on your device. Choose a style, check the words and save a copy without a watermark.",
    heading: "How to add captions to a video",
    steps: [
      "Choose a video or try the sample. Your browser listens for the words.",
      "Play the preview. Pick a style and color. In Edit text, correct a line and press its timestamp to hear it again.",
      "Select Save video. Your original stays unchanged.",
    ],
    question: "Can I change the style without transcribing again?",
    answer: "Yes. Try all six styles while the video plays. Save a new copy for each style you want to keep.",
    related: ["edit-video", "reframe-video", "find-moments"],
  },
  "edit-video": {
    summary: `Free video editing by transcript, in your browser. Cut words, ums and long pauses from an English video up to ${MAX_VIDEO_MINUTES} minutes, preview the cuts and save a new video. No account, and the video stays on your device.`,
    input: "One MP4, MOV or WebM video with English speech",
    output: "A new video without the parts you removed. MP4 where the browser can make one, otherwise WebM",
    extra: [["Language", "English"], ["Browser", "Chrome on a computer. Phones and other browsers are not tested yet"]],
    limit: `Videos up to ${MAX_VIDEO_MINUTES} minutes. It only removes parts. It does not add captions, music, effects or new footage. The transcript can miss or mishear words, and a cut can show as a jump in the picture.`,
    modelNote: ". Six smaller sound models help find ums, pauses and overlapping voices: FireRedVAD and CED-Tiny (Apache 2.0), Silero VAD, pyannote segmentation 3.0 and Clarity Filler Detector (MIT), and NVIDIA MarbleNet (NVIDIA Open Model License). Full notices are at /licenses/edit-video.txt",
    downloadNote: ". Use Wi-Fi. It runs on your processor, so a long video can take a while",
    linkText: "Edit a video by its transcript",
    title: "Remove Fillers & Pauses from Video",
    description: "Delete words, ums and long pauses from the transcript of an English video. Preview the cuts, undo any of them and save a new video. It stays on your device.",
    heading: "How to cut words out of a video",
    steps: [
      `Open this page in Chrome on a computer and choose an English video up to ${MAX_VIDEO_MINUTES} minutes long. Keep the tab open while the transcript is made.`,
      "Choose Clean up video to remove fillers and shorten pauses together. You can also use either fix separately or select words and press Delete. Undo reverses the last change. Click a crossed-out word to put it back.",
      "Press Play to preview the edit. Listen to each cut and watch for jumps in the picture. Then choose Save video.",
    ],
    question: "Does this change my original video?",
    answer: "No. Save video makes a new file and leaves the original alone. Keep the original until you have watched the new one through.",
    related: ["add-captions", "reframe-video", "find-moments", "clean-audio", "transcribe"],
  },
  upscale: {
    summary: `Free enlarging for small images, in your browser. An image of up to ${MAX_UPSCALE_PIXELS.toLocaleString("en-US")} pixels becomes a PNG up to 4× as wide and 4× as tall. No account, and the image stays on your device.`,
    input: "Small JPG, PNG, WebP or HEIC",
    output: "PNG up to 4× the original width and height",
    // Machine-readable copy only. The panel, local command and website all enlarge 4×.
    agentNote: "Enlarges up to 4× on the website, in chat and from a terminal.",
    limit: `Use up to ${MAX_UPSCALE_PIXELS.toLocaleString("en-US")} pixels, ${MAX_UPSCALE_SIDE.toLocaleString("en-US")} pixels per side and ${MAX_UPSCALE_MB} MB. Crop larger photos first.`,
    linkText: "Enlarge a small photo",
    title: "Image Upscaler | Enlarge a Small Image 4×",
    description: "Enlarge a small image 2× or 4× in your browser. Compare fine edges at 100% and save a PNG that keeps the original transparency.",
    heading: "How to make a small photo bigger",
    steps: [
      "Choose a small photo or try the sample.",
      "Drag the divider to compare the original on the left with the enhanced image on the right. Pinch or use + to zoom, then drag the image to pan.",
      "Keep the full 4× size or set Export width to twice the original width for 2×. Choose Save PNG.",
    ],
    question: "Will this recover missing details?",
    answer: "The model predicts fine detail. It can introduce outlines or change lettering. Check the original for fine print.",
    related: ["cutout"],
  },
  voice: {
    summary: `Free English text to speech, in your browser. Choose from ${VOICE_COUNT} US and UK voices and save a WAV. No account, and your text stays on your device.`,
    input: "Pasted or typed text",
    output: "WAV audio file, 24 kHz mono",
    extra: [
      ["Voices", `${KOKORO_VOICES.length} full voices: ${accent("US")} (US), ${accent("UK")} (UK). ${QUICK_VOICES.length} Quick voices: ${names(QUICK_VOICES)} (US)`],
      ["Language", "English"],
    ],
    modelNote: ". Quick voices use Kitten TTS Nano, Apache 2.0 license",
    downloadNote: `. Quick voices download separately, ${QUICK_DOWNLOAD_SIZE} for each pair`,
    // Machine-readable copy only. A person picks from the list on the page.
    agentNote: `Assistants and terminal commands can choose ${KOKORO_VOICES.length} of the ${VOICE_COUNT} voices. The others are chosen on the page: ${names(QUICK_VOICES)}.`,
    limit: "Playback speed (1×, 1.25×, 1.5× or 0.8×) does not affect the WAV, which saves at 1×.",
    linkText: "Read text aloud",
    title: "Free Text to Speech with Kokoro | WAV Download",
    description: `Choose from ${VOICE_COUNT} voices to hear a draft, replay a sentence or download a WAV file. Your text stays in your browser. No account needed.`,
    heading: "How to turn text into speech",
    steps: [
      "Choose Edit text to paste your draft, or open Examples to try a sample.",
      "Pick a narrator under Change voice. Press Play to follow along.",
      "Select a sentence to replay it. Save the full recording as a WAV.",
    ],
    question: "Does playback speed change my download?",
    answer: "No. The WAV always saves at 1×. Press the speed button to cycle through 1.25×, 1.5× and 0.8×. Try 0.8× while proofreading to catch missing words, then return to 1× to hear the exported pace.",
    related: ["transcribe", "clean-audio", "identify-speakers", "remove-music"],
  },
  transcribe: {
    summary: `Free English transcription, in your browser. Choose a recording up to ${MAX_FILE_MB} MB or record up to ${MAX_RECORDING_MINUTES} minutes, then copy the text or save a TXT file. No account, and the recording stays on your device.`,
    extra: [["Language", "English"]],
    input: "MP3, WAV, M4A, OGG, FLAC, video or microphone",
    output: "Plain text or TXT",
    limit: `Files up to ${MAX_FILE_MB} MB. Microphone recordings stop after ${MAX_RECORDING_MINUTES} minutes. One recording at a time. Video requires a browser that can decode its audio.`,
    linkText: "Transcribe audio",
    title: "Free Speech to Text | Transcribe MP3, M4A & WAV",
    description: "Transcribe an English voice memo, meeting or microphone recording in your browser. Replay the original to check a quote, then copy the text or save a TXT file.",
    heading: "How it works",
    steps: [
      "Choose an audio or video file, or drop it on the page. To use your microphone, select Record and then Stop.",
      "Keep this tab open until the transcript appears.",
      "Replay names and numbers to check them. If you see a timestamp, select it to jump there. Copy the text or save a TXT file.",
    ],
    question: "What gets downloaded?",
    answer: `When you open this tool, your browser can download Moonshine Tiny, a speech model. The download is about ${DOWNLOAD_SIZE.transcribe}. Your recording stays on this device.`,
    related: ["voice", "clean-audio", "identify-speakers", "remove-music"],
  },
  "clean-audio": {
    summary: `Free noise reduction for recorded speech, in your browser. Choose a recording or video up to ${MAX_CLEAN_AUDIO_HOURS} hours long and save the cleaned voice as a WAV. No account, and the recording stays on your device.`,
    input: "One audio or video file",
    output: "48 kHz mono WAV",
    limit: `Recordings up to ${MAX_CLEAN_AUDIO_HOURS} hours. Best on steady noise behind one voice, such as a fan, hum, hiss or traffic. It does not remove echo or other voices. The export combines stereo channels.`,
    linkText: "Clean up audio",
    title: "Clean Up Audio | Remove Background Noise Free",
    description: "Reduce steady noise like a fan behind a voice. Compare the original and cleaned audio, then save a mono WAV or transcribe it.",
    heading: "How to clean up a noisy recording",
    steps: [
      `Choose a voice memo, interview or video up to ${MAX_CLEAN_AUDIO_HOURS} hours long. For long recordings, keep this tab open and allow several GB of free space.`,
      "Press Play. Switch between Original and Cleaned to check that softer words still come through.",
      "Select Cleaned and choose Save clean WAV. For recordings up to 10 minutes and 200 MB, More options also lets you shorten pauses or transcribe.",
    ],
    question: "Will my recording stay in stereo?",
    answer: "Clean Up Audio exports one channel. Keep the original stereo recording if you need separate left and right channels for editing.",
    related: ["transcribe", "voice", "identify-speakers", "remove-music"],
  },
  cutout: {
    summary: "Free background removal for photos, in your browser. Save the subject as a PNG with a transparent, white or dark background. No account, and the photo stays on your device.",
    input: "One photo such as JPG, PNG, WebP or HEIC",
    output: "PNG with a transparent, white or dark background",
    limit: "Photos up to 4,096 pixels on the longest side keep their full size. Larger photos are scaled down.",
    linkText: "Remove a photo background",
    title: "Free Background Remover | Transparent PNG",
    description: "Remove a photo background in your browser. Save a transparent PNG or give the subject a solid white or dark background.",
    heading: "How to make a transparent product photo",
    steps: [
      "Choose a JPG, PNG, WebP or HEIC photo with a clear subject.",
      "Slide across the preview to compare the cutout with the original. Check fine edges against light and dark backgrounds.",
      "Choose Save transparent PNG to add your own background later. To keep White or Dark, pick that color under Background and use the save button, which names it.",
    ],
    question: "Will the preview background appear in my PNG?",
    answer: "Only if you choose the save button that names the color. Save transparent PNG and Upscale transparent PNG both keep the background transparent.",
    related: ["upscale"],
  },
};

const ESC_TEST = /[&<>"]/;
const ESC_ALL = /[&<>"]/g;
const ESC_MAP = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };

export function escapeHtml(value) {
  return ESC_TEST.test(value) ? value.replace(ESC_ALL, (c) => ESC_MAP[c]) : value;
}

const FREE_OFFER = { "@type": "Offer", price: 0, priceCurrency: "USD" };
const pageMetaCache = Object.create(null);
let pageCurr = new Map();
let pagePrev = new Map();
let lastPageOrigin;
let lastPageBucket;

function getPageMeta(id) {
  let meta = pageMetaCache[id];
  if (!meta) {
    const { title, description } = guideFor(id);
    const sep = title.indexOf(" | ");
    meta = {
      title: title + " | ToolDrawer",
      name: websiteApps[id] || (sep === -1 ? title : title.slice(0, sep)),
      description,
      path: "/" + id,
      imagePath: id === "generate-image" ? "/art/tools/generate-image.svg" : "/art/" + id + ".webp",
    };
    pageMetaCache[id] = meta;
  }
  return meta;
}

export function pageData(id, origin) {
  let bucket;
  if (typeof origin === "string") {
    if (origin === lastPageOrigin) {
      bucket = lastPageBucket;
      const cached = bucket[id];
      if (cached !== undefined) return cached;
    } else {
      bucket = pageCurr.get(origin);
      if (bucket === undefined && pagePrev.size > 0) {
        bucket = pagePrev.get(origin);
        if (bucket !== undefined) {
          if (pageCurr.size >= 4) { pagePrev = pageCurr; pageCurr = new Map(); }
          pageCurr.set(origin, bucket);
        }
      }
      if (bucket !== undefined) {
        lastPageOrigin = origin;
        lastPageBucket = bucket;
        const cached = bucket[id];
        if (cached !== undefined) return cached;
      }
    }
  }
  const meta = getPageMeta(id);
  const url = origin + meta.path;
  const image = origin + meta.imagePath;
  const facts = guideFacts(id);
  const browser = facts.find(([label]) => label === "Browser")?.[1];
  const result = {
    title: meta.title,
    description: meta.description,
    url,
    image,
    schema: {
      "@context": "https://schema.org",
      "@type": "WebApplication",
      "@id": url + "#app",
      name: meta.name,
      description: meta.description,
      url,
      image,
      applicationCategory: "UtilitiesApplication",
      ...(browser && { browserRequirements: browser }),
      isAccessibleForFree: true,
      offers: FREE_OFFER,
      inLanguage: "en",
      featureList: facts.map(([label, value]) => label + ": " + value),
      isPartOf: { "@id": origin + "/#website" },
      publisher: { "@type": "Organization", "@id": origin + "/#organization", name: "ToolDrawer", url: origin + "/" },
    },
  };
  if (typeof origin === "string") {
    if (!bucket) {
      if (pageCurr.size >= 4) { pagePrev = pageCurr; pageCurr = new Map(); }
      bucket = Object.create(null);
      pageCurr.set(origin, bucket);
      lastPageOrigin = origin;
      lastPageBucket = bucket;
    }
    bucket[id] = result;
  }
  return result;
}

const guideHtmlCache = Object.create(null);

// A related link can point to another task or directly to a tool.
export function guideLinkText(path) {
  return SEARCH_PATHS[path]?.[1] ?? guides[path.slice(1)].linkText;
}

/** The facts about a tool as [label, value] rows, for the page, its Markdown and its schema. */
export function guideFacts(id) {
  const { input, output, extra = [], limit, modelNote = "", downloadNote = "" } = guideFor(id);
  const size = websiteFacts[id]?.size ?? DOWNLOAD_SIZE[id];
  return [
    ["Input", input],
    ["Output", output],
    ...extra,
    ["Limits", limit],
    ["Model", `${MODELS[id]}, ${LICENSES[id]} license${modelNote}`],
    ["Download", /\d/.test(size) ? `About ${size} on first use, then kept in the browser${downloadNote}` : size],
  ];
}

export function renderGuideFacts(id) {
  const rows = guideFacts(id).map(([label, value]) =>
    `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`).join("\n      ");
  return `<dl>${rows}</dl>`;
}

export function renderGuide(id) {
  const cached = guideHtmlCache[id];
  if (cached !== undefined) return cached;
  const { heading, summary, steps, question, answer, related } = guideFor(id);
  // These open beside the tool, so unsaved work stays where it is.
  const guideLinks = [...searchPagesFor(id), ["/local-model-benchmarks.html", "How the models did in our tests"]]
    .map(([path, text]) => `<li><a href="${path}" target="_blank" rel="noopener">${escapeHtml(text)}</a></li>`).join("");
  let stepsHtml = "";
  for (let i = 0; i < steps.length; i++) stepsHtml += "<li>" + escapeHtml(steps[i]) + "</li>";
  let relatedHtml = "";
  for (let i = 0; i < related.length; i++) {
    const key = related[i];
    relatedHtml += `<a href="/${key}">${escapeHtml(guides[key].linkText)}</a>`;
  }
  const html = `<h2>${escapeHtml(heading)}</h2>
    <p>${escapeHtml(summary)}</p>
    <ol>${stepsHtml}</ol>
    <h3>${escapeHtml(question)}</h3>
    <p>${escapeHtml(answer)}</p>
    ${renderGuideFacts(id)}
    <details><summary>Example</summary><p>${escapeHtml(examples[id])}</p></details>
    <details class="guide-links"><summary>Guides</summary><ul>${guideLinks}</ul></details>
    <nav aria-label="Related tools">${relatedHtml}</nav>`;
  guideHtmlCache[id] = html;
  return html;
}

// Only needed after the first tool switch, when the guide module loads.
export function updateGuide(guide, id, name) {
  guide.hidden = false;
  const canonical = document.querySelector('link[rel="canonical"]');
  const { title, description, url, image, schema } = pageData(id, new URL(canonical.href).origin);
  document.title = title;
  canonical.href = url;
  // Task pages have no Markdown twin of their own.
  const markdown = document.querySelector('link[type="text/markdown"]');
  if (markdown) markdown.href = url + ".md";
  document.querySelector('meta[name="description"]').content = description;
  for (const [key, value] of [["title", title], ["description", description], ["url", url], ["image", image], ["image:alt", "ToolDrawer " + name + " icon"]]) {
    document.querySelector('meta[property="og:' + key + '"]').content = value;
  }
  document.querySelector('script[type="application/ld+json"]').textContent = JSON.stringify(schema);
  guide.innerHTML = renderGuide(id);
  guide.dataset.tool = id;
}
