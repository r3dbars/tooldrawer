import { SEARCH_PATHS } from "./search-paths.js";

// Task pages answer one search with the working tool on the page. Every claim
// here must stay true of the tool it opens: sizes come from the catalog and the
// entry screens (src/tools/studio.js), formats from src/guides.js, privacy from
// /privacy. Describe other products by behavior only, never by name.
// Text may hold internal links as [label](/path). Nothing else is markup.
// Sections hold paragraphs (p), an ordered how-to (steps) or a bullet list (list).
export const SEARCH_PAGES = [
  {
    path: "/free-text-to-speech",
    tool: "voice",
    title: "Free Text to Speech, No Sign-Up | Download WAV | ToolDrawer",
    description:
      "Paste text, pick one of 12 natural English voices and download the speech as a WAV file. Free, no account, and your text stays in your browser.",
    h1: "Free text to speech with WAV download",
    lede: "Paste any text, choose a voice and press Play. Save it as a WAV file. No sign-up, and your text stays on this device.",
    sections: [
      {
        h: "Check a one-word change in a voiceover",
        steps: [
          "Open [the radio story in Text to Speech](/voice#example) and press Play. Listen for “A tiny radio sat on the windowsill.”",
          "Choose Edit text and replace “tiny” with “red”. Replay the opening sentence in the same voice.",
          "Choose Save. Open the WAV in your audio player and check that you hear “red radio” before you use it in your project.",
        ],
      },
      {
        h: "Read articles and drafts aloud",
        p: [
          "Choose Edit text and paste an article, an email or your own draft. Press Play and follow the highlighted words as they are read.",
          "Select a sentence to hear it again. The speed button cycles through 1×, 1.25×, 1.5× and 0.8×. Hearing a draft at 0.8× makes missing words and clumsy sentences easy to catch.",
        ],
      },
      {
        h: "How it runs on your device",
        p: [
          "The first time you press Play, your browser downloads Kokoro 82M, an open speech model of about 35 MB. Your browser keeps it, so later visits start faster.",
          "Speech is generated in your browser. Your text is never sent to a server, and there is no account to create.",
        ],
      },
      {
        h: "What you keep",
        p: ["Save downloads one WAV file of the whole text in the voice you chose. The file is always saved at normal speed, even if you listened faster or slower."],
      },
      {
        h: "Limits",
        list: [
          "All 12 voices speak English, with US and UK accents.",
          "Long texts take longer to prepare on older phones. You can start listening before the whole file is ready.",
          "If a name or number sounds wrong, spell it the way it should sound and play that sentence again.",
        ],
      },
      {
        h: "A free alternative to paid voice services",
        p: [
          "Subscription voice services usually bill by the character or by monthly plan, and they process your script on their servers. Here there is no plan, no character meter and no upload. The trade-off is English only.",
        ],
      },
    ],
    faq: [
      { q: "Is it really free?", a: "Yes. There is no account, no trial and no per-character fee. The model runs on your own device, so there is no server bill to pass on." },
      { q: "Is my text uploaded?", a: "No. Your text is turned into speech in your browser. Basic diagnostics report which tool opened and whether a run worked, never your text. See the [privacy policy](/privacy)." },
      { q: "Which languages does it speak?", a: "English only. Choose from US and UK voices with different tones." },
      { q: "What file do I get?", a: "A WAV audio file. Most video editors, presentation apps and audio players open WAV directly." },
    ],
    related: ["/ai-voiceover", "/free-transcription", "/remove-background-noise"],
  },
  {
    path: "/ai-voiceover",
    tool: "voice",
    title: "Free AI Voiceover Generator for Videos | WAV | ToolDrawer",
    description:
      "Turn a video script into a natural AI voiceover and download a WAV for your editor. 12 English voices, no sign-up, and the script stays in your browser.",
    h1: "Free AI voiceover for your videos",
    lede: "Paste your script, listen to the voices and save the narration as a WAV you can drop into any video editor.",
    sections: [
      {
        h: "From script to voiceover",
        steps: [
          "Choose Edit text and paste your script.",
          "Open Change voice and listen to a few narrators before you pick one.",
          "Press Play and listen through. Select a sentence to replay it after an edit.",
          "Choose Save to download a WAV, then place it on your video timeline.",
        ],
      },
      {
        h: "Tips for a cleaner read",
        list: [
          "Short sentences read more naturally than long ones.",
          "A comma or a full stop adds a pause. Split a long line where you want the voice to breathe.",
          "If a product name or number sounds wrong, write it the way it should sound and replay that sentence.",
        ],
      },
      {
        h: "How it runs on your device",
        p: [
          "The first time you press Play, your browser downloads Kokoro 82M, an open speech model of about 35 MB. The voiceover is generated in your browser, so your script is never sent to a server.",
        ],
      },
      {
        h: "What you keep",
        p: ["One WAV file of the whole script at normal speed. Playback speed only changes how you listen, not the file."],
      },
      {
        h: "Limits",
        list: [
          "English voices only, with US and UK accents.",
          "The file holds the voice alone. Add music and captions in your video editor.",
        ],
      },
    ],
    faq: [
      { q: "Do I need an account?", a: "No. Open the page, paste your script and save the WAV. Nothing to sign up for." },
      { q: "Which format do I get?", a: "A WAV audio file, which video editors import directly." },
      { q: "Is my script uploaded?", a: "No. The voice is generated in your browser on your device. See the [privacy policy](/privacy)." },
    ],
    related: ["/free-text-to-speech", "/remove-background-noise"],
  },
  {
    path: "/free-transcription",
    tool: "transcribe",
    title: "Free Audio Transcription Without Uploading | ToolDrawer",
    description:
      "Transcribe English speech from MP3, M4A, WAV or video for free in your browser. Replay the original to check a quote, then copy the words or save a TXT file.",
    h1: "Free transcription that never uploads your file",
    lede: "Choose an English voice memo, interview or video. Check the words against the recording and save a TXT file. No account or upload needed.",
    sections: [
      {
        h: "Check a quote from a podcast",
        steps: [
          "Open [Speech to Text with an English recording](/transcribe#example) and choose Try a podcast sample.",
          "Find “studio” in the transcript. Replay the original and listen for the words on either side of it.",
          "Save the TXT file. Open it in a text editor and correct any differences before quoting the speaker.",
        ],
      },
      {
        h: "How it works",
        steps: [
          "Choose an audio or video file, or press Record to use your microphone.",
          "Keep this tab open while your device transcribes the English speech.",
          "Replay the original to check names and numbers. Copy the text or choose Download TXT.",
        ],
      },
      {
        h: "Why nothing is uploaded",
        p: [
          "On first use, your browser downloads Moonshine Tiny, an open speech recognition model of about 50 MB. Your browser keeps it for later visits. The model runs in this tab, so your recording is decoded and transcribed on your device.",
          "Microphone recordings are transcribed in browser memory and discarded when you clear the take or close the tab. See the [privacy policy](/privacy).",
        ],
      },
      {
        h: "Files it reads",
        p: ["MP3, WAV, M4A, OGG and FLAC audio, and video files whose audio your browser can decode, such as MP4, MOV and WebM. Choose one recording at a time."],
      },
      {
        h: "Limits",
        list: [
          "English speech only.",
          "Background noise lowers accuracy. Clean the recording first with [Audio Enhancer](/remove-background-noise).",
          "Check names and numbers against the recording before you quote them.",
        ],
      },
      {
        h: "A free alternative to upload-based transcription",
        p: [
          "Many transcription services ask you to upload the recording to their servers and then charge by the minute. Here the file stays with you and there is no meter. The trade-off is English only, at the speed your device can manage.",
        ],
      },
    ],
    faq: [
      { q: "How do I replay part of a recording?", a: "If a paragraph starts with a timestamp, select it to play the original from that point. Short clips may have no timestamps. Use the playback bar to go back a few seconds." },
      { q: "Is my audio uploaded?", a: "No. The speech model runs in your browser, and your recording stays on this device." },
      { q: "Which languages does it transcribe?", a: "English only." },
      { q: "What do I get at the end?", a: "Text you can select and copy, or a TXT file." },
      { q: "Can I get the words from a YouTube video?", a: "Yes, with [YouTube Transcript](/youtube-transcript). Paste the link to read the video’s public captions with timestamps." },
    ],
    related: ["/remove-background-noise", "/youtube-transcript", "/free-text-to-speech"],
  },
  {
    path: "/remove-background",
    tool: "cutout",
    title: "Remove Background From a Photo Free, No Upload | ToolDrawer",
    description:
      "Remove a photo background for free in your browser and save a transparent PNG. No sign-up, and the photo never leaves your device.",
    h1: "Remove a photo background for free",
    lede: "Choose a photo and save a transparent PNG. The photo is processed in your browser and never uploaded.",
    sections: [
      {
        h: "How to check a cutout before using it on a product page",
        steps: [
          "Open [Background Remover with a flower photo](/cutout#example) and choose Cut out the daisy sample.",
          "Switch Preview background between Dark and White. Look for missing petal tips and bits of the old background between petals. For a product photo, check narrow gaps like the inside of a mug handle.",
          "Choose Save transparent PNG. Place the file on a colored slide. The slide color should show through the gaps.",
        ],
      },
      {
        h: "Why nothing is uploaded",
        p: [
          "On first use, your browser downloads OR-MBG, an open background removal model of about 44 MB. It runs in this tab, so your photo never leaves your device. There is no account and no watermark.",
        ],
      },
      {
        h: "What you keep",
        p: ["A PNG of your photo with a transparent background, or with a solid white or dark one. The preview background only appears in the file if you choose the save button that names it."],
      },
      {
        h: "Limits",
        list: [
          "Photos wider or taller than 4,096 pixels are scaled down to fit that limit.",
          "Hair, fur and see-through objects are the hardest edges. Check them against both preview backgrounds.",
          "One photo at a time.",
        ],
      },
    ],
    faq: [
      { q: "Is my photo uploaded?", a: "No. The model runs in your browser, and the photo stays on your device." },
      { q: "Can I get a white background instead?", a: "Yes. Pick White under Preview background, then choose Save with white background." },
      { q: "Is there a watermark or size limit?", a: "There is no watermark. Photos larger than 4,096 pixels on the longest side are scaled down." },
    ],
    related: ["/upscale-small-image", "/free-text-to-speech", "/free-transcription"],
  },
  {
    path: "/remove-background-noise",
    tool: "clean-audio",
    title: "Remove Background Noise From Audio Free, No Upload | ToolDrawer",
    description:
      "Reduce fan noise, hum and hiss in recorded speech for free in your browser. Compare the same words before and after cleanup, then save a WAV. No upload needed.",
    h1: "Remove background noise from a voice recording",
    lede: "Choose a voice memo, interview or video up to 10 minutes long. You can start even if someone speaks from the first second. No upload or account needed.",
    sections: [
      {
        h: "How to check a voice recording for fan noise",
        steps: [
          "Open [Audio Enhancer with a noisy recording](/clean-audio#example) and choose Clean the noisy clip sample. For your own recording, choose a WAV, MP3, M4A or video file your browser can decode.",
          "Press Play. Switch between Original and Cleaned as the speaker talks. Listen for the fan between words and for the first syllable after a pause.",
          "If a soft word fades or sounds muffled, keep the original. Otherwise select Cleaned, choose Save clean WAV and replay the file.",
        ],
      },
      {
        h: "Why nothing is uploaded",
        p: [
          "Noise reduction runs in your browser with RNNoise, a small open model built for speech. Your recording is processed on your device and never sent to a server. There is no account to create.",
        ],
      },
      {
        h: "What you keep",
        p: ["Save clean WAV gives you a 48 kHz mono recording. Leave Shorten pauses off to keep the original timing. Keep the source file too."],
      },
      {
        h: "Limits",
        list: [
          "Designed for speech. It works best on steady noise such as hum, fans and room tone.",
          "The export combines stereo channels into one. Keep the original if you need separate left and right channels.",
        ],
      },
    ],
    faq: [
      { q: "Do I need a separate noise sample?", a: "No. Audio Enhancer works directly from your recording. You can reduce steady noise even if there is no stretch of background sound alone." },
      { q: "Can I remove background noise from a video?", a: "Choose a video with audio your browser can play, up to 10 minutes long. Save the cleaned speech as a mono WAV. In your video editor, mute the original track and align the WAV with the start of the video. Leave Shorten pauses off to keep speech in sync." },
      { q: "Is my recording uploaded?", a: "No. Noise reduction runs in your browser, and the recording stays on your device." },
      { q: "Will my recording stay in stereo?", a: "No. Audio Enhancer exports one channel. Keep the original stereo file if you need separate channels for editing." },
      { q: "Can I get a transcript of the cleaned audio?", a: "Yes. Open More options and choose to transcribe it. The English speech is transcribed on your device." },
    ],
    related: ["/free-transcription", "/free-text-to-speech"],
  },
  {
    path: "/upscale-small-image",
    tool: "upscale",
    title: "Free Small Image Upscaler | Enlarge up to 3× | ToolDrawer",
    description:
      "Enlarge a small logo, icon or thumbnail up to 3× in your browser. Use images up to 600,000 pixels and 1,024 per side. Save a PNG without uploading.",
    h1: "Enlarge a small image up to 3×",
    lede: "Turn a 128 × 128 icon into a 384 × 384 PNG. Start with a JPG, PNG or WebP up to 600,000 pixels, 1,024 pixels per side and 12 MB.",
    sections: [
      {
        h: "Enlarge a 240 × 160 photo for a slide",
        steps: [
          "Open [Image Upscaler with a small photo](/upscale#example) and choose Upscale the butterfly sample.",
          "At 100%, compare the wing edges in Original and Enhanced. Lower Detail if a second outline appears along the wing.",
          "Choose Save PNG at the full 3× size. Check the saved image properties for 720 × 480 pixels. For a smaller slide image, enter 480 in Export width to get 480 × 320.",
        ],
      },
      {
        h: "Will my image fit?",
        p: [
          "Multiply the width by the height. An 800 × 750 thumbnail fits exactly. A 900 × 900 image has 810,000 pixels, so crop it first. Neither side can exceed 1,024 pixels.",
        ],
      },
      {
        h: "Check the edges before saving",
        steps: [
          "Choose a small image. Your browser downloads the model and enlarges the image on your device.",
          "Choose View at 100%. Switch between Original and Enhanced to compare curves, thin lines and lettering.",
          "Return to Enhanced. Lower Detail if you see a bright outline around an edge.",
          "Keep the full 3× size or enter a smaller Export width. Check the height beside it and choose Save PNG.",
        ],
      },
      {
        h: "What happens to a transparent background?",
        p: [
          "The PNG keeps transparency. Place it over a contrasting color to check the edges. To isolate a subject first, use [Background Remover](/remove-background). For cutouts up to 1,024 pixels per side, it offers to enlarge the transparent PNG and shows any resizing needed first.",
        ],
      },
    ],
    faq: [
      { q: "Is my image uploaded?", a: "No. The image stays in your browser. The tool is free and needs no account. See the [privacy policy](/privacy)." },
      { q: "Can it recover unreadable text?", a: "No. The model estimates detail and can change letter shapes. Check any lettering against the original." },
      { q: "Can I double the size instead?", a: "Yes. For a 320 × 180 image, enter 640 in Export width. The height adjusts to 360 pixels." },
    ],
    related: ["/remove-background"],
  },
  {
    path: "/youtube-transcript",
    tool: "youtube",
    title: "Free YouTube Transcript With Timestamps, No Sign-Up | ToolDrawer",
    description:
      "Paste a YouTube link to read the video’s transcript with timestamps. Search it, jump to any moment and save a TXT file. Free, no account and no extension.",
    h1: "Get a YouTube transcript for free",
    lede: "Paste a video link to read its captions with timestamps. Search for a phrase, jump to that moment, then copy the text or save a TXT file.",
    sections: [
      {
        h: "How it works",
        steps: [
          "Paste the video link to look for public captions.",
          "Search for a phrase or select a timestamp to open the video there.",
          "Copy the transcript or save it as a TXT file.",
        ],
      },
      {
        h: "What is sent",
        p: [
          "To look up captions, ToolDrawer sends only the video ID to YouTube. Captions you paste yourself stay on your device. See the [privacy policy](/privacy).",
        ],
      },
      {
        h: "When a video has no captions",
        p: [
          "Copy the text from Show transcript on YouTube and paste it here. On desktop Chrome or Edge, you can also share a tab’s audio: play the part you want, then stop sharing. Your device transcribes the English speech.",
        ],
      },
      {
        h: "Limits",
        list: [
          "Only public captions can be looked up, and some videos have none.",
          "Automatic captions can mishear names and numbers. Check a quote against the video before you use it.",
        ],
      },
    ],
    faq: [
      { q: "Is it free?", a: "Yes. There is no account to create and no extension to install. It works in your browser." },
      { q: "Does it work for every video?", a: "Only for videos with public captions. Otherwise paste captions you copied, or on desktop Chrome or Edge transcribe the tab’s audio on your device." },
      { q: "What do I get?", a: "A searchable transcript with timestamps that you can copy or save as a TXT file." },
    ],
    related: ["/free-transcription", "/free-text-to-speech"],
  },
];

for (const page of SEARCH_PAGES) {
  if (SEARCH_PATHS[page.path]?.[0] !== page.tool) throw new Error("Task page out of sync: " + page.path);
}
if (SEARCH_PAGES.length !== Object.keys(SEARCH_PATHS).length) throw new Error("Task page missing copy");

export const SEARCH_PAGE_BY_PATH = new Map(SEARCH_PAGES.map(page => [page.path, page]));

const LINK = /\[([^\]]+)\]\((\/[a-z0-9-]*(?:#example)?)\)/g;
/** Plain text for meta tags and JSON-LD. */
export const plainText = text => text.replace(LINK, "$1");
/** Escaped HTML with the page's own internal links. */
export function linkedHtml(text, escape) {
  return escape(text).replace(LINK, (_, label, path) => `<a href="${path}">${label}</a>`);
}
