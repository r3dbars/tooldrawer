import { VOICE_COUNT } from "./guides.js";
import { SEARCH_PATHS } from "./search-paths.js";
import { DOWNLOAD_SIZE } from "./tools/drawers.js";
import { MAX_FILE_MB, MAX_RECORDING_MINUTES, MAX_VIDEO_MINUTES } from "./tools/limits.js";
import { QUICK_DOWNLOAD_SIZE } from "./tools/quick-voices.js";

// Task pages answer one search with the working tool on the page. Every claim
// here must stay true of the tool it opens: sizes come from DOWNLOAD_SIZE
// (src/tools/drawers.js), formats from src/guides.js, privacy from /privacy. Describe other products by behavior only, never by name.
// Text may hold internal links as [label](/path). Nothing else is markup.
// Sections hold paragraphs (p), an ordered how-to (steps), a bullet list (list) and a
// command or its output (code), in that order, then a closing paragraph (after).
export const SEARCH_PAGES = [
  {
    path: "/free-text-to-speech",
    tool: "voice",
    title: "Free Text to Speech, No Sign-Up | Download WAV | ToolDrawer",
    description:
      `Paste text, pick one of ${VOICE_COUNT} natural English voices and download the speech as a WAV file. Free, no account, and your text stays in your browser.`,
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
          `The first time you press Play, your browser downloads Kokoro 82M, an open speech model of ${DOWNLOAD_SIZE.voice}. Your browser keeps it, so later visits start faster.`,
          `Luna, Jasper, Rosie and Bruno use a smaller model, Kitten TTS Nano. Picking one starts its own download of ${QUICK_DOWNLOAD_SIZE}.`,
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
          `All ${VOICE_COUNT} voices speak English, with US and UK accents.`,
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
      `Turn a video script into a natural AI voiceover and download a WAV for your editor. ${VOICE_COUNT} English voices, no sign-up, and the script stays in your browser.`,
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
          `The first time you press Play, your browser downloads Kokoro 82M, an open speech model of ${DOWNLOAD_SIZE.voice}. The voiceover is generated in your browser, so your script is never sent to a server.`,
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
          `On first use, your browser downloads Moonshine Tiny, an open speech recognition model. The download is about ${DOWNLOAD_SIZE.transcribe}. Your browser keeps it for later visits. The model runs in this tab, so your recording is decoded and transcribed on your device.`,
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
          `Files up to ${MAX_FILE_MB} MB. Microphone recordings stop after ${MAX_RECORDING_MINUTES} minutes.`,
          "Background noise lowers accuracy. Cleaning the recording first [does not reliably help](/clean-before-transcribing).",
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
          "Switch Background between Dark and White. Look for missing petal tips and bits of the old background between petals. For a product photo, check narrow gaps like the inside of a mug handle.",
          "Choose Save transparent PNG. Place the file on a colored slide. The slide color should show through the gaps.",
        ],
      },
      {
        h: "Why nothing is uploaded",
        p: [
          `On first use, your browser downloads OR-MBG, an open background removal model. The download is about ${DOWNLOAD_SIZE.cutout}. It runs in this tab, so your photo never leaves your device. There is no account and no watermark.`,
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
      { q: "Can I get a white background instead?", a: "Yes. Pick White under Background, then choose Save with white background." },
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
    lede: "Reduce hum or hiss for free in your browser. Choose a recording up to 2 hours long, compare Original and Cleaned on a quiet word, then save a mono WAV.",
    sections: [
      {
        h: "Check that the voice still sounds clear",
        steps: [
          "Open [Clean Up Audio with a noisy recording](/clean-audio#example) and choose Clean the noisy clip sample. For your own recording, choose a WAV, MP3, M4A or video file your browser can decode.",
          "Press Play. Switch between Original and Cleaned as the speaker talks. Listen for the fan between words and for the first syllable after a pause.",
          "If a soft word fades or sounds muffled, keep the original. Otherwise select Cleaned, choose Save clean WAV and replay the file.",
        ],
      },
      {
        h: "What stays on your device",
        p: [
          `Your browser downloads about ${DOWNLOAD_SIZE["clean-audio"]} on first use. Your recording stays on your device. You can listen and save without an account.`,
        ],
      },
      {
        h: "What you keep",
        p: ["Save clean WAV gives you a 48 kHz mono recording. Leave Shorten pauses off to keep the original timing. Keep the source file too."],
      },
      {
        h: "Limits",
        list: [
          "Over 10 minutes or 200 MB, the browser needs to decode the sound in pieces. Leave several GB free for [long recordings](/long-interview-audio).",
          "Cleanup works best on steady noise. It cannot separate two people talking or remove room echo.",
          "For a song behind the speech, try [Remove Background Music](/remove-background-music).",
        ],
      },
    ],
    faq: [
      { q: "How can I remove background noise from audio for free?", a: "Choose your file in Clean Up Audio. Listen for less hiss between sentences and check that the first word after each pause is clear. Select Cleaned and choose Save clean WAV." },
      { q: "Do I need a separate noise sample?", a: "No. You can start with a recording where someone talks the whole time." },
      { q: "Can I remove background noise from a video?", a: "Choose a video with audio your browser can play, up to 2 hours long. Save the cleaned speech as a mono WAV. In your video editor, mute the original track and align the WAV with the start of the video. Leave Shorten pauses off to keep speech in sync." },
      { q: "Will my recording stay in stereo?", a: "No. Clean Up Audio exports one channel. Keep the original stereo file if you need separate channels for editing." },
      { q: "Can I get a transcript of the cleaned audio?", a: "For English clips up to 10 minutes and 200 MB, select Cleaned, open More options and choose Transcribe. For longer clips, [check the WAV size](/long-interview-audio) before opening it in Speech to Text." },
    ],
    related: ["/free-transcription", "/free-text-to-speech"],
  },
  {
    path: "/upscale-small-image",
    tool: "upscale",
    title: "Free Small Image Upscaler | Enlarge up to 4× | ToolDrawer",
    description:
      "Enlarge a small logo, icon or thumbnail up to 4× in your browser. Use images up to 600,000 pixels and 1,024 per side. Save a PNG without uploading.",
    h1: "Enlarge a small image up to 4×",
    lede: "Try a small JPG, PNG, WebP or HEIC. Check the edges at 100% before you save the PNG. The original can be up to 600,000 pixels, 1,024 pixels per side and 12 MB.",
    sections: [
      {
        h: "Enlarge a 240 × 160 photo for a slide",
        steps: [
          "Open [Image Upscaler with a small photo](/upscale#example) and choose Upscale the butterfly sample.",
          "Zoom in and drag the divider across the wing edges. Check that the outline is a single edge.",
          "Choose Save PNG at the full 4× size. Check the saved image properties for 960 × 640 pixels. For a smaller slide image, enter 480 in Export width to get 480 × 320.",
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
          "Zoom in and drag the divider to compare curves, thin lines and lettering.",
          "Keep the full 4× size or enter a smaller Export width. Check the height beside it and choose Save PNG.",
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
    path: "/remove-filler-words",
    tool: "edit-video",
    title: "Remove Filler Words From a Video Free, No Upload | ToolDrawer",
    description:
      "Cut ums, repeated words and long pauses from an English video by deleting them in the transcript. Preview every cut and save a new video. No upload.",
    h1: "Remove ums and pauses from a video",
    lede: `Choose an English video up to ${MAX_VIDEO_MINUTES} minutes long. Delete words in its transcript, preview the result and save a new video. Your original stays as it was.`,
    sections: [
      {
        h: "Try it on a clip with two ums",
        steps: [
          "Open [Remove Fillers & Pauses with the sample](/edit-video#example) and choose the sample. Your browser builds it from [this spoken update](/examples/speech/v1/af_heart-draft.mp3) by adding two ums and a two-second pause.",
          "Choose Clean up video to remove fillers and shorten pauses. The removed parts are crossed out and the new length appears above the transcript.",
          "Press Play. Check that “but I need two more days” still starts cleanly after the cut. Then choose Save video.",
        ],
      },
      {
        h: "Take out a sentence you said twice",
        steps: [
          "Find the first attempt in the transcript. Click its first word and the preview jumps there.",
          "Select the whole attempt, including any half-finished word at the end, and press Delete.",
          "Play from a few words earlier. If the join sounds abrupt, choose Undo and move the cut to a breath.",
        ],
      },
      {
        h: "Which ums it leaves in",
        p: [
          "Remove fillers skips a hesitation when cutting it could clip the word beside it or someone else’s voice. You can still select and delete it yourself. Pauses marked “review” also stay, because the picture changes during them.",
          "Speech recognition sometimes leaves an um out of the transcript. Listen through once before you publish.",
        ],
      },
      {
        h: "What to expect from the first run",
        list: [
          `The models download once, about ${DOWNLOAD_SIZE["edit-video"]}. Use Wi-Fi. Your browser keeps them for next time.`,
          "The words are read on your processor. A long video takes a while, so keep the tab open and the computer plugged in.",
          "Use Chrome on a computer. We have not tested it on phones yet, so don’t start the download on one. A browser without video encoding cannot save the result.",
          "It only removes parts. For captions, open the saved copy in [Add Captions](/add-captions).",
        ],
      },
    ],
    faq: [
      { q: "Is my video uploaded?", a: "No. The transcript, the preview and the new file are all made in your browser." },
      { q: "Will viewers see the cuts?", a: "Often, yes. When a speaker moves, a cut looks like a small jump. Covering it with a slide or a second shot is a job for a video editor." },
      { q: "What file do I get?", a: "An MP4 where the browser can make one, otherwise a WebM. The picture is encoded again so that cuts can land between key frames." },
      { q: "Can I only clean up the sound?", a: "Yes. [Clean Up Audio](/clean-audio) reduces steady noise and saves a WAV without changing the picture." },
    ],
    related: ["/remove-pauses-from-video", "/remove-background-noise"],
  },
  {
    path: "/remove-pauses-from-video",
    tool: "edit-video",
    title: "Cut Long Pauses From a Video Free | ToolDrawer",
    description:
      "Shorten long silences in an English talking-head video without uploading it. Preview every join, undo a bad cut, and save a new file. The original is unchanged.",
    h1: "Cut long pauses from a talking-head video",
    lede: `Choose an English talking-head clip of at most ${MAX_VIDEO_MINUTES} minutes in Chrome on a computer. Shorten pauses shrinks the long gaps after the transcript is ready. Breaths that are already brief stay.`,
    sections: [
      {
        h: "Shorten the gaps, then listen across each join",
        steps: [
          "Open [Remove Fillers & Pauses with the sample](/edit-video#example). The sample is built from [this spoken update](/examples/speech/v1/af_heart-draft.mp3) with a two-second gap added.",
          "Choose Shorten pauses on its own, not Clean up video, so ums stay in the transcript while the long silence shrinks.",
          "Play from a few words before each join. If a gesture is cut in half, choose Undo and leave that gap.",
        ],
      },
      {
        h: "When a pause should stay",
        list: [
          "A pause marked review stays, because the picture changes during it.",
          "A gap that is already short is left alone. Only the long ones shrink.",
          "If the sound has to match finished captions or a music bed, leave the timing as it is.",
        ],
      },
      {
        h: "What to expect from the first run",
        p: [
          `The models download once, about ${DOWNLOAD_SIZE["edit-video"]}. Use Wi-Fi and keep the tab open. Phones are untested, so start this on a computer that can encode video.`,
          "The tool only removes parts. After you save, [Add Captions](/add-captions) can put the words on the shorter copy.",
        ],
      },
    ],
    faq: [
      { q: "Does Shorten pauses also delete ums?", a: "No. That button only shrinks long silences. Remove fillers cuts ums. Clean up video does both." },
      { q: "Will a jump in the picture show?", a: "Often, yes, if the speaker moves during the gap. Cover a jump with a still or a second shot in a video editor." },
    ],
    related: ["/remove-filler-words", "/word-by-word-captions"],
  },
  {
    path: "/horizontal-to-vertical-video",
    tool: "reframe-video",
    title: "Turn a Horizontal Video Vertical Free, 9:16 | ToolDrawer",
    description:
      "Crop a 16:9 video to 9:16 without losing the person talking. The frame moves to whoever is speaking, and you can change any scene. Nothing is uploaded.",
    h1: "Turn a horizontal video vertical",
    lede: "A plain centre crop cuts people out when they sit to one side. This one finds the faces, works out who is talking and moves the frame to them. You check it before you save.",
    sections: [
      {
        h: "See it on two people talking",
        steps: [
          "Open [Reframe Video with the sample](/reframe-video#example) and choose the sample. Your browser draws a person on each side and gives them [this voice](/examples/speech/v1/af_heart-draft.mp3) and [this one](/examples/speech/v1/am_michael-draft.mp3).",
          "Press Play and watch the frame change sides when the other voice starts.",
          "Switch to Split screen to stack both people, then to Whole picture to see all of the wide clip over a blurred copy.",
        ],
      },
      {
        h: "Choose a layout for each scene",
        list: [
          "Follow speaker suits interviews, podcasts and calls where one person talks at a time.",
          "Split screen suits a quick back-and-forth between two faces. A scene that shows one person keeps following them.",
          "Whole picture suits slides, screen recordings and wide views, where cropping would cut off words or edges.",
        ],
      },
      {
        h: "What a crop does to the picture",
        p: [
          "A 9:16 frame taken from a 16:9 video keeps about a third of its width. A 1920 × 1080 original leaves a strip 608 pixels wide, which is then enlarged to 1080. It will look softer than the original.",
          "A 3840 × 2160 original leaves 1215 pixels, so nothing has to be enlarged. If your camera can film in 4K and you plan to post upright, use it.",
        ],
      },
      {
        h: "Check these before you post",
        list: [
          "Two people talking at once, laughter off camera, and faces turned away. These are where the wrong person is most likely to be followed.",
          "Text burned into the original. A crop can slice through a name or a logo near the edge.",
          "The first second after each cut. Step through them with the cut keys.",
        ],
      },
    ],
    faq: [
      { q: "Does it shorten the video or pick the best part?", a: "No. The vertical copy runs as long as the original. Trim it before or after in another app, or cut words first in [Remove Fillers & Pauses](/edit-video)." },
      { q: "What size is the file?", a: "Normally an MP4 at 1080 × 1920 from a 1080p or larger video, and 720 × 1280 from a 720p one. A browser that can’t make an MP4 saves a WebM." },
      { q: "Can it go from vertical to horizontal?", a: "No. It only takes videos that are wider than 9:16." },
    ],
    related: ["/vertical-video-9-16", "/remove-filler-words"],
  },
  {
    path: "/vertical-video-9-16",
    tool: "reframe-video",
    title: "Crop a Video to 9:16 Vertical Free | ToolDrawer",
    description:
      "Take a 16:9 clip and save a 9:16 copy that follows the speaker. Check each scene, then export 1080 by 1920 when the source is large enough. No upload.",
    h1: "Crop a wide video to 9:16",
    lede: `A 16:9 frame is too wide for a phone. This crop keeps the person talking inside a 9:16 window. You check every scene before Save video. Clips can be ${MAX_VIDEO_MINUTES} minutes at most.`,
    sections: [
      {
        h: "See the 9:16 window on two speakers",
        steps: [
          "Open [Reframe Video with the sample](/reframe-video#example). One person sits on each side, reading [this voice](/examples/speech/v1/af_heart-draft.mp3) and [this one](/examples/speech/v1/am_michael-draft.mp3).",
          "Press Play. The 9:16 frame should move when the other voice starts.",
          "Pick Follow speaker for one person at a time, Split screen to stack two faces, or Whole picture for slides and screen recordings.",
        ],
      },
      {
        h: "How large the 9:16 file is",
        p: [
          "From 1080p or larger, the usual save is 1080 × 1920. From 720p it is 720 × 1280. A browser that cannot write MP4 saves WebM.",
          "A 1920 × 1080 source leaves a strip about 608 pixels wide, then enlarges it, so the upright copy looks softer. A 3840 × 2160 source leaves about 1215 pixels, so nothing has to be enlarged.",
        ],
      },
      {
        h: "What this crop does not do",
        list: [
          "It does not pick highlights or change the length. Trim first in [Remove Fillers & Pauses](/edit-video) if you need a shorter clip.",
          "It does not add captions. Open the upright copy in [Add Captions](/add-captions) after you save.",
          `The models download once, about ${DOWNLOAD_SIZE["reframe-video"]}. Chrome on a computer only. Phones are untested.`,
        ],
      },
    ],
    faq: [
      { q: "Can I post a 9:16 file from a 1080p camera?", a: "Yes. Expect a softer picture, because most of the width is discarded and the rest is enlarged to 1080. Film in 4K when you know you will crop." },
      { q: "What if two people talk at once?", a: "Follow speaker can pick the wrong face. Step through that scene and choose the person, or switch that scene to Split screen." },
    ],
    related: ["/horizontal-to-vertical-video", "/remove-filler-words"],
  },
  {
    path: "/word-by-word-captions",
    tool: "add-captions",
    title: "Add Word-by-Word Captions to a Video | ToolDrawer",
    description: "Make a video readable with the sound off. Highlight the current word or show one word at a time. Save a copy with the captions on the picture.",
    h1: "Show each word as it’s spoken",
    lede: "Choose a video with English speech in Chrome on a computer. Your browser finds each word and when it starts. Pick a style while the clip plays.",
    sections: [
      { h: "Check a line in the sample", steps: [
        "Choose Try a sample and press Play to hear [the podcast clip](/examples/podcast.mp3). Watch for the word “podcast” and the pause after “closet.”",
        "Switch from One word to Highlight. Read the sentence with the sound off. If it goes by too quickly, try Classic to keep a phrase in view.",
        "Open Edit text and type directly in a line. Press its timestamp to hear the line again. Check names and numbers before saving.",
      ] },
      { h: "Keep a copy with captions", steps: [
        "Press Save video. The browser writes the text onto the picture and keeps the sound. This can take a while for a long recording.",
        "Open the saved MP4 or WebM in another player. Look at the last line and check that the words still match the voice.",
        "For subtitles viewers can switch off, make a [separate SRT file](/local-subtitles) instead.",
      ] },
    ],
    faq: [
      { q: "Do I have to transcribe again to change the color?", a: "No. Pick another color while the preview is open and save a second copy." },
      { q: "Should I cut the video first?", a: "Yes. Save the shorter copy from [Remove Fillers & Pauses](/edit-video) and caption that copy so the words follow the new timing." },
    ],
    related: ["/add-captions-to-video", "/remove-filler-words", "/local-subtitles"],
  },
  {
    path: "/add-captions-to-video",
    tool: "add-captions",
    title: "Add Captions to a Video Free, No Upload | ToolDrawer",
    description:
      "Burn English captions onto a video in your browser. Pick a style, fix names, then save a copy with the words on the picture. Nothing is uploaded.",
    h1: "Add captions to a video",
    lede: `Open Chrome on a computer and choose an English clip of at most ${MAX_VIDEO_MINUTES} minutes. The words appear on the picture. Save video writes a new file and leaves the original alone.`,
    sections: [
      {
        h: "Burn the words onto the picture",
        steps: [
          "Open [Add Captions with the sample](/add-captions#example) and press Play. Watch [the English clip](/examples/podcast.mp3) with the sound off and read the line as it appears.",
          "Try One word, Highlight, Karaoke, Stack, Editorial and Classic. Gold, Mint, Pink, Sky and White only change the colour.",
          "Open Edit text, fix a name or number, press that line’s timestamp to hear it, then choose Save video.",
        ],
      },
      {
        h: "What stays visible after you save",
        p: [
          "The new MP4 or WebM has the captions drawn on every frame. Viewers cannot hide them. For a file people can turn off, make a [separate SRT](/local-subtitles) instead.",
          `The speech model downloads once, about ${DOWNLOAD_SIZE["add-captions"]}. Later visits reuse it. A matching timed-words JSON next to the video skips that listen.`,
        ],
      },
      {
        h: "Limits of burned-in captions",
        list: [
          "English speech only, in Chrome on a computer.",
          `Clips longer than ${MAX_VIDEO_MINUTES} minutes are refused before work starts.`,
          "Large videos may save at a lower resolution. Watch the last line of the saved copy before you post.",
        ],
      },
    ],
    faq: [
      { q: "Can I caption a video I already shortened?", a: "Yes. Save the shorter copy from [Remove Fillers & Pauses](/edit-video) first, then caption that file so the words follow the new timing." },
      { q: "Do the captions leave my computer?", a: "No. The words are found and drawn in this tab. See the [privacy policy](/privacy)." },
    ],
    related: ["/word-by-word-captions", "/remove-filler-words"],
  },
  {
    path: "/find-video-moments",
    tool: "find-moments",
    title: "Find Moments in a Video by Text or Photo | ToolDrawer",
    description: "Search a long video by describing a scene, dropping a reference photo or finding highlights. Jump to timestamps and export clips on your device.",
    h1: "Find moments in a video",
    lede: "Choose a video and type what you want to see, such as “a red shoe”. You get the times where it appears, and you can save each one as a clip or a picture.",
    sections: [
      {
        h: "Search the sample clip in seconds",
        steps: [
          "Open [Find Video Moments with the sample](/find-moments#example) and pick the sample clip. Your browser looks through the pictures once, so each search after that is quick.",
          "Describe something you would see, or add a photo like [this studio image](/examples/studio.webp).",
          "Click a match to go to that moment. Choose how long the clip should be and save it.",
        ],
      },
      {
        h: "When visual search works best",
        list: [
          "Objects, clothing, slides, whiteboards and changes of camera are the easiest to find.",
          "Not sure what to look for? Best moments picks the places where the picture changes most.",
        ],
      },
    ],
    faq: [
      { q: "Does it understand spoken dialogue?", a: "Visual search matches what appears in the frames. To search by spoken words, transcribe the file first with [Speech to Text](/transcribe)." },
      { q: "Can I turn a found clip into a vertical short?", a: "Yes. Export the matching clip, then open it in [Reframe Video](/reframe-video) and [Add Captions](/add-captions)." },
    ],
    related: ["/find-video-highlights", "/horizontal-to-vertical-video"],
  },
  {
    path: "/find-video-highlights",
    tool: "find-moments",
    title: "Find Video Highlights Free, No Upload | ToolDrawer",
    description:
      "Scan a video on your device and jump to the standout moments. Best moments ranks visual shifts without a query. Save a clip or a JSON list of times.",
    h1: "Find highlight moments in a video",
    lede: `Index a clip of at most ${MAX_VIDEO_MINUTES} minutes once in this tab. Best moments then lists the energetic cuts. Click a card to jump there, then Save clip or Save JSON.`,
    sections: [
      {
        h: "Let Best moments pick the cuts",
        steps: [
          "Open [Find Video Moments with the sample](/find-moments#example) and pick the sample clip. Your browser scans the frames locally.",
          "Leave Best moments pressed. You should see gold markers and a count such as “best moments found”.",
          "Click a card or a gold pin to jump there. Widen or shrink the window, then Save clip for an MP4 or Save JSON for the times.",
        ],
      },
      {
        h: "What “best” actually ranks",
        list: [
          "Visual shifts: a new slide, a cut, a prop entering the frame, a camera move.",
          "Energetic stretches of picture and sound, not a judgment of which joke landed.",
          "Spoken lines are not searched. To hunt a phrase, type it after the index is ready, or transcribe first with [Speech to Text](/transcribe).",
        ],
      },
      {
        h: "Reuse the index",
        p: [
          `The model downloads once, about ${DOWNLOAD_SIZE["find-moments"]}. After the first scan, a new query or a [reference photo](/examples/studio.webp) re-ranks in this tab without scanning again.`,
          "Save JSON keeps the timestamps. You can search the same footage later without waiting through it.",
        ],
      },
    ],
    faq: [
      { q: "Does Best moments read the dialogue?", a: "No. It ranks what the picture does. Type a visual phrase, or transcribe the file, if you need the words." },
      { q: "Can I post a highlight as a 9:16 short?", a: "Save clip, then open that MP4 in [Reframe Video](/reframe-video). Caption it after the crop so the words match the upright picture." },
    ],
    related: ["/find-video-moments", "/vertical-video-9-16"],
  },
  {
    path: "/who-is-speaking",
    tool: "identify-speakers",
    title: "Identify Speakers in Audio or Video Free | ToolDrawer",
    description: "Find who spoke when in a meeting, interview or podcast. Label up to eight speakers, review overlapping turns and save JSON, SRT, VTT or TXT locally.",
    h1: "See who spoke when in a recording",
    lede: "See who spoke when in a meeting for free. Choose a recording with up to eight voices, replay a turn to check the speaker and save the timeline as text.",
    sections: [
      {
        h: "Check who answered a question",
        steps: [
          "Choose your recording or open [Identify Speakers](/identify-speakers#example) and select Try a sample. In the sample, [one voice](/examples/speech/v1/af_heart-draft.mp3) alternates with [another](/examples/speech/v1/am_michael-draft.mp3).",
          "Select a colored bar to hear that turn. In a meeting, play the question and the reply, especially if the answer starts before the question ends.",
          "Name the voices you recognize. If just one reply has the wrong label, change the speaker on that row. Choose Save TXT for a list of times and speakers.",
        ],
      },
      {
        h: "What the times tell you",
        list: [
          "A line like “00:12 - 00:17 Guest” marks five seconds of speech. Save JSON if you also want each speaker’s total speaking time.",
          "Two bars can overlap. Brief interruptions and similar voices can lead to a wrong label. Replay the exchange before quoting anyone.",
          `Choose one audio or video file up to ${MAX_FILE_MB} MB. Your browser needs to be able to decode the sound.`,
        ],
      },
    ],
    faq: [
      { q: "How can I see who spoke when in a meeting for free?", a: "Open the recording in Identify Speakers. It groups turns by voice on your device without an account. You can keep labels like Speaker 1 or type a name once for all that speaker’s turns." },
      { q: "Will the timeline include what people said?", a: "On its own it shows speakers and times. To include the words, [attach a timed transcript](/identify-speakers-in-audio) from the same recording." },
    ],
    related: ["/identify-speakers-in-audio", "/free-transcription"],
  },
  {
    path: "/identify-speakers-in-audio",
    tool: "identify-speakers",
    title: "Identify Speakers in Audio Free, No Upload | ToolDrawer",
    description:
      "Label who spoke when in a WAV, MP3 or M4A on your device. Hear a short sample per voice, type names, and save JSON, SRT, VTT or TXT. Up to eight people.",
    h1: "Identify speakers in an audio recording",
    lede: "Label interview speakers for free on your device. Play a sample of each voice, type a name and attach a timed transcript if you want the words too.",
    sections: [
      {
        h: "Label the host and guest in an interview",
        steps: [
          "Choose a WAV, MP3 or M4A. Press Play beside each speaker to hear up to three seconds. Type Host for the interviewer and Guest for the other voice.",
          "Check a second answer from the guest. If two labels sound alike, replay both. Use Merge into… only if they belong to the same person.",
          "Choose Save TXT for a list of turns or Save JSON for the full timeline. To include dialogue, attach the transcript before saving.",
        ],
      },
      {
        h: "Add names to subtitles",
        p: [
          "Choose Attach transcript and select a timed SRT, VTT or JSON file from the same edit. Plain TXT has no timing. For English speech, you can [make an SRT on your computer](/local-subtitles).",
          "Attaching a transcript resets individual turn corrections. Check the speaker changes afterward, then choose Save SRT or Save VTT. An SRT line might read “Guest: We open at noon.”",
        ],
      },
      {
        h: "Recording limits",
        list: [
          `The first use downloads about ${DOWNLOAD_SIZE["identify-speakers"]}. Choose one recording up to ${MAX_FILE_MB} MB with up to eight speakers.`,
          "Similar voices can be mixed up. If a song drowns out the guest, try the voice WAV from [Remove Background Music](/remove-music).",
        ],
      },
    ],
    faq: [
      { q: "Can I identify speakers in an audio file for free?", a: "Yes. Identify Speakers groups turns by voice in your browser without an account. It cannot identify someone by name. You supply the names or roles." },
      { q: "Why do my subtitles show only speaker names?", a: "The recording supplies the voices and times. Attach a transcript with matching timestamps, then save the subtitles again to include the dialogue." },
    ],
    related: ["/who-is-speaking", "/free-transcription"],
  },
  {
    path: "/remove-background-music",
    tool: "remove-music",
    title: "Remove Background Music from Audio Free | ToolDrawer",
    description: "Separate speech from background music for free in your browser. Compare the voice and backing track with the original, then save either as a stereo WAV.",
    h1: "Remove background music and keep the voice",
    lede: "Separate speech from music for free in your browser. Choose a file up to 200 MB, listen to each track and save either one as a stereo WAV.",
    sections: [
      {
        h: "Check a podcast intro over music",
        steps: [
          "Choose a WAV, MP3 or M4A, or select Try a sample in [Remove Background Music](/remove-music#example). The sample mixes [this voice](/examples/speech/v1/af_heart-draft.mp3) with music.",
          "Play Original where the host starts talking. Switch to Voice only to check the first words, then listen for any missing syllables on Music only.",
          "Choose Save voice WAV for the narration or Save music WAV for the backing track. Each button saves a separate 44.1 kHz stereo file.",
        ],
      },
      {
        h: "What may still come through",
        list: [
          "Singing can stay with the spoken voice. If the host talks over a chorus, listen to that section before using the result.",
          "For a fan, hum or hiss behind speech, use [Clean Up Audio](/clean-audio).",
        ],
      },
    ],
    faq: [
      { q: "How do I remove background music from audio for free?", a: "Open the clip in Remove Background Music and choose Voice only to hear the speech. Choose Save voice WAV to keep that track. No upload or account is required." },
      { q: "How much audio can I separate at once?", a: "Choose one file up to 200 MB. The time limit is 15 minutes on desktop and 5 minutes on phones, tablets and narrow browser windows." },
      { q: "Can I transcribe just the voice?", a: "Yes. Select Voice only, open More options and choose Transcribe for English speech. Check the words where the music was loudest." },
    ],
    related: ["/remove-music-from-video", "/remove-background-noise"],
  },
  {
    path: "/remove-music-from-video",
    tool: "remove-music",
    title: "Remove Music From a Video Free, Keep Voice | ToolDrawer",
    description:
      "Strip a soundtrack from a video in your browser and keep the spoken track as a stereo WAV. Compare Voice only with Original at the same second. No upload.",
    h1: "Remove music from a video and keep the voice",
    lede: "Extract dialogue from a video for free. Save the voice as a stereo WAV, then replace the original sound in your video editor. This page saves audio only.",
    sections: [
      {
        h: "Replace the sound in a narrated video",
        steps: [
          "Choose an MP4, MOV or WebM with audio your browser can decode. Try the section where the music swells under the narration.",
          "Press Play and switch between Original and Voice only. If a quiet word drops out, keep the original sound for that line.",
          "Choose Save voice WAV. In your editor, line up the WAV with the start of the clip and mute the original track. Check lip sync near both ends before exporting the video.",
        ],
      },
      {
        h: "File and time limits",
        p: [
          "Choose a file up to 200 MB. Clips can run for 15 minutes on a desktop or 5 minutes on a phone, tablet or narrow screen.",
          "If the picture makes a short clip too large, export just its audio from the editor. Keep the silence at the start so the new track lines up.",
        ],
      },
      {
        h: "What happens to the voice",
        list: [
          `The first download is about ${DOWNLOAD_SIZE["remove-music"]}. Your browser separates vocals from instruments, so a singer can still be audible alongside the narrator.`,
          "For a clip with several people talking, open the voice WAV in [Identify Speakers](/identify-speakers) to label their turns.",
        ],
      },
    ],
    faq: [
      { q: "Can I remove music from a video for free and keep the dialogue?", a: "Yes. Remove Background Music runs on your device without an account. Choose Save voice WAV to get 44.1 kHz stereo audio, then add it to the video in your editor." },
      { q: "Why can I still hear the song in my edit?", a: "Play the saved WAV by itself. If it sounds clear, mute the video’s original audio. If the WAV still has music in it, the separation was incomplete." },
    ],
    related: ["/remove-background-music", "/who-is-speaking"],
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

// Practical guides. Each one answers a single job with the tool's own limits,
// commands we ran and results we measured on synthetic input (December 2026,
// Apple M5 Max, terminal version). Do not reuse a paragraph between guides:
// tests/search-pages.test.mjs fails when a guide is mostly shared text.
function workflowPages() {
  const main = {
    voice: "/free-text-to-speech",
    transcribe: "/free-transcription",
    "clean-audio": "/remove-background-noise",
    cutout: "/remove-background",
    upscale: "/upscale-small-image",
    "edit-video": "/remove-filler-words",
    "reframe-video": "/horizontal-to-vertical-video",
    "find-moments": "/find-video-moments",
    "identify-speakers": "/who-is-speaking",
    "remove-music": "/remove-background-music",
  };
  const guides = {
    "/podcast-intro": {
      description: "Clean a podcast interview and make a spoken intro for free. Save both WAV files, then join them with a short pause using an editor or ffmpeg.",
      lede: "Clean the interview here. Make a separate intro in Text to Speech. Both tools are free and run on your device. Join the two WAV files in an editor or with ffmpeg.",
      sections: [
        { h: "Prepare the two clips", steps: [
          "Choose an interview up to 2 hours long. Compare Original and Cleaned during the quietest answer. Select Cleaned and choose Save clean WAV.",
          "In [Text to Speech](/voice), try a short English introduction like “Today we meet the baker who starts work at midnight.” Press Play and listen for the last word.",
          "Save the intro as a WAV. For the command below, name the files intro.wav and interview-clean.wav.",
        ] },
        { h: "Join them with ffmpeg", p: [
          "The cleaned interview is 48 kHz mono. This command matches the intro to that sample rate, adds 0.6 seconds of silence and joins the two.",
        ], code: 'ffmpeg -i intro.wav -i interview-clean.wav -filter_complex "[0]aresample=48000,apad=pad_dur=0.6[a];[a][1]concat=n=2:v=0:a=1[m]" -map "[m]" episode.wav',
          after: "A 2.25-second intro, the pause and a 12-second interview gave us one 48 kHz file lasting 14.85 seconds." },
      ],
      faq: [
        { q: "How can I add a spoken intro to my podcast for free?", a: "Save the narration from Text to Speech and the interview from Clean Up Audio. Join the two WAV files with ffmpeg. Play the transition in episode.wav to check the pause and volume." },
        { q: "How loud should the intro be?", a: "Play the last sentence of the intro and the first answer at one volume. If you reach for the volume control, adjust the intro in your editor before joining them." },
        { q: "When do I add music?", a: "After cleaning the interview. Noise reduction can distort the music." },
      ],
    },
    "/video-dialogue": {
      description: "Reduce noise in video dialogue for free. Keep the original timing, save a mono WAV and replace the camera sound in an editor or with ffmpeg.",
      lede: "Choose a video up to 2 hours long. Leave Shorten pauses off to keep speech in sync. Cleanup is free and gives you a WAV to put back under the picture.",
      sections: [
        { h: "Replace the camera sound in an editor", steps: [
          "Compare Original and Cleaned on a quiet line. Select Cleaned and choose Save clean WAV.",
          "Line the WAV up with the start of the original audio in your editor. Mute the camera track.",
          "Watch for the lips closing on a word like “map” near the start and again near the end. If both match, export the video.",
        ] },
        { h: "Swap the sound without an editor", p: ["For a video called clip.mp4 and a cleaned track called clip-clean.wav, run this ffmpeg command in their folder. It copies the picture and encodes only the new sound."],
          code: "ffmpeg -i clip.mp4 -i clip-clean.wav -map 0:v -map 1:a -c:v copy -c:a aac final.mp4",
          after: "The first map takes the picture from the video. The second takes the sound from the WAV. In our test both came out 12.0 seconds long." },
        { h: "What changes in the sound", p: ["The WAV is mono. If a car passes from left to right, that movement is gone. Keep the camera track for shots where the direction of a sound matters."] },
      ],
      faq: [
        { q: "How can I clean up video dialogue for free without losing sync?", a: "Use Clean Up Audio to reduce steady noise on your device. Keep every pause, including the silence before the first word. Replace the sound with the cleaned WAV and check the last line for drift." },
        { q: "Why do I hear the voice twice?", a: "Mute the camera track and play the WAV alone. If you still hear a room echo, noise reduction cannot reliably remove it." },
        { q: "What if my video will not open here?", a: "The browser has to decode its sound. Export the audio from your editor as WAV, MP3 or M4A and choose that file." },
      ],
    },
    "/fan-noise": {
      description: "Reduce fan noise behind a voice in your browser. See how much noise was left between words at four loudness levels, and which sounds stay.",
      lede: "Reduce steady fan noise for free in your browser. Listen during a pause, then check the end of a word like “six” before you save. Cleanup can soften the final sound.",
      sections: [
        { h: "What was left in the pauses", p: ["We mixed fan noise into 23 seconds of synthetic speech and measured the sound between words. 0 dBFS is as loud as a file can go. Lower numbers are quieter."], list: [
          "Fan 20 dB quieter than the voice: -41 dBFS before, -109 after.",
          "Fan 10 dB quieter: -31 before, -91 after.",
          "Fan 5 dB quieter: -26 before, -82 after.",
          "Fan as loud as the voice: -21 before, -58 after.",
        ] },
        { h: "Other sounds in the same test", list: [
          "Mains hum went to silence.",
          "Hiss fell from -31 to -81 dBFS, traffic from -33 to -76 and keyboard clicks from -32 to -102.",
          "A second person talking was still audible. Cleanup cannot isolate one voice from another.",
        ] },
        { h: "Check a soft word", steps: [
          "Find a word that ends in s, f or x, such as “six”, right before a pause.",
          "Play it on Original and on Cleaned. The fan can hide that last sound, and cleaning can take it away.",
          "If the word is intact, select Cleaned and choose Save clean WAV. If the ending is missing, keep the original for that sentence.",
        ], after: "To hear the difference first, play [a noisy clip](/examples/original.mp3) and [the same clip cleaned](/examples/clean.mp3)." },
      ],
      faq: [
        { q: "Can I reduce fan noise in a recording for free without a noise sample?", a: "Yes. Choose the recording in Clean Up Audio, even if the fan runs under every word. Compare the same pause on Original and Cleaned to hear how much hum remains." },
        { q: "What if the fan still masks the voice?", a: "If you can record again, move the microphone closer to the speaker and away from the airflow. Test one sentence before recording the whole interview." },
      ],
    },
    "/shorten-podcast-pauses": {
      description: "Shorten quiet gaps between sentences in a podcast for free. Preview the cuts, undo them or save a shorter WAV. Use the terminal to set your own pause length.",
      lede: "Trim pauses for free in clips up to 10 minutes and 200 MB. A quiet gap of 0.9 seconds or more becomes 0.45 seconds. Shorter gaps stay.",
      sections: [
        { h: "What gets cut", p: ["We tested five lengths of silence between two sounds. The quiet at the start and end of each clip stayed in place."], list: [
          "Gaps of 0.5 and 0.8 seconds stayed the same.",
          "A 0.9-second pause shrank to 0.45 seconds.",
          "Both the 2-second and 4-second gaps also shrank to 0.45 seconds. The longer gap saved 3.55 seconds.",
        ] },
        { h: "Shorten and check", steps: [
          "Choose a podcast clip. Wait for the cleaned version, then open More options.",
          "Choose Shorten pauses. The page shows how many seconds it saved.",
          "Play across the longest pause. Choose Undo if the answer now sounds rushed. Otherwise select Shortened and choose Save shortened WAV.",
        ] },
        { h: "Choose your own lengths", p: ["The terminal version takes both numbers in milliseconds. This one cuts gaps of 0.6 seconds or more down to 0.25."],
          code: "npx -y tooldrawer clean-audio episode.wav --shorten-pauses --min-ms 600 --keep-ms 250 -o episode-tight.wav" },
      ],
      faq: [
        { q: "How can I shorten long pauses in a podcast for free?", a: "Use Shorten pauses in Clean Up Audio to trim quiet gaps between voices on your device. For example, a two-second pause becomes 0.45 seconds, saving 1.55 seconds." },
        { q: "Why was nothing cut?", a: "A gap counts only if it is quiet after cleaning. Music, laughter or a second voice can keep it above that threshold." },
        { q: "When should I leave pauses in?", a: "When the sound has to match something else, such as a video, finished captions or music. Everything after a shortened gap moves earlier." },
      ],
    },
    "/clean-before-transcribing": {
      description: "Does noise removal improve transcription? In our 12-clip test it barely changed the total and sometimes added errors. See the counts, then try your clip.",
      lede: "Transcribe the original first. You can try cleanup for free if words are missing. In our 12-clip test, errors fell from 157 to 151 overall but rose on some clips.",
      sections: [
        { h: "Word errors before and after cleaning", p: ["We added noise to 12 synthetic clips, 196 words in total, and counted wrong, missing and extra words."], list: [
          "Fan 10 dB quieter than the voice: 9 errors, then 12 after cleaning.",
          "Fan 5 dB quieter: 20, then 25.",
          "Fan as loud as the voice: 66, then 55.",
          "Hiss 10 dB quieter: 12, then 11.",
          "Hiss 5 dB quieter: 16, then 14.",
          "Hiss as loud as the voice: 34 both times.",
        ], after: "Differences of a few words can come from the clips themselves. The one clear gain came when the fan was as loud as the voice." },
        { h: "Compare both on your own clip", steps: [
          "Choose an English excerpt up to 10 minutes and 200 MB. Run it through [Speech to Text](/transcribe) and choose Download TXT.",
          "Clean the same excerpt here. Select Cleaned, open More options and choose Transcribe. Save the second TXT with a different name.",
          "Replay disagreements against the original. If one version says “fifteen” and the other says “fifty”, check the number before keeping either one.",
        ] },
      ],
      faq: [
        { q: "Can I clean up noisy audio and transcribe it for free?", a: "Yes. Clean Up Audio can send the cleaned clip directly to Speech to Text on your device. Try it when a loud fan masks whole sentences. The browser transcribes English and saves plain text." },
        { q: "Why can clearer audio give a worse transcript?", a: "Soft sounds such as s, f and t can resemble hiss. Cleaning can remove some of them along with the noise. Listen for the missing sound in the original." },
      ],
    },
    "/long-interview-audio": {
      description: "Clean a recording of up to 2 hours in your browser. Plan for about 346 MB of WAV per hour and see what to check when the file is done.",
      lede: "Clean up to 2 hours of interview audio for free without uploading it. The saved WAV takes about 346 MB per hour. Leave several GB of space for playback and export.",
      sections: [
        { h: "How big the files get", p: ["The export is 48 kHz mono at 16 bits, which is 5.76 MB a minute however large the source was."], list: [
          "10 minutes: 58 MB",
          "30 minutes: 173 MB",
          "1 hour: 346 MB",
          "2 hours: 691 MB",
        ], after: "While you compare, the browser also keeps an original and a cleaned copy. For 2 hours those two take about 1.4 GB." },
        { h: "Check the result without hearing all of it", steps: [
          "Try a five-minute excerpt with the quietest guest first. Compare a soft answer on Original and Cleaned.",
          "Choose the whole interview and keep the tab open. When it finishes, select Cleaned and choose Save clean WAV.",
          "In the saved file, play the first question, an answer near the middle and the last ten seconds. The length should match the source.",
        ] },
      ],
      faq: [
        { q: "Can I clean a two-hour interview for free in my browser?", a: "Yes, if your browser can decode the recording in pieces and has enough storage. Clean Up Audio saves about 691 MB for two hours of speech. You can keep the WAV without an account." },
        { q: "Why did a short clip work but the interview failed?", a: "Above 10 minutes or 200 MB, some browsers cannot stream the audio from your file. Split the interview at a natural break and clean each part." },
        { q: "Can I transcribe the full interview?", a: `Shorten pauses and Transcribe are offered up to 10 minutes and 200 MB. For longer recordings, open the WAV in [Speech to Text](/transcribe). Its ${MAX_FILE_MB} MB limit fits about 90 minutes of this WAV. Split a two-hour interview into two one-hour files first.` },
      ],
    },
    "/clean-voice-memo": {
      description: "Clean a noisy voice memo and listen again to the word you missed. What cleanup can bring out, what it cannot, and how big the saved WAV will be.",
      lede: "Clean a voice memo for free on your device. Switch between Original and Cleaned at the word you missed. Leave Shorten pauses off so your timestamps still match.",
      sections: [
        { h: "What cleaning can bring out", list: [
          "A voice over steady sound. With traffic behind it, the noise between words fell from -33 to -76 dBFS in our test.",
          "A quiet voice, once the noise is gone. Cleaning does not turn the voice up, but you can turn up the volume without also raising the hiss.",
        ] },
        { h: "What it cannot", list: [
          "A word covered by a bump, a cough or a slammed door.",
          "One of two people talking at the same time.",
          "Room echo, or the dull sound of a phone in a pocket.",
        ] },
        { h: "Find the hard word", steps: [
          "Choose the memo and start two seconds before the unclear word. For an address at 0:18, start at 0:16.",
          "Play both versions with headphones. Listen for the last digit of the house number.",
          "If the number is clearer, select Cleaned and choose Save clean WAV. If you still cannot tell, confirm the address with the speaker.",
        ] },
      ],
      faq: [
        { q: "How can I make a noisy voice memo clearer for free?", a: "Choose the memo in Clean Up Audio to reduce steady hiss or traffic. Play the unclear phrase on both versions. Cleanup cannot bring back a word the microphone missed." },
        { q: "Can I keep the memo as an M4A?", a: "You can open an M4A your browser can decode. The cleaned copy is a mono WAV, about 5.8 MB a minute. Keep the original M4A or convert the WAV in an audio editor." },
      ],
    },
    "/meeting-action-items": {
      description: "Transcribe a meeting and pull out the promises. Phrases to search for, a worked example with its mistakes, and a command that lists them.",
      lede: "Transcribe the meeting, then search the text for the words people use to promise something, such as “I will” and “I'll”. The transcript does not name speakers, so replay each one.",
      sections: [
        { h: "Phrases to search for", list: [
          "Promises: “I will”, “I'll”, “I can take”, “leave it with me”",
          "Dates: “tomorrow”, “next week”, “by the”, “before”",
          "Decisions: “let's go with”, “we agreed”, “so the plan is”",
          "Loose ends: “who is”, “can someone”, “let me check”",
        ] },
        { h: "A worked example", p: [
          "We made a 25 second meeting with three preset voices and transcribed it. Searching for “I will” and “I'll” found every promise.",
        ], list: [
          "“I will send the final file by Freddy.”",
          "“I'll call the caterer tomorrow morning.”",
          "“Then I'll update the budget by the 12th.”",
        ], after: "The first speaker said Friday. A search for “Friday” would have missed it, so search for the promise and check the date by ear." },
        { h: "List the promises from a saved transcript", p: ["On a Mac or Linux, this prints each sentence that holds one."],
          code: "grep -oiE '[^.?!]*(I will|I.ll|we will|we.ll)[^.?!]*[.?!]' meeting.txt" },
      ],
      faq: [
        { q: "Does it say who made the promise?", a: "No. Replay the line and add the name yourself. If two voices sound alike, ask before you assign the task." },
        { q: "Can I record the meeting here?", a: `Yes, up to ${MAX_RECORDING_MINUTES} minutes. Tell everyone first. Longer meetings can be recorded elsewhere and opened as a file of up to ${MAX_FILE_MB} MB.` },
      ],
    },
    "/verify-voice-memo": {
      description: "Transcribe a voice memo and check the house number. In our test 108 of 112 spoken numbers were right, and every mistake was 18 or 80.",
      lede: "Transcribe the memo, then replay the number before you use it. In our test 108 of 112 house numbers came out right. All four mistakes were eighteen or eighty.",
      sections: [
        { h: "Which numbers went wrong", p: [
          "Eight preset voices read “The address is 18 Harbor Lane” with fourteen numbers, from thirteen to ninety.",
          "“Fifteen” and “fifty” were never confused. “Eighteen” became “a teen” twice and “eighty” became “A. T.” twice. So a transcript with no number where you expect one is a hint to listen for 18 or 80.",
        ] },
        { h: "Hear the difference", list: [
          "Fifteen, sixteen, eighteen: the weight falls on the end, and the word finishes with an n.",
          "Fifty, sixty, eighty: the weight falls on the start, and the word is shorter.",
        ] },
        { h: "Check the whole address", steps: [
          "Find the street name in the transcript and play from the sentence before it.",
          "Keep listening for a correction, such as “sorry, the next one along”.",
          "Look the address up on a map. If that number does not exist on that street, ask.",
        ] },
      ],
      faq: [
        { q: "What if I still cannot tell?", a: "Send the two readings back and let the person pick, for example “18 or 80 Harbor Lane?”" },
        { q: "Will it spell the street name right?", a: "Common words, yes. An unusual name is written the way it sounds, so take the spelling from the map." },
      ],
    },
    "/interview-quote": {
      description: "Find a quote in an interview transcript and check it against the audio. In our test the transcript twice turned “can” into “can't”.",
      lede: "Find the line in the transcript, then replay it before you quote it. In our test of 48 short sentences, “I can approve the budget” became “I can't approve the budget” twice.",
      sections: [
        { h: "Listen for these", list: [
          "“Can” and “can't”. “Should” and “shouldn't”, “did” and “didn't” came through right in our test, so this pair deserves the most care.",
          "Ums and restarts. The transcript kept “um” and a repeated “I, I”. Decide whether your quote should.",
          "Tone. “That was a great show!” came back with a full stop. Punctuation is a guess, so choose your own from what you hear.",
        ] },
        { h: "Check one quote", steps: [
          "Search the transcript for the least common word in the line you remember.",
          "Play from the interviewer's question. The answer can mean something else without it.",
          "Read along word by word, correct the text, then play it once more without reading.",
        ], after: "To practice, play [a podcast clip](/examples/podcast.mp3) and check it against [the text we published](/examples/podcast.txt)." },
      ],
      faq: [
        { q: "How do I note where the quote is?", a: "Paragraphs in longer recordings start with a timestamp. Copy it beside the quote so an editor can find the moment again." },
        { q: "Does it show who is speaking?", a: "Not here. [Identify Speakers](/identify-speakers) shows who spoke when in the same recording." },
      ],
    },
    "/local-subtitles": {
      description: "Turn English speech into an SRT or VTT file with one command on your own computer. See the output and how to attach it to a video.",
      lede: "This page gives you plain text. For timed captions, run one command on the same recording. It writes an SRT or VTT file on your computer.",
      sections: [
        { h: "Make the file", code: "npx -y tooldrawer transcribe clip.wav --format srt -o clip.srt",
          after: "It needs Node.js 20.12 or later. Use vtt in both places for WebVTT, the format web pages use. WAV works on its own. MP4 and MP3 need ffmpeg installed." },
        { h: "What you get", p: ["Each caption has a number, a start and end time and its text. This is the real output for a 4.8 second test recording."],
          code: "1\n00:00:00,270 --> 00:00:02,350\nThe harbour gate opens at noon.\n\n2\n00:00:03,030 --> 00:00:04,490\nBring the blue ticket." },
        { h: "Attach it to a video", p: ["Most video editors import SRT. This ffmpeg command adds the captions as a track the viewer can turn on, without encoding the video again."],
          code: "ffmpeg -i clip.mp4 -i clip.srt -c copy -c:s mov_text captioned.mp4" },
      ],
      faq: [
        { q: "Why are the captions late or early?", a: "The recording was edited after the captions were made. Trim 2 seconds from the start and every caption shows 2 seconds late. Make the SRT file from the final cut." },
        { q: "Can it translate?", a: "No. It writes the English words it hears." },
      ],
    },
    "/lecture-notes": {
      description: "Turn part of a lecture into a text file you can search. How to fix technical terms once, and how to find a topic across a term of notes.",
      lede: "Transcribe one topic at a time, fix the technical terms against the slides and save the text. Words that sound alike are the ones to check.",
      sections: [
        { h: "Look for sound-alikes", p: [
          "We transcribed a short lecture on tides. “Tidal range” came out as “title range” and “when their pulls partly cancel” as “when they are pulls partly cancel”. Both read as normal English, so a spell checker passes them.",
        ] },
        { h: "Fix terms once", steps: [
          "List the terms on the slides for that topic.",
          "Search the transcript for each one. If a term you heard is missing, find the sentence and see what was written instead.",
          "Use Find and Replace on the wrong version, then save with the date and topic in the name, such as 2026-10-12-tides.txt.",
        ] },
        { h: "Search every lecture at once", p: ["Keep the text files in one folder. This command lists each file that mentions a term."],
          code: 'grep -il "spring tide" lectures/*.txt' },
      ],
      faq: [
        { q: "Can I record the lecture here?", a: `Yes, for up to ${MAX_RECORDING_MINUTES} minutes. The recording stops at the limit and is transcribed. Ask the lecturer first.` },
        { q: "What about equations?", a: "Copy them from the slide. Spoken math loses its layout, and “x squared over two” can be read more than one way." },
      ],
    },
    "/record-draft": {
      description: "Record a draft in your browser and copy the English text. Why saying “comma” does not work, and what happens when you restart a sentence.",
      lede: "Press Record, talk, then press Stop. Your words appear as text you can copy. Speak in whole sentences and let the punctuation come from your pauses.",
      sections: [
        { h: "Do not dictate the punctuation", p: [
          "Spoken commands are treated as words. “Dear team comma new line the ferry left early period” came back as “Dear team Carmen, who lined the fairy left early period,”.",
          "Said normally, a list came back with its commas and full stop. A question and an exclamation both came back with a plain full stop, so check the end of each sentence.",
        ] },
        { h: "From talking to a draft", steps: [
          "Say the point of the piece in one sentence before you start, so it lands at the top.",
          "Give each idea its own sentence. Stop for a breath between them.",
          "Copy the text into your editor, delete the false starts and add headings there.",
        ] },
        { h: "Read it once before you send it", p: ["In all three test sentences that mentioned a ferry, the text said “fairy”. A wrong word is usually a real word, so spell check will not flag it."] },
      ],
      faq: [
        { q: "What if I restart a sentence?", a: "Both attempts stay in the text. Say the full sentence again from the beginning, so you can delete the first one cleanly." },
        { q: "How long can I talk?", a: `Up to ${MAX_RECORDING_MINUTES} minutes in one recording. It stays in browser memory until you clear it or close the tab, so copy the text first.` },
      ],
    },
    "/proofread-aloud": {
      description: "Hear your draft read aloud to catch missing and swapped words. Which mistakes you can hear, which you cannot, and how long a page takes.",
      lede: "Listening catches a missing word or “from” where you meant “form”. It cannot catch “their” for “they're”, because they sound the same.",
      sections: [
        { h: "Mistakes you can hear", list: [
          "A missing word: “I left the book on table.”",
          "A real word in the wrong place: “Fill in the from.”",
          "A sentence that runs too long. You notice when the voice never seems to stop.",
        ] },
        { h: "Mistakes you cannot", list: [
          "“Their”, “there” and “they're”. A listener can tell them apart only from the sentence.",
          "“Its” and “it's”, “to” and “too”.",
          "Some misspellings. The voice can pronounce “recieve” just like “receive”.",
          "Wrong capital letters and most punctuation. Use a spell checker for these.",
        ] },
        { h: "Get through a page", steps: [
          "Choose Edit text and paste a section. Set the speed to 0.8×.",
          "Keep your own document open. When something sounds off, select the sentence to hear it again and fix it in your document.",
          "Paste the corrected section and listen once at 1×.",
        ] },
      ],
      faq: [
        { q: "How long does a page take?", a: "Heart reads about 178 words a minute, so 500 words take just under 3 minutes at 1×." },
        { q: "Does this change my document?", a: "No. The page only has the copy you pasted." },
      ],
    },
    "/pronounce-names": {
      description: "Get a text to speech voice to say a name right. Respellings that worked and failed in our tests, plus prices, dates and units to write out.",
      lede: "Type the name in a short sentence and listen. If it is wrong, respell it with short real words. “Mira” sounded like MEER-uh, and “Mee-rah” fixed it.",
      sections: [
        { h: "Respellings we tried", p: ["The terminal version, and the page when it runs on the processor, read a word they do not know letter by letter. Pieces that are real words avoid that."], list: [
          "Tamsin was read as letters. “Tam-sin” worked.",
          "Niamh sounded like NYE-um. “Neve” worked. “Neeve” was read as letters.",
          "Siobhan sounded like SHAOW-bahn, and “Shivawn” was read as letters.",
          "Leicester, Worcester and Xavier were right as written.",
        ] },
        { h: "Numbers and symbols to write out", list: [
          "$4.50 and 1998 are read correctly.",
          "3/4 is read “three four”. Write three quarters.",
          "12/04 is read “twelve zero four”. Write the month as a word.",
          "5 kg is read “five K G”. Write five kilograms.",
          "Email addresses are garbled. Write “help at example dot com”.",
        ] },
        { h: "Test it in place", steps: [
          "Put the name in the sentence where it will be used, such as “Welcome to Lake Mira.”",
          "Change one thing, select the sentence and play it again.",
          "Save the WAV with the spelling that sounds right. Keep the real spelling in captions and on screen.",
        ] },
      ],
      faq: [
        { q: "Will every voice say it the same way?", a: "Not always. Changing between a US and a UK voice changes vowels, and the page can use a different pronunciation method on a graphics chip. Test with the voice and device you will save from." },
        { q: "Can I type phonetic symbols?", a: "No. Use ordinary letters." },
      ],
    },
    "/presentation-narration": {
      description: "Record one narration WAV per slide so a changed number means one new clip. Word counts for a slide, file sizes and a command for a whole deck.",
      lede: "Save one WAV per slide. When a number changes, you replace one clip. Plan on two and a half to three words a second.",
      sections: [
        { h: "How many words fit on a slide", p: ["The same 52-word script took these times."], list: [
          "Heart: 17.6 seconds",
          "Emma, Nova and Sky: 18.0",
          "Adam: 18.1",
          "Bella: 19.3",
          "Michael: 20.2",
          "George: 20.6",
        ], after: "For a 20 second slide, write about 45 words. That leaves a moment to look at the chart." },
        { h: "Make one clip", steps: [
          "Paste the words for one slide and play them with the slide in front of you.",
          "Save the WAV and name it after the slide, such as slide-03.wav.",
          "Insert it on the slide and set the slide to advance after the sound ends.",
        ] },
        { h: "Make the whole deck", p: ["Put each slide's words in slide-01.txt, slide-02.txt and so on. In a Mac or Linux terminal, this writes a WAV beside each one."],
          code: 'for f in slide-*.txt; do npx -y tooldrawer speak --text-file "$f" --voice George -o "${f%.txt}.wav"; done' },
      ],
      faq: [
        { q: "How do I update one figure?", a: "Edit that slide's text, use the same voice and save again. Check the new length, since “two hundred and twelve” takes longer to say than “two hundred”." },
        { q: "How much does this add to the file?", a: "About 48 KB a second. Thirty slides of 20 seconds come to about 29 MB." },
      ],
    },
    "/voiceover-timing": {
      description: "Fit a voiceover to a shot. The same line timed in eight voices, how much each speed setting shortens it, and the command that saves at that speed.",
      lede: "Cut words first. “Open the map and choose the nearest station.” ran 3.0 seconds. “Choose the nearest station.” ran 2.0 in the same voice.",
      sections: [
        { h: "The same line in eight voices", p: ["Seconds for the long line, then the short one."], list: [
          "Adam 2.98 and 2.15",
          "Heart 3.00 and 2.03",
          "Emma 3.13 and 2.28",
          "Sky 3.15 and 2.28",
          "Nova 3.20 and 2.48",
          "Michael 3.23 and 2.30",
          "Bella 3.33 and 2.20",
          "George 3.63 and 2.40",
        ], after: "Changing the voice can save more than half a second on one line." },
        { h: "Save at a different speed", p: ["The speed button on this page only changes how you listen. The terminal command writes the speed into the file."],
          code: 'npx -y tooldrawer speak "Open the map and choose the nearest station." --speed 1.25 -o line.wav',
          after: "A 17.6 second script came out at 21.6 seconds at 0.8, 16.6 at 1.1, 14.8 at 1.25 and 11.4 at 1.5." },
        { h: "Fit it to the shot", steps: [
          "Note the length of the shot and take off half a second, so the voice does not run into the cut.",
          "Save the line and read its length in your editor.",
          "Too long? Cut words, then try a quicker voice, then a speed up to about 1.1.",
        ] },
      ],
      faq: [
        { q: "How many words fit in 15 seconds?", a: "About 35 to 40. The voices read two and a half to three words a second, and you want a little air at each end." },
        { q: "Can I leave a pause for a visual?", a: "Save the line as two files and place the gap in your editor. You control its length to the frame." },
      ],
    },
    "/agent-narration": {
      description: "Turn text into a WAV from a terminal or coding agent with one command and no speech API key. Real output, the eight voice names and a prompt to copy.",
      lede: "One command writes a WAV on your computer, with no speech API key. A coding agent can run it and read back the file path and length.",
      sections: [
        { h: "Run it", code: 'npx -y tooldrawer speak "The new map works offline." --voice Heart -o demo.wav --json',
          after: "You need Node.js 20.12 or later. The first run downloads the package and a voice model of about 35 MB." },
        { h: "What comes back", p: ["With --json the command prints one object. For the line above it included these fields."],
          code: '{"ok": true, "path": "/your/folder/demo.wav", "voiceName": "Heart", "durationSec": 2.15, "sampleRate": 24000, "bytes": 103244}',
          after: "An agent can check ok and durationSec without playing the file. You still need to listen to it." },
        { h: "Ask your agent", list: [
          "“Read CHANGELOG.md, write a two sentence summary of the latest release and save it as demo.wav with npx -y tooldrawer speak. Tell me the path and the length.”",
          "“Make the same line in Heart, Adam, Emma and George as four files so I can pick one.”",
        ] },
        { h: "Voices it can choose", p: ["Heart, Bella, Nova, Sky, Michael and Adam have US accents. Emma and George have UK accents. Luna, Jasper, Rosie and Bruno are only on this page. [Hear Heart](/examples/speech/v1/af_heart-radio.mp3)."] },
      ],
      faq: [
        { q: "How do I keep a script out of the chat?", a: "Save it as a text file and run the command yourself with --text-file script.txt. An agent that reads the file sends its words to the model provider." },
        { q: "Is there a server version of this?", a: "Agents that use MCP can run the local server and call speak. [Setup](/install) has the command for each client." },
      ],
    },
    "/audio-flashcards": {
      description: "Make listening flashcards for English. Save the question and answer as two short WAV files, or turn a list of cards into audio with one command.",
      lede: "Save the question and the answer as separate WAV files and put one on each side of the card. “Which planet has rings?” is 2 seconds long and 98 KB.",
      sections: [
        { h: "Make one card", steps: [
          "Type “Which planet has rings?”, choose a voice and save it as rings-question.wav.",
          "Replace the text with “Saturn.” and save rings-answer.wav.",
          "Attach the first file to the front of the card and the second to the back.",
        ] },
        { h: "Make a set from a list", p: ["Put a file name and a sentence on each line of cards.csv."],
          code: "rings-question,Which planet has rings?\nrings-answer,Saturn." },
        { h: "Turn the list into audio", p: ["On a Mac or Linux, this writes one WAV per line. Commas inside a sentence are fine."],
          code: 'while IFS=, read -r name text || [ -n "$name" ]; do npx -y tooldrawer speak "$text" -o "$name.wav" </dev/null; done < cards.csv' },
        { h: "Cards worth making", list: [
          "Numbers that sound alike: “fifteen” on one card, “fifty” on the next.",
          "One sentence in a US voice such as Heart and a UK voice such as Emma.",
          "A question that needs a full answer, so you practice speaking and not only listening.",
        ] },
      ],
      faq: [
        { q: "How do I leave time to think?", a: "Keep the answer in its own file and flip when you are ready. A fixed silence is too long on easy cards and too short on hard ones." },
        { q: "Can I use it for another language?", a: "No. Every voice reads with English sounds, so a French or Spanish word would teach the wrong pronunciation." },
      ],
    },
    "/product-photo": {
      description: "Cut out a product for a shop listing. How a mug scored on a contrasting wall and a white one, what to check, and a square white image in one command.",
      lede: "Photograph the product against a wall of a different color. In our test that gave a clean edge. A white mug on a near-white wall kept part of its shadow and came out partly see-through.",
      sections: [
        { h: "Contrast decides the edge", p: ["We compared each cutout with the known outline of a drawn mug. A score of 1 is a perfect match."], list: [
          "Contrasting wall: 0.99. The hole in the handle was fully clear and the shadow was gone.",
          "Near-white wall: 0.82. A fifth of the image was left partly see-through, and part of the shadow stayed.",
        ] },
        { h: "Check before you upload", steps: [
          "Choose Dark under Background and look inside the handle, then around the rim.",
          "Choose White and look for a gray smudge under the product. That is leftover shadow.",
          "Save the transparent PNG, or the white version if the listing needs a plain white photo.",
        ] },
        { h: "Make a square listing image", p: ["This command centers the product on a white 1,000 pixel square with a margin of about 8% on each side."],
          code: "npx -y tooldrawer cutout mug.jpg --square 1000 --bg white -o mug-square.png" },
      ],
      faq: [
        { q: "What if the handle fills in?", a: "The wall seen through the hole is too close to the mug's color. Hang a darker or lighter sheet behind it and take the photo again." },
        { q: "Does it work on glass?", a: "Glass shows the room behind it, so expect to redo it by hand. A plain backdrop close to your shop's background color hides most of the problem." },
      ],
    },
    "/portrait-cutout": {
      description: "Cut out a portrait for a slide and keep the hair. How thin a strand can be before it fades, why cropping first helps, and how to match several speakers.",
      lede: "Crop to head and shoulders, cut out the portrait and check the hair on the slide's own color. Thick strands stay. Single hairs come out faint.",
      sections: [
        { h: "What happened to hair in our test", p: ["We drew a portrait with loose strands of known widths and measured how solid each one was afterward."], list: [
          "4 and 8 pixels wide: fully kept.",
          "2 pixels wide: 45% to 93% solid.",
          "1 pixel wide: 39% to 63% solid.",
        ] },
        { h: "Why cropping first helps", p: ["The model looks at every photo at 1,024 × 1,024 pixels, then the result is scaled back to full size. In a full-length photo the head gets a small share of those pixels. Crop to head and shoulders and each strand gets more."] },
        { h: "Put it on the slide", steps: [
          "Crop the photo, choose it here and compare the edge on White and on Dark.",
          "Save the transparent PNG and place it on the slide at its final size.",
          "Look at it from across the room. Faint strands that bother you at full zoom usually vanish.",
        ] },
        { h: "Match several speakers", p: ["Run this on each photo. Every portrait is centered in the same 800 pixel square, so they line up on the slide."],
          code: "npx -y tooldrawer cutout speaker.jpg --square 800 -o speaker-square.png" },
      ],
      faq: [
        { q: "Why is there a pale edge on a dark slide?", a: "The edge pixels still hold some of the old background. A photo taken against a color close to the slide hides it." },
        { q: "What about glasses?", a: "Look through the lenses for wall color left behind. That part needs an image editor." },
      ],
    },
    "/transparent-sticker": {
      description: "Turn a photo into a transparent PNG sticker. Trim the empty edge, fit it into 512 pixels, and avoid the black box a JPEG adds.",
      lede: "Cut out one clear subject and save the transparent PNG. The page keeps the photo's full frame, and one command can trim it to a 512 pixel sticker.",
      sections: [
        { h: "Cut out the shape", steps: [
          "Choose a photo with one subject and nothing overlapping it. A boot, a toy or a leaf works well.",
          "Check thin parts such as laces on White and on Dark.",
          "Save the transparent PNG.",
        ], after: "In [this flower photo](/examples/daisy.png) and [its cutout](/examples/daisy-cutout.webp), look at the gaps between the petals." },
        { h: "Trim it to sticker size", p: ["This removes the empty space, then centers the subject in a 512 pixel square."],
          code: "npx -y tooldrawer cutout boot.jpg --trim --square 512 -o boot-sticker.png",
          after: "Our 1,600 × 1,200 test picture became a 15 KB PNG. With --trim alone it became 1,153 × 898 pixels and 33 KB." },
        { h: "Keep it a PNG", p: ["We saved the same sticker as a JPEG and its clear corners turned black. JPEG has no transparency, so an app that converts the file fills them in."] },
      ],
      faq: [
        { q: "Why is there a box around my sticker?", a: "The app changed the file to JPEG or put its own background behind it. Send the PNG as a file, not as a photo." },
        { q: "How do I add a white border?", a: "Open the transparent PNG in an image editor and add an outline or stroke to the layer. This page does not draw one." },
      ],
    },
    "/double-image-size": {
      description: "Double a thumbnail from 320 × 180 to 640 × 360. Set an exact export width, see how it compares with ordinary resizing, and which sizes fit.",
      lede: "Type the new width in Export width before you save. For a 320 × 180 thumbnail, enter 640 and the height becomes 360.",
      sections: [
        { h: "Set the size", steps: [
          "Choose the thumbnail and wait for the comparison to appear.",
          "Enter the width in Export width. The height beside it follows the shape of the image.",
          "Look at diagonal edges at 100%. Compare them with the original, then choose Save PNG.",
        ] },
        { h: "Compared with ordinary resizing", p: [
          "We shrank a drawn 640 × 360 picture to 320 × 180, enlarged it again and compared it with the original. The Image Upscaler scored 35.9 dB. Ordinary bicubic resizing scored 33.2. Higher is closer to the original.",
          "The PNG is larger too. It went from 5 KB to 57 KB. To judge by eye, compare [a 224 pixel macaw](/examples/macaw.webp) with [the 672 pixel version](/examples/macaw-3x.webp).",
        ] },
        { h: "Do it in a terminal", code: "npx -y tooldrawer upscale thumb.png --width 640 -o thumb-640.png",
          after: "The CLI, chat panel and website all enlarge up to 4×. Asking for 1280 here stops with “Width must be an integer from 1 to 1280.”" },
      ],
      faq: [
        { q: "Will my image fit?", a: "It can have up to 600,000 pixels. 1,024 × 576 fits. 1,280 × 720 does not, because one side is over 1,024." },
        { q: "Can I run it twice to go past 4×?", a: "Only while the first result still fits those limits. The second pass works from estimated detail, so look for a larger original first." },
      ],
    },
    "/enlarge-transparent-png": {
      description: "Enlarge a small transparent PNG up to 4× and keep it transparent. What happened to a 256 pixel badge, and how large it will look on a slide.",
      lede: "Transparency is kept. A 256 × 256 test badge became 1,024 × 1,024 with fully clear corners and a solid middle.",
      sections: [
        { h: "What we measured on the badge", list: [
          "Corners stayed 100% clear and the middle 100% solid.",
          "Across the whole image, opacity was off by a quarter of one percent on average.",
          "The soft edge was 1 to 2 pixels wide, so the outline does not look cut with scissors.",
          "The file grew from 6 KB to 132 KB.",
        ] },
        { h: "How big it will look", p: ["On a 1,920 pixel wide slide, a 256 pixel badge covers 13% of the width before it starts to blur. At 1,024 pixels it covers 53%."] },
        { h: "Check it on the slide", steps: [
          "Save the PNG and place it over the slide's real background, not a white page.",
          "Look at the corners first, then at any holes in the shape.",
          "If the outline looks hard or doubled, compare it with the original at 100% before you save.",
        ] },
      ],
      faq: [
        { q: "What if my logo has a white box around it?", a: "Then it is not transparent yet. Use [Background Remover](/remove-background) first. It offers to enlarge the result." },
        { q: "Is there a better source to ask for?", a: "Yes. If the designer has an SVG, use it. It stays sharp at any size and needs no enlarging." },
      ],
    },
    "/upscale-lettering": {
      description: "Can you enlarge an image and trust the text? In our test 10 pixel type stayed right and 8 pixel type was misread after enlarging.",
      lede: "Enlarging makes readable text smoother. It cannot recover text you cannot read. In our test 10 pixel type stayed right, and 8 pixel type changed.",
      sections: [
        { h: "One label at six sizes", p: ["We drew “LOT 4078 B6 EXP 09/27”, enlarged it and read the result with text recognition."], list: [
          "10 to 20 pixel type: every version read correctly.",
          "8 pixel type: the original read correctly. After enlarging, “B6” read as “B8”.",
          "6 pixel type: the enlarged label read “LOY 4D78 B5 EXP 02127”.",
        ], after: "Sizes are font sizes. A capital letter is about 0.7 of that, so 10 pixel type has capitals about 7 pixels tall." },
        { h: "Check a label", steps: [
          "Read the original at 100% and write the text down before you look at the enlarged copy.",
          "Compare the pairs that swap most easily: B and 8, 5 and 6, 0 and D, 1 and slash.",
          "If the two disagree, trust the original.",
        ] },
        { h: "Where it does help", p: ["Large type gains most. At 20 pixels the enlarged label was 2.1 dB closer to a true high-resolution drawing than ordinary resizing. At 6 pixels the gain was only 0.5 dB."] },
      ],
      faq: [
        { q: "Can I recover an unreadable serial number?", a: "No. The model fills in likely shapes, and a likely digit is not evidence. Take a sharper photo or find another record." },
        { q: "Is there a better way to enlarge a sign or poster?", a: "Set the words again in the same typeface at the size you need. Enlarge only the picture behind them." },
      ],
    },
  };
  const paths = Object.keys(guides);
  return paths.map(path => {
    const [tool, h1] = SEARCH_PATHS[path];
    const siblings = paths.filter(other => SEARCH_PATHS[other][0] === tool);
    const next = siblings[(siblings.indexOf(path) + 1) % siblings.length];
    return { path, tool, h1, title: h1 + " | ToolDrawer", ...guides[path], related: [main[tool], next] };
  });
}
