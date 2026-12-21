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
    lede: "Paste your text, pick a voice and press Play. Save the audio as a WAV. Your text stays on this device.",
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
    lede: "Paste your script and try a few voices. Save the take you like as a WAV for your video editor.",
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
    lede: "Choose a recording in English. Replay names and numbers to check the transcript, then copy it or save a TXT file.",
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
          "Background noise lowers accuracy. Clean the recording first with [Clean Up Audio](/remove-background-noise).",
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
    ],
    related: ["/remove-background-noise", "/free-text-to-speech"],
  },
  {
    path: "/remove-background",
    tool: "cutout",
    title: "Remove Background From a Photo Free, No Upload | ToolDrawer",
    description:
      "Remove a photo background for free in your browser and save a transparent PNG. No sign-up, and the photo never leaves your device.",
    h1: "Remove a photo background for free",
    lede: "Choose a photo. Check the edges against a dark background, then switch back to Transparent and save the PNG. Your photo stays in your browser.",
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
    lede: "Choose a recording up to 2 hours long. Compare Original and Cleaned to make sure you can still hear the quiet words. Save the clean WAV.",
    sections: [
      {
        h: "How to check a voice recording for fan noise",
        steps: [
          "Open [Clean Up Audio with a noisy recording](/clean-audio#example) and choose Clean the noisy clip sample. For your own recording, choose a WAV, MP3, M4A or video file your browser can decode.",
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
          "Over 10 minutes or 200 MB, use a browser that supports streaming audio decoding. Keep several GB free for playback and export. Shorten pauses and Transcribe are available for shorter files.",
          "Designed for speech. It works best on steady noise such as hum, fans and room tone.",
          "The export combines stereo channels into one. Keep the original if you need separate left and right channels.",
        ],
      },
    ],
    faq: [
      { q: "Do I need a separate noise sample?", a: "No. Clean Up Audio works directly from your recording. You can reduce steady noise even if there is no stretch of background sound alone." },
      { q: "Can I remove background noise from a video?", a: "Choose a video with audio your browser can play, up to 2 hours long. Save the cleaned speech as a mono WAV. In your video editor, mute the original track and align the WAV with the start of the video. Leave Shorten pauses off to keep speech in sync." },
      { q: "Is my recording uploaded?", a: "No. Noise reduction runs in your browser, and the recording stays on your device." },
      { q: "Will my recording stay in stereo?", a: "No. Clean Up Audio exports one channel. Keep the original stereo file if you need separate channels for editing." },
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
    lede: "Try a small JPG, PNG or WebP. Check the edges at 100% before you save the PNG. The original can be up to 600,000 pixels, 1,024 pixels per side and 12 MB.",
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
  ...workflowPages(),
];

for (const page of SEARCH_PAGES) {
  if (SEARCH_PATHS[page.path]?.[0] !== page.tool) throw new Error("Task page out of sync: " + page.path);
}
if (SEARCH_PAGES.length !== Object.keys(SEARCH_PATHS).length) throw new Error("Task page missing copy");

export const SEARCH_PAGE_BY_PATH = new Map(SEARCH_PAGES.map(page => [page.path, page]));

const LINK = /\[([^\]]+)\]\((\/(?:[a-z0-9-]*(?:#example)?|examples\/(?:speech\/v1\/)?[a-z0-9_-]+\.(?:mp3|webp|png|txt|srt)))\)/g;
/** Plain text for meta tags and JSON-LD. */
export const plainText = text => text.replace(LINK, "$1");
/** Escaped HTML with the page's own internal links. */
export function linkedHtml(text, escape) {
  return escape(text).replace(LINK, (_, label, path) => `<a href="${path}">${label}</a>`);
}

// Keep the task-specific instructions on the Worker. Only the route and label
// are shared with the browser. Commands run separately from the web panel.
function workflowPages() {
  const commands = {
    voice: 'speak "The new map works offline." -o demo.wav',
    transcribe: "transcribe input.wav --format text -o transcript.txt",
    "clean-audio": "clean-audio input.wav -o clean.wav",
    cutout: "cutout input.png --bg transparent -o subject.png",
    upscale: "upscale input.png -o large.png",
  };
  const samples = {
    voice: "Listen to [the radio story](/examples/speech/v1/af_heart-radio.mp3). Check that the radio plays at seven. This preview is an MP3. Save your own take as a WAV.",
    transcribe: "Play [the podcast clip](/examples/podcast.mp3) and compare it with [the transcript](/examples/podcast.txt). Listen for the change from a closet to a studio.",
    "clean-audio": "Switch between [the noisy recording](/examples/original.mp3) and [the cleaned version](/examples/clean.mp3). Compare the voice at the same volume. These previews are MP3s. Your export is a WAV.",
    cutout: "Compare [the flower photo](/examples/daisy.png) with [the cutout preview](/examples/daisy-cutout.webp). Look at the gaps between petals. Your export is a transparent PNG.",
    upscale: "Compare [the 224 px macaw](/examples/macaw.webp) with [the 672 px preview](/examples/macaw-3x.webp). Look at the curve of the beak. Your export is a PNG.",
  };
  const guides = {
    voice: "/free-text-to-speech",
    transcribe: "/free-transcription",
    "clean-audio": "/remove-background-noise",
    cutout: "/remove-background",
    upscale: "/upscale-small-image",
  };
  const tasks = [
    {
      path: "/podcast-intro",
      lede: "Compare a quiet phrase in the interview before recording a separate introduction.",
      steps: [
        "Choose a noisy interview and switch between Original and Cleaned during a pause.",
        "Save clean WAV. In [Text to Speech](/voice), try “Today we visit the lighthouse.” Save the intro separately.",
      ],
      question: "How do I join the clips?",
      answer: "Put the intro before the cleaned interview in your editor. Match their volume by ear and check that the first answer starts cleanly.",
    },
    {
      path: "/video-dialogue",
      lede: "Replace a noisy camera track with a clean mono WAV and check the timing at both ends.",
      steps: [
        "Choose a video your browser can decode. Listen for a door closing or a sharp consonant near the start.",
        "Leave Shorten pauses off. Save the WAV, align it at zero in your editor and mute the camera track.",
      ],
      question: "Why do I hear an echo?",
      answer: "Solo the replacement track. Watch a lip movement near the end as well as the start before exporting the video.",
    },
    {
      path: "/fan-noise",
      lede: "Use a breath between words to hear how much fan noise remains.",
      steps: [
        "Choose a clip where the fan runs through both a pause and a sentence. Compare the pause at the same volume.",
        "Replay a soft word such as “six” on both tracks. Save the WAV if the final sound survives.",
      ],
      question: "Do I need a recording of the fan alone?",
      answer: "No. The cleaner estimates the speech throughout the clip. A quieter gap is only helpful if the voice stays clear.",
    },
    {
      path: "/shorten-podcast-pauses",
      lede: "Tighten a short spoken edit while keeping natural breaths and replies intact.",
      steps: [
        "Use a clip under 10 minutes and 200 MB. Open More options and enable Shorten pauses.",
        "Listen across the longest gap. Save the WAV and check the duration in your player.",
      ],
      question: "When should I keep the silence?",
      answer: "Keep it when matching a video, existing captions or a musical cue. Shortening a pause shifts everything after it.",
    },
    {
      path: "/clean-before-transcribing",
      lede: "Compare two transcriptions of the same noisy sentence before processing the full interview.",
      steps: [
        "Transcribe a short excerpt in [Speech to Text](/transcribe). Keep the TXT and mark a difficult phrase.",
        "Clean the same excerpt here. Save the WAV and transcribe it separately. Compare names and numbers against the source.",
      ],
      question: "Which transcript should I keep?",
      answer: "Use the reading you can confirm by ear. Cleanup can remove a soft consonant along with the noise.",
    },
    {
      path: "/long-interview-audio",
      lede: "Prepare space for an interview up to two hours long and check the saved recording for gaps.",
      steps: [
        "Try a short section first. For the full recording keep several GB free and leave this tab open.",
        "Save the clean WAV. Check the first question, a reply near the middle and the final sign-off in your player.",
      ],
      question: "Why did a short clip work but the interview failed?",
      answer: "Above 10 minutes or 200 MB the browser needs streaming audio decoding. Try splitting at a natural break in your editor.",
    },
    {
      path: "/clean-voice-memo",
      lede: "Recover a quiet detail without changing the timing of the original memo.",
      steps: [
        "Choose a memo with a spoken time such as “quarter past four”. Compare the words before and after the number.",
        "Keep pauses intact. Save the clean WAV beside the original and replay the time in both.",
      ],
      question: "Can this separate two speakers talking at once?",
      answer: "Both voices count as speech. If they overlap, keep the original and flag any uncertain words.",
    },
    {
      path: "/meeting-action-items",
      lede: "Turn a short English meeting clip into a checked list of promises and due dates.",
      steps: [
        "Choose the clip. Look for phrases such as “I will” and “by Friday” in the transcript.",
        "Replay the exchange before each promise. Copy the confirmed wording and add the owner only if the recording identifies them.",
      ],
      question: "Does the transcript assign tasks?",
      answer: "No. Write the action list yourself and keep the TXT so you can check the context later.",
    },
    {
      path: "/verify-voice-memo",
      lede: "Recover a house number and street name from an English memo without uploading it.",
      steps: [
        "Choose the memo and find the street name. Listen from the previous sentence through the next one.",
        "Check “fifteen” against “fifty” and listen for a correction such as “actually, the next house”. Copy the full address.",
      ],
      question: "What if a number is unclear?",
      answer: "Keep a question mark beside it and ask the speaker to confirm before using the address.",
    },
    {
      path: "/interview-quote",
      lede: "Find the original wording of an English interview answer before quoting it.",
      steps: [
        "Choose the excerpt and locate a distinctive phrase. Play the question as well as the answer.",
        "Copy the quote, then check contractions, negatives and the end of the sentence against the recording.",
      ],
      question: "Can I use generated punctuation verbatim?",
      answer: "Listen for where the speaker paused. Supply punctuation that preserves the meaning and keep the original audio for review.",
    },
    {
      path: "/local-subtitles",
      lede: "Check the words here, then use the local command below to create a subtitle file.",
      steps: [
        "Choose a short recording and check the first and last lines. Save a TXT reference.",
        "For timed captions run the SRT command below with your file named input.wav. Import captions.srt into your editor.",
      ],
      question: "Why are the captions out of sync?",
      answer: "Use the final audio edit. Trimming the opening or shortening pauses after transcription shifts the cues. Check several cues by ear.",
    },
    {
      path: "/lecture-notes",
      lede: "Keep a plain text copy of an English explanation with the technical terms checked.",
      steps: [
        "Choose a short section on one topic. Locate the first definition and replay the example that follows.",
        "Download TXT. Correct spellings against the slides and save it with a topic name such as tides.txt.",
      ],
      question: "Will equations survive transcription?",
      answer: "Write symbols from the slide and use the transcript for the explanation. A spoken “two” can mean a number or an exponent.",
    },
    {
      path: "/record-draft",
      lede: "Speak a short paragraph in English and copy the words into your editor.",
      steps: [
        "Choose Record and allow microphone access. Say “The ferry left early. We took the bridge.” Stop recording.",
        "Listen back and compare the two sentences. Copy the text and revise it in your editor.",
      ],
      question: "What if I restart a sentence?",
      answer: "The recording can contain both attempts. Delete the false start after checking which version you meant.",
    },
    {
      path: "/proofread-aloud",
      lede: "Catch missing words and awkward transitions in an English paragraph.",
      steps: [
        "Choose Edit text. Try “I left the book on table.” Play the line at 0.8× and listen for the missing article.",
        "Add “the” before “table” and replay the sentence. Make the same correction in your source document.",
      ],
      question: "Does playback edit my original draft?",
      answer: "No. Paste corrections back into the document yourself. Save a WAV if you want a listening copy.",
    },
    {
      path: "/pronounce-names",
      lede: "Compare two spellings of a name in the same English sentence.",
      steps: [
        "Enter “Welcome to Lake Mira.” Play it once, then try “Welcome to Lake Mee-rah.” Keep the same voice.",
        "Replay both at normal speed. Save the WAV with the pronunciation you want and keep the correct spelling in captions.",
      ],
      question: "Will every voice read it the same way?",
      answer: "Try the line again after switching voices. A spelling that works in one accent may change in another.",
    },
    {
      path: "/presentation-narration",
      lede: "Make one English WAV per slide so a timing change only affects one clip.",
      steps: [
        "Paste the words for one slide, such as “Follow the blue line from April to June.” Play it with the slide visible.",
        "Save the WAV and rename it slide-03.wav. Set the slide duration from the saved file and leave time to read the chart.",
      ],
      question: "How do I update a single figure?",
      answer: "Replace the number in that slide’s script and reuse the same voice. Check the new clip length before replacing the old one.",
    },
    {
      path: "/voiceover-timing",
      lede: "Time an English line against a fixed video cut using the actual WAV duration.",
      steps: [
        "Try “Open the map and choose the nearest station.” Save it and compare its duration to the shot.",
        "If it runs long, try “Choose the nearest station.” Save again and check where the last word lands.",
      ],
      question: "Does 1.5× playback shorten the saved audio?",
      answer: "The saved WAV plays at normal speed. Shorten the script or adjust the clip in your editor.",
    },
    {
      path: "/agent-narration",
      lede: "Let a coding agent turn an English release note into a local WAV without a speech API key.",
      steps: [
        "Try “The new map works offline.” here. Listen to the pause before the final word.",
        "Use the terminal command below in an empty project folder. Ask the agent to report the output path and play the file yourself.",
      ],
      question: "Can I keep a private script out of chat?",
      answer: "Use the browser directly or run the local command yourself with a text file. Pasting a script into chat shares it with that provider.",
    },
    {
      path: "/audio-flashcards",
      lede: "Save short question and answer clips for a listening exercise.",
      steps: [
        "Type “Which planet has rings?” Choose a voice and save the question as rings-question.wav.",
        "Replace the text with “Saturn.” Save rings-answer.wav. Put the two clips on opposite sides of your card.",
      ],
      question: "How do I leave thinking time?",
      answer: "Keep the answer separate until you flip the card. This lets you decide how long to wait on each attempt.",
    },
    {
      path: "/product-photo",
      lede: "Check handles, holes and shadows before saving a transparent product photo.",
      steps: [
        "Choose a mug against a plain wall. Inspect the space inside the handle against a contrasting background.",
        "Save the transparent PNG. Place it over the intended shop background and check for a pale rim.",
      ],
      question: "What if the handle fills in?",
      answer: "Try a photograph with stronger contrast through the opening. A similar color behind the mug can hide its inner edge.",
    },
    {
      path: "/portrait-cutout",
      lede: "Check hair and shoulder edges on the actual slide color.",
      steps: [
        "Choose a portrait with space around the head. Inspect loose hair against light and dark backgrounds.",
        "Save the transparent PNG and place it on the slide at presentation size. Check the outline again.",
      ],
      question: "Why do the edges look different on a dark slide?",
      answer: "A small amount of the original background can remain around fine hair. Try a more evenly lit source photo.",
    },
    {
      path: "/transparent-sticker",
      lede: "Isolate a simple shape and test it on two different backgrounds.",
      steps: [
        "Choose a photo with one clear subject, such as a red boot. Check the sole and laces.",
        "Save the transparent PNG and place two copies on different colors. Both should show the color through the empty corners.",
      ],
      question: "Why is there a white rectangle?",
      answer: "Check whether the receiving app converted the PNG to JPEG. Open the original PNG in an editor with a transparency grid.",
    },
    {
      path: "/double-image-size",
      lede: "Turn a 320 × 180 image into a 640 × 360 PNG and check fine details.",
      steps: [
        "Choose the thumbnail and compare Original and Enhanced at 100%. Look for halos around diagonal edges.",
        "Enter 640 in Export width. Confirm the height is 360, then Save PNG and inspect the saved dimensions.",
      ],
      question: "What input fits?",
      answer: "Use an image up to 12 MB, 600,000 pixels and 1,024 pixels per side. The largest export is 3× the source dimensions.",
    },
    {
      path: "/enlarge-transparent-png",
      lede: "Scale a small cutout and check that its edges still blend into the slide.",
      steps: [
        "Start with a 256 × 256 transparent PNG. View at 100% and lower Detail if the outline looks harsh.",
        "Save the full 768 × 768 PNG. Place it over a colored slide and inspect the corners and any gaps in the subject.",
      ],
      question: "What if I have a photo instead?",
      answer: "Use [Background Remover](/remove-background) first. Keep the input within 12 MB, 600,000 pixels and 1,024 pixels per side.",
    },
    {
      path: "/upscale-lettering",
      lede: "Compare a small label with its enlarged copy before using it in a layout.",
      steps: [
        "Choose a label up to 12 MB, 600,000 pixels and 1,024 pixels per side. Compare the smallest digits at 100%.",
        "Lower Detail if adjacent strokes merge. Save PNG and check every letter against the original at the intended size.",
      ],
      question: "Can I recover an unreadable serial number?",
      answer: "No. Enlarging estimates detail. Use a sharper source to confirm a number you cannot already read.",
    },
  ];
  const byTool = Map.groupBy(tasks, task => SEARCH_PATHS[task.path][0]);
  return tasks.map(({ path, lede, steps, question, answer }) => {
    const [tool, h1] = SEARCH_PATHS[path];
    const siblings = byTool.get(tool);
    const next = (siblings.findIndex(task => task.path === path) + 1) % siblings.length;
    const command = path === "/local-subtitles"
      ? "transcribe input.wav --format srt -o captions.srt"
      : commands[tool];
    return {
      path, tool, h1, title: h1 + " | ToolDrawer", description: lede, lede,
      sections: [
        { h: "Try it with your own file or text", steps },
        { h: "Practice with a sample", p: [
          samples[tool],
          "Open [the built-in example](/" + tool + "#example) and try the sample before using your own material.",
        ] },
        { h: "Run the model from a terminal", p: [
          "With Node.js installed, use a fresh folder. Replace the example input with your own. The first run downloads the package and model.",
          "npx -y tooldrawer " + command,
        ] },
      ],
      faq: [
        { q: question, a: answer },
        { q: "Do I need an account?", a: "No. The browser tool runs on your device for free." },
        { q: "Can I use this with an assistant?", a: "See [setup instructions](/install). For private material, use this page directly. Your chat provider can receive anything you paste into chat." },
      ],
      related: [guides[tool], siblings[next].path],
    };
  });
}
