import { websiteApps, websiteFacts } from "./website.js";
import { examples } from "./examples.js";
import { DOWNLOAD_SIZE, DRAWERS } from "./tools/drawers.js";
import {
  MAX_BROWSER_AUDIO_MB, MAX_CLEAN_AUDIO_HOURS, MAX_FILE_MB, MAX_RECORDING_MINUTES,
  MAX_REMOVE_MUSIC_MINUTES, MAX_REMOVE_MUSIC_PHONE_MINUTES, MAX_SPEAKERS,
  MAX_UPSCALE_MB, MAX_UPSCALE_PIXELS, MAX_UPSCALE_SIDE, MAX_VIDEO_MINUTES,
} from "./tools/limits.js";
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
    title: "Image Generator | Turn Text Into a PNG for Free",
    heading: "How can I make an image from text on my computer?",
    linkText: "Image Generator",
    description: "Turn a description into a PNG for free in a desktop browser with WebGPU. Check the image at full size before saving it.",
    summary: "Describe the picture you want. This free desktop preview creates it in your browser without an account. Your text and image stay on this computer.",
    steps: [
      "Describe the subject, setting and style. To edit a picture, add it with your instructions.",
      "Check the download size, then start generating. Editing can require extra files.",
      "Choose View full size to inspect the details, then Save PNG.",
    ],
    question: "Do I need to download the model for every picture?",
    answer: "No. Use the same browser on this computer to reuse the download. If the browser clears the saved files, you’ll need to download them again.",
    input: "A description, plus an optional PNG, JPEG or WebP picture to edit",
    output: "Square, landscape or portrait PNG up to 1024 × 1024",
    limit: "Requires desktop WebGPU, substantial graphics memory and " +
      (typeof __FLUX_COMPACT__ !== "undefined" && __FLUX_COMPACT__ ? "4.5 GB of free storage for the standard model." : "16 GB of free storage plus 10% extra space for your browser."),
    related: ["upscale", "cutout"],
};
const guideFor = id => id === "generate-image" ? previewGuide : guides[id];

export const guides = {
  "find-moments": {
    summary: "Describe a scene or choose a photo to find matching moments in your video. Preview the matches and copy their timestamps for free, without an account or upload.",
    input: "One MP4, MOV or WebM video, plus an optional reference photo",
    output: "Ranked previews, timestamps as text or JSON, PNG frames and clips in MP4 or WebM where supported",
    limit: `Videos up to ${MAX_VIDEO_MINUTES} minutes. A brief scene can fall between sampled frames. If your browser can’t save clips, save a frame or copy the timestamps.`,
    modelNote: ". The model compares video frames with your description or photo. Full notices are at /licenses/find-moments.txt",
    downloadNote: ". You can search the same video again without repeating the scan",
    linkText: "Find moments in a video",
    title: "Find a Scene in a Video by Description or Photo for Free",
    description: "Search a video for free on your device. Describe a scene or match a photo, preview the results and save a clip, a still frame or timestamps.",
    heading: "How can I find a scene without watching the whole video?",
    steps: [
      "Choose a video. Best moments shows suggested highlights after the scan.",
      "Type a visual detail such as a red bike crossing a bridge and press Find, or choose Match a reference photo.",
      "Select a thumbnail and play the scene. Choose Save clip, Save frame or Copy timestamps.",
    ],
    question: "Can I search for something a person said?",
    answer: "Search matches what’s on screen. For a spoken quote, open the video in Speech to Text and check the English transcript against the recording.",
    related: ["reframe-video", "add-captions", "edit-video"],
  },
  "identify-speakers": {
    summary: "See when each person speaks in your recording. Listen to each voice, add names and save the timeline for free on your device without an account.",
    input: "One WAV, MP3, M4A or video recording, plus an optional JSON, SRT or VTT transcript",
    output: "Speaker labels and timestamps as JSON, SRT, VTT or TXT, with dialogue if you attach a timed transcript",
    limit: `Files up to ${MAX_FILE_MB} MB and up to ${MAX_SPEAKERS} speakers. Similar voices and background music can cause mistakes. The tool groups voices without identifying people by name.`,
    modelNote: `. Detects up to ${MAX_SPEAKERS} speakers, including overlapping speech, in any language. Full notices are at /licenses/identify-speakers.txt`,
    linkText: "Identify speakers in a recording",
    title: "Find Out Who Spoke When in a Recording for Free",
    description: "Label speakers for free in an interview or meeting recording. Listen to each voice, add names and save the timeline on your device.",
    heading: "How can I tell who spoke when in a recording?",
    steps: [
      "Choose the recording or try the sample.",
      "Play a sample of each voice and rename the speakers. Merge labels if two belong to the same person.",
      "Check places where people talk over each other, then save the timeline as JSON, SRT, VTT or TXT.",
    ],
    question: "How do I include the words next to each speaker’s name?",
    answer: "Choose Attach transcript and add a matching timed JSON, SRT or VTT file. A plain TXT transcript won’t work because it has no timestamps.",
    related: ["transcribe", "remove-music", "clean-audio", "voice"],
  },
  "remove-music": {
    summary: "Separate speech from music in audio or video for free on your device. Save the voice and music as separate WAV files without an account.",
    input: "One WAV, MP3, M4A or video recording with voice and background music",
    output: "Separate 44.1 kHz stereo WAV files for voice and music. For video, the browser saves just the audio.",
    limit: `Files up to ${MAX_BROWSER_AUDIO_MB} MB and ${MAX_REMOVE_MUSIC_MINUTES} minutes. Phones and tablets have a ${MAX_REMOVE_MUSIC_PHONE_MINUTES}-minute limit. Some music may still be audible behind the voice.`,
    modelNote: ". Separates vocals from accompaniment on your device. Full notices are at /licenses/remove-music.txt",
    linkText: "Remove background music from a recording",
    title: "Remove Background Music and Keep the Voice for Free",
    description: "Separate a voice from background music in audio or video for free on your device. Compare the tracks and save the voice or music as a stereo WAV.",
    heading: "How can I keep the voice and remove the music?",
    steps: [
      "Choose an audio or video file with music behind the voice.",
      "Press Play and switch between Original and Voice only during a loud passage. Listen for missing words or leftover music.",
      "Choose Save voice WAV. To keep the backing track too, check Music only and choose Save music WAV.",
    ],
    question: "Can I remove fan noise from the voice track too?",
    answer: "Open More options and choose Clean up voice. It opens the voice track in Clean Up Audio to reduce steady hum or hiss. Compare a quiet phrase with the original before saving the cleaned copy.",
    related: ["clean-audio", "transcribe", "identify-speakers", "voice"],
  },
  "reframe-video": {
    summary: "Open a wide video to get a 9:16 crop that follows the person talking. You can adjust each scene for free on your device without an account.",
    input: "One wide MP4, MOV or WebM video",
    output: "A vertical 9:16 video, up to 1080 × 1920, with the same length and sound. MP4 where the browser can make one, otherwise WebM",
    extra: [["Browser", "Chrome on a computer. Phones and other browsers are not tested yet"]],
    limit: `Videos up to ${MAX_VIDEO_MINUTES} minutes. A vertical crop of a 16:9 video keeps about a third of its width. Check who’s in frame after each speaker change.`,
    modelNote: ". LeanScene, YuNet, Silero VAD and LR-ASD (MIT) find cuts and faces, detect speech and identify which face is speaking. D-FINE Nano (Apache 2.0) finds people. Full notices are at /licenses/reframe-video.txt",
    downloadNote: ". A long video takes a while, so keep the tab open",
    linkText: "Make a wide video vertical",
    title: "Turn a Wide Video Into a Vertical 9:16 Video for Free",
    description: "Make a vertical video for free in desktop Chrome. Follow the speaker, adjust the crop in each scene and save a copy with the original sound.",
    heading: "How do I make a wide video vertical and keep the speaker in frame?",
    steps: [
      "In Chrome on a computer, choose a wide video or try the sample.",
      "If the wrong person is in frame, select that section and click the speaker in the wide shot. In a narrow window, open Framing to see it.",
      "Play the vertical preview to check the changes, then choose Save video.",
    ],
    question: "How can I keep two people in the vertical video?",
    answer: "Use Split screen to stack two people in a section. To include a slide or the room around them, choose Whole picture. Choose Apply to all to keep the full width in every section.",
    related: ["edit-video", "add-captions", "find-moments"],
  },
  "add-captions": {
    summary: "Add permanent captions to an English video for free in desktop Chrome. Check the timing and save a copy without an account or upload.",
    input: "One MP4, MOV or WebM video with English speech",
    output: "A new video with permanent captions. MP4 where available, otherwise WebM",
    extra: [["Language", "English"], ["Browser", "Chrome on a computer"]],
    limit: `Videos up to ${MAX_VIDEO_MINUTES} minutes. Check names and numbers. Large videos may save at a lower resolution.`,
    downloadNote: ". Remove Fillers & Pauses uses the same speech model. A matching timed words JSON file selected with the video skips transcription",
    linkText: "Add captions to a video",
    title: "Add Permanent Captions to a Video for Free",
    description: "Add captions to an English video for free in desktop Chrome. Correct the words, preview the timing and save a video with captions and no watermark.",
    heading: "How can I add captions that stay on the video?",
    steps: [
      "Choose a video in Chrome on a computer and wait for the captions.",
      "Pick a style and color. In Edit text, select a timestamp to replay a line and correct any mistakes.",
      "Watch the last line to check the timing, then choose Save video.",
    ],
    question: "Can viewers turn off the captions?",
    answer: "No. The words become part of the picture. Keep the original video if you also need a copy without captions.",
    related: ["edit-video", "reframe-video", "find-moments"],
  },
  "edit-video": {
    summary: "Use Clean up video to remove filler words and shorten pauses in one pass. You can also cut words from the transcript. It’s free, runs on your device and needs no account.",
    input: "One MP4, MOV or WebM video with English speech",
    output: "A new video without the parts you removed. MP4 where the browser can make one, otherwise WebM",
    extra: [["Language", "English"], ["Browser", "Chrome on a computer. Phones and other browsers are not tested yet"]],
    limit: `Videos up to ${MAX_VIDEO_MINUTES} minutes. The transcript can miss words. A cut removes both sound and picture, so you may see a jump.`,
    modelNote: ". Six smaller sound models help find ums, pauses and overlapping voices: FireRedVAD and CED-Tiny (Apache 2.0), Silero VAD, pyannote segmentation 3.0 and Clarity Filler Detector (MIT), and NVIDIA MarbleNet (NVIDIA Open Model License). Full notices are at /licenses/edit-video.txt",
    downloadNote: ". Use Wi-Fi. It runs on your processor, so a long video can take a while",
    linkText: "Edit a video by its transcript",
    title: "Cut Filler Words and Shorten Video Pauses for Free",
    description: "Cut ums, repeated words and long pauses from an English video for free. Edit the transcript in desktop Chrome, preview the cuts and save a new video.",
    heading: "How do I cut ums and long pauses from a video?",
    steps: [
      "In Chrome on a computer, choose a video with English speech. Keep the tab open while the transcript loads.",
      "Choose Clean up video for both changes, or use Remove fillers or Shorten pauses separately.",
      "Press Play and listen across each cut. Click a crossed-out word to restore it, then choose Save video.",
    ],
    question: "Can I cut a sentence I said twice?",
    answer: "Yes. Select the extra sentence in the transcript and press Delete. Play across the cut and use Undo if the next word sounds clipped.",
    related: ["add-captions", "reframe-video", "find-moments", "clean-audio", "transcribe"],
  },
  upscale: {
    summary: "Enlarge a small image up to 4× for free on your device. You can set the exact width and keep the background transparent. No account needed.",
    input: "Small JPG, PNG, WebP or HEIC",
    output: "JPG or PNG up to 4× the original width and height",
    // Machine-readable copy only. Older installed copies stop at 3×.
    agentNote: "Enlarges up to 4×. Versions of the terminal command before 0.12.0 stop at 3×.",
    limit: `Use up to ${MAX_UPSCALE_SIDE.toLocaleString("en-US")} pixels per side and ${MAX_UPSCALE_MB} MB. On a phone or tablet, or in the terminal, the limit is also ${MAX_UPSCALE_PIXELS.toLocaleString("en-US")} pixels total. New detail is an estimate, so check lettering against the original.`,
    linkText: "Enlarge a small photo",
    title: "Enlarge a Small Image up to 4× for Free",
    description: "Enlarge a small photo or transparent PNG for free in your browser. Compare edges with the original, set the width and save a larger copy.",
    heading: "How can I make a small image bigger?",
    steps: [
      "Choose a small JPG, PNG, WebP or HEIC image.",
      "Drag the divider and zoom in to compare fine edges with the original.",
      "Keep the full 4× size or change Export width, then choose Save. A JPG or HEIC saves as a JPG. Everything else, and anything see-through, saves as a PNG.",
    ],
    question: "How do I make an image exactly twice as wide?",
    answer: "Set Export width to twice the original width. For a 320 × 200 image, enter 640. The height adjusts to 400 pixels for a 2× copy.",
    related: ["cutout"],
  },
  voice: {
    summary: "Paste English text, choose a US or UK voice and listen for free. You can save the whole script as a WAV without an account. Your text stays on this device.",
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
    limit: `English only. Choose from ${VOICE_COUNT} preset voices. The tool can’t copy a voice from a recording.`,
    linkText: "Read text aloud",
    title: "Read Text Aloud and Save a WAV for Free",
    description: `Turn English text into a voiceover for free in your browser. Choose from ${VOICE_COUNT} voices, replay tricky lines and save a WAV without an account.`,
    heading: "How can I turn a script into a voiceover?",
    steps: [
      "Choose Edit text and paste your script, or open Examples to try a sample.",
      "Open Change voice, pick a narrator and press Play.",
      "Select a sentence to check a name or a pause. Choose Save to download the full WAV.",
    ],
    question: "Does the speed button change the saved voiceover?",
    answer: "Yes. The WAV saves at the speed you hear, at the same pitch. Try 0.8× to catch missing words, then switch back to 1× before you save.",
    related: ["transcribe", "clean-audio", "identify-speakers", "remove-music"],
  },
  transcribe: {
    summary: "Choose an English audio or video file, or record with your microphone. Your browser turns the speech into text for free on this device. No account needed.",
    extra: [["Language", "English"]],
    input: "MP3, WAV, M4A, OGG, FLAC, video or microphone",
    output: "Plain text or TXT",
    limit: `Files up to ${MAX_FILE_MB} MB. Microphone recordings stop after ${MAX_RECORDING_MINUTES} minutes. One recording at a time. Video requires a browser that can decode its audio.`,
    linkText: "Transcribe audio",
    title: "Turn Audio or Video Into Text for Free",
    description: "Transcribe an English recording for free on your device. Replay a quote, correct the transcript and copy the words or save a TXT file.",
    heading: "How can I get a transcript without uploading my recording?",
    steps: [
      "Choose a file, drop it on the page or press Record and then Stop.",
      "Keep the tab open while the transcript appears. Replay the original to check names and numbers.",
      "Use Edit text and Save edits to make corrections. Choose Copy or Save TXT.",
    ],
    question: "Can I get a separate subtitle file?",
    answer: "This page saves plain text. For timed subtitles, use the local ToolDrawer transcribe command with --format srt or --format vtt.",
    related: ["voice", "clean-audio", "identify-speakers", "remove-music"],
  },
  "clean-audio": {
    summary: "Reduce steady sounds like fan noise or hiss behind speech for free. Your recording stays on the device, and you can save the cleaned audio without an account.",
    input: "One audio or video file",
    output: "48 kHz WAV, stereo if the recording is",
    limit: `Recordings up to ${MAX_CLEAN_AUDIO_HOURS} hours. Works best with one voice and steady noise. It won’t remove echo or other voices.`,
    linkText: "Clean up audio",
    title: "Reduce Background Noise in a Voice Recording for Free",
    description: "Reduce fan noise, hum or hiss behind speech for free on your device. Compare the same words before and after cleanup and save a WAV.",
    heading: "How can I make a noisy voice recording easier to hear?",
    steps: [
      "Choose a voice memo, interview or video. For a long recording, keep this tab open and allow several GB of free space.",
      "Press Play and switch between Original and Cleaned. Listen for soft words that might have dropped out.",
      `Choose Save clean WAV. For English speech up to about 90 minutes, you can choose Transcribe instead. Leave Shorten pauses off to keep the original timing.`,
    ],
    question: "If I start with a video, will I get a video back?",
    answer: "You get a WAV. To keep it in sync, leave the pauses intact and line up the WAV with the start of the video in your editor.",
    related: ["transcribe", "voice", "identify-speakers", "remove-music"],
  },
  cutout: {
    summary: "Your browser can cut out a subject and save it as a transparent PNG for free. The photo stays on your device. No account needed.",
    input: "One photo such as JPG, PNG, WebP or HEIC",
    output: "PNG with a transparent, white or dark background",
    limit: "Photos up to 4,096 pixels on the longest side keep their full size. Larger photos are scaled down.",
    downloadNote: ". On a computer, a photo with small gaps inside the subject can download a second model, a little larger than the first",
    linkText: "Remove a photo background",
    title: "Remove a Photo Background for Free and Save a PNG",
    description: "Cut out a subject for free in your browser. Check the edges against light and dark backgrounds, then save a transparent PNG or a copy with a solid color.",
    heading: "How do I make a photo background transparent?",
    steps: [
      "Choose a JPG, PNG, WebP or HEIC photo with one clear subject.",
      "Slide across the preview to compare the cutout with the original. Try White and Dark to spot gaps around hair or fur.",
      "Switch back to Transparent and choose Save transparent PNG.",
    ],
    question: "How do I save a product photo on white instead?",
    answer: "Select White and choose Save with white background. Save a transparent copy too if you plan to change the background later.",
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
    ["Download", /\d/.test(size) ? `About ${size} on first use. Your browser reuses the model files it can save${downloadNote}` : size],
  ];
}

export function renderGuideFacts(id) {
  // The license file opens beside the tool, so unsaved work stays where it is.
  const rows = guideFacts(id).map(([label, value]) =>
    `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value).replace(/Full notices are at (\/licenses\/[\w-]+\.txt)/, '<a href="$1" target="_blank" rel="noopener">Full notices</a>')}</dd></div>`).join("\n      ");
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
