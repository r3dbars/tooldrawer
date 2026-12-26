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
    title: "Remove a Photo Background for Free Without Uploading | ToolDrawer",
    description:
      "Remove a photo background for free in your browser and save a transparent PNG. No sign-up, and the photo never leaves your device.",
    h1: "Remove a photo background for free",
    lede: "Choose a photo with one clear subject. Cut it out in your browser and save a transparent PNG. No upload or account needed.",
    sections: [
      {
        h: "How do I check that the background is really transparent?",
        steps: [
          "Open [Background Remover with a flower photo](/cutout#example) and choose Cut out the daisy sample.",
          "Switch between Dark and White. Look for missing petal tips and bits of the old background in the gaps.",
          "Switch back to Transparent and choose Save transparent PNG. Place the file on a colored slide. The slide color should show between the petals.",
        ],
      },
      {
        h: "What does my browser download?",
        p: [
          `The first time you use the tool, your browser downloads about ${DOWNLOAD_SIZE.cutout} for the background removal model. It runs in this tab.`,
        ],
      },
      {
        h: "Use your own photo",
        p: ["Choose a JPG, PNG, WebP or HEIC. Drag the slider toward Original to see what the tool removed. Slide back to Cutout and pick Transparent, White or Dark. The save button names the background you’ll get."],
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
      { q: "Can I put the subject on a different photo?", a: "Yes. Save the transparent PNG and layer it over the other photo in an image editor. This page offers transparent, white and dark backgrounds." },
      { q: "Can I get a white background instead?", a: "Yes. Pick White under Background, then choose Save with white background. See [how to check a product photo](/product-photo) for leftover shadows." },
      { q: "Is there a watermark or size limit?", a: "There is no watermark. Photos larger than 4,096 pixels on the longest side are scaled down." },
    ],
    related: ["/portrait-cutout", "/transparent-sticker", "/upscale-small-image"],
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
    title: "Free Small Image Upscaler | Enlarge up to 4× | ToolDrawer",
    description:
      "Enlarge a small image up to 4× for free in your browser. Compare the original and enhanced versions, set the width and save a PNG. No upload or account.",
    h1: "Enlarge a small image up to 4× for free",
    lede: "Enlarge a JPG, PNG, WebP or HEIC in your browser and save a PNG. Input limits are 600,000 pixels, 1,024 pixels per side and 12 MB.",
    sections: [
      {
        h: "How do I make a 240 × 160 photo four times as wide?",
        steps: [
          "Open [Image Upscaler with a small photo](/upscale#example) and choose Upscale the butterfly sample.",
          "Use + to zoom in. Drag the divider across a wing to compare Original with Enhanced. Look for a second outline along the edge.",
          "Leave Export width at 960 and choose Save PNG. Open the saved file and check that it measures 960 × 640 pixels.",
        ],
      },
      {
        h: "Will my image fit?",
        p: [
          "Multiply the width by the height. An 800 × 750 thumbnail fits exactly. A 900 × 900 image has 810,000 pixels. Crop it to the part you need before choosing it here.",
        ],
      },
      {
        h: "Choose the size you need",
        p: ["The preview shows the full 4× enlargement. For a narrower image, enter a lower Export width and check the height beside it. The tool resizes the image when you save, so check the PNG at the size you’ll use it."],
      },
      {
        h: "What happens to a transparent background?",
        p: [
          "The PNG keeps transparency. To isolate a subject first, use [Background Remover](/remove-background). For cutouts up to 1,024 pixels per side, it offers to enlarge the transparent PNG and shows any resizing needed first.",
        ],
      },
    ],
    faq: [
      { q: "Is my image uploaded?", a: "No. The image stays in your browser. The tool is free and needs no account. See the [privacy policy](/privacy)." },
      { q: "Can it recover unreadable text?", a: "No. The model estimates detail and can change letter shapes. [Check the lettering](/upscale-lettering) against the original." },
      { q: "Can I double the size instead?", a: "Yes. For a 320 × 180 image, enter 640 in Export width. The height adjusts to 360 pixels." },
    ],
    related: ["/double-image-size", "/enlarge-transparent-png", "/upscale-lettering"],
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
    lede: "Choose a recording with up to eight people. You get a timeline of who spoke when. Type each person’s name once, then save it as text or subtitles.",
    sections: [
      {
        h: "Try it on a two-speaker sample",
        steps: [
          "Open [Identify Speakers with the sample](/identify-speakers#example) to hear [speaker one](/examples/speech/v1/af_heart-draft.mp3) and [speaker two](/examples/speech/v1/am_michael-draft.mp3) trade turns.",
          "Click any colored bar on the timeline to jump to that turn and verify who is talking.",
          "Rename Speaker 1 and Speaker 2 inline, then save the labeled timeline as JSON, SRT, VTT or plain text.",
        ],
      },
      {
        h: "Tips for multi-speaker recordings",
        list: [
          "Handles up to eight speakers and detects overlapping speech where two people talk at the same time.",
          "If loud background music covers the conversation, run [Remove Background Music](/remove-music) first.",
          "Combine with [Speech to Text](/transcribe) to align speaker labels with a written transcript.",
        ],
      },
    ],
    faq: [
      { q: "Does it recognize real names automatically?", a: "No. It separates voices into Speaker 1, Speaker 2 and so on. You type each person’s name once to relabel every turn." },
      { q: "Does the audio leave my computer?", a: "No. Your browser separates the voices on your computer or phone." },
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
    lede: "Choose a meeting, interview or podcast file. The timeline colours each voice. Play a short sample from a chip, type the name, and every turn with that voice updates.",
    sections: [
      {
        h: "Name each voice in a two-person clip",
        steps: [
          "Open [Identify Speakers with the sample](/identify-speakers#example) to hear [speaker one](/examples/speech/v1/af_heart-draft.mp3) and [speaker two](/examples/speech/v1/am_michael-draft.mp3) take turns.",
          "Press play on a speaker chip to hear a three-second sample, then type the person’s name. Every bar for that voice updates.",
          "Choose Save JSON for the timeline, Save SRT or Save VTT for captions, or Save TXT for a plain list of turns.",
        ],
      },
      {
        h: "Audio files it opens",
        p: [
          "WAV, MP3 and M4A open directly. A video file works too if the browser can play its sound. One recording at a time, up to eight voices, including two people talking over each other.",
          "Drop a matching JSON, SRT or VTT from [Speech to Text](/transcribe) beside the recording if you want each line labelled. Attach transcript loads that file after the voices are split.",
        ],
      },
      {
        h: "Where labels go wrong",
        list: [
          `The model downloads once, about ${DOWNLOAD_SIZE["identify-speakers"]}. It works in any language. You still type the names.`,
          "Very similar voices, or a song behind the talk, blur the boundaries. If music covers the conversation, run [Remove Background Music](/remove-music) first.",
          "A file over 500 MB will not open. Check overlapping turns on the timeline before you export.",
        ],
      },
    ],
    faq: [
      { q: "Will it guess people’s names?", a: "No. Voices start as Speaker 1, Speaker 2 and so on. You type each name once." },
      { q: "Can I label a video’s soundtrack the same way?", a: "Yes. Choose the video. The picture is for checking; the labels still come from the sound. Save SRT if you want captions with names." },
    ],
    related: ["/who-is-speaking", "/free-transcription"],
  },
  {
    path: "/remove-background-music",
    tool: "remove-music",
    title: "Remove Background Music from Audio or Video | ToolDrawer",
    description: "Separate voice from background music, songs or soundtracks on your device. Preview Voice only, Music only or Original and export WAV or video.",
    h1: "Remove background music and keep the voice",
    lede: "Choose a recording with music behind the voice. You get the voice and the music as two separate files. Your original stays as it was.",
    sections: [
      {
        h: "Compare original, voice and music on the sample",
        steps: [
          "Open [Remove Background Music with the sample](/remove-music#example) to hear narration layered over music, or compare with [this voice clip](/examples/podcast.mp3).",
          "Press Play and toggle between Original, Voice only and Music only without losing your place.",
          "Save Voice only for clean dialogue, or keep Music only if you want the backing track.",
        ],
      },
      {
        h: "Before you start",
        list: [
          "You get stereo WAV files, also when you choose a video.",
          "For a fan, hum or traffic instead of music, use [Clean Up Audio](/clean-audio).",
        ],
      },
    ],
    faq: [
      { q: "How is this different from Clean Up Audio?", a: "Clean Up Audio reduces steady background noise like fans and traffic. Remove Background Music separates musical instruments and soundtracks from spoken dialogue." },
      { q: "Can I keep the music track instead?", a: "Yes. Both Voice only and Music only tracks are ready to preview and download after one pass." },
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
    lede: "Choose an MP4, MOV or WebM with talk over a song. Switch Voice only, Original and Music only without losing your place. Save voice WAV, then mute the camera track in your editor.",
    sections: [
      {
        h: "Split the soundtrack from the talk",
        steps: [
          "Open [Remove Background Music with the sample](/remove-music#example) to hear narration over a bed of music, or compare with [this voice clip](/examples/podcast.mp3).",
          "Press Play and flip between Voice only and Original at a quiet word. The playhead stays put.",
          "Choose Save voice WAV. In your editor, mute the camera sound and line the WAV up with the first frame.",
        ],
      },
      {
        h: "What the browser keeps, and what it does not",
        p: [
          "This tab always saves 44.1 kHz stereo WAV. It does not rewrite the picture. Mute the original audio so you do not hear both.",
          "On a computer the clip can be 15 min. On a phone it can be 5 min. Files larger than 200 MB are refused. A source checkout of the CLI can copy the video stream and replace only the sound.",
        ],
      },
      {
        h: "When this is the wrong tool",
        list: [
          `The model downloads once, about ${DOWNLOAD_SIZE["remove-music"]}. It separates songs and music beds from speech.`,
          "Fan hum, hiss and traffic without a song belong in [Clean Up Audio](/clean-audio).",
          "If you also need to know who talked, label the voice WAV in [Identify Speakers](/identify-speakers).",
        ],
      },
    ],
    faq: [
      { q: "Why is the saved file not a video?", a: "The browser export is a WAV of the voice, or of the music if you pick Save music WAV. Place it under the picture yourself. The terminal can keep the original video stream." },
      { q: "Will stereo panning survive?", a: "Yes. Unlike Clean Up Audio, this export stays stereo at 44.1 kHz." },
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
      description: "Clean an interview, make a spoken intro and join them. The cleaned WAV is 48 kHz and the intro is 24 kHz, so here is the command that matches them.",
      lede: "Clean the interview here and save it. Make the intro in Text to Speech. The two files have different sample rates, so join them in an editor or with the command below.",
      sections: [
        { h: "Prepare the two clips", steps: [
          "Choose the interview. Switch between Original and Cleaned during a pause, then during the quietest answer. Save clean WAV.",
          "Open [Text to Speech](/voice) and paste one or two sentences. The voices read about 150 to 180 words a minute, so 30 words take 10 to 12 seconds.",
          "Save the intro as its own WAV. You can change it later without touching the interview.",
        ] },
        { h: "Join them with ffmpeg", p: [
          "The interview is 48 kHz mono and the intro is 24 kHz mono. An audio editor converts for you. In a terminal, this command resamples the intro, adds 0.6 seconds of silence and joins the two.",
        ], code: 'ffmpeg -i intro.wav -i interview-clean.wav -filter_complex "[0]aresample=48000,apad=pad_dur=0.6[a];[a][1]concat=n=2:v=0:a=1[m]" -map "[m]" episode.wav',
          after: "With a 2.25 second intro and a 12 second interview it wrote one 48 kHz file, 14.85 seconds long." },
      ],
      faq: [
        { q: "How loud should the intro be?", a: "Set it against the first answer by ear. The preset voices are not equally loud. In our test Adam was the loudest at about -18 LUFS and Nova the quietest at about -26." },
        { q: "When do I add music?", a: "After cleaning. The cleaner is built for speech, not music." },
      ],
    },
    "/video-dialogue": {
      description: "Clean the voice in a video and keep it in sync. The WAV is as long as the video, and one ffmpeg command swaps the sound without touching the picture.",
      lede: "Choose the video and save the cleaned voice as a WAV. A 12.000 second test video gave a 12.000 second WAV with no offset, so it lines up at the start.",
      sections: [
        { h: "Replace the camera sound in an editor", steps: [
          "Leave Shorten pauses off and save the clean WAV.",
          "Put the WAV on a new audio track that starts at zero. Mute the camera track.",
          "Watch the lips on a hard consonant near the start and again near the end. Both should match.",
        ] },
        { h: "Swap the sound without an editor", p: ["This ffmpeg command copies the picture as it is and encodes only the new sound."],
          code: "ffmpeg -i clip.mp4 -i clip-clean.wav -map 0:v -map 1:a -c:v copy -c:a aac final.mp4",
          after: "The first map takes the picture from the video. The second takes the sound from the WAV. In our test both came out 12.0 seconds long." },
        { h: "What changes in the sound", p: ["The WAV is mono. If a car passes from left to right, that movement is gone. Keep the camera track for shots where the direction of a sound matters."] },
      ],
      faq: [
        { q: "Why do I hear the voice twice?", a: "The camera track is still playing under the new one. Mute it. If the voice still echoes, the echo is in the room, and cleaning does not remove it." },
        { q: "What if my video will not open here?", a: "The browser has to decode its sound. Export the audio from your editor as WAV, MP3 or M4A and choose that file." },
      ],
    },
    "/fan-noise": {
      description: "Reduce fan noise behind a voice in your browser. See how much noise was left between words at four loudness levels, and which sounds stay.",
      lede: "Choose a recording with a steady fan. In our test the fan disappeared between words, even when it was only 10 dB quieter than the voice. The voice itself changed by about 1 dB.",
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
          "A second person talking did not change. The cleaner keeps speech, whoever is speaking.",
        ] },
        { h: "Check a soft word", steps: [
          "Find a word that ends in s, f or x, such as “six”, right before a pause.",
          "Play it on Original and on Cleaned. The fan can hide that last sound, and cleaning can take it away.",
          "If the end of the word is missing on Cleaned, keep the original for that sentence.",
        ], after: "To hear the difference first, play [a noisy clip](/examples/original.mp3) and [the same clip cleaned](/examples/clean.mp3)." },
      ],
      faq: [
        { q: "Do I need a recording of the fan alone?", a: "No. The cleaner looks for speech and does not need a sample of the noise." },
        { q: "Can I record again instead?", a: "If you can, move the microphone closer. Half the distance makes your voice about 6 dB louder against the fan, which also gives the cleaner less to do." },
      ],
    },
    "/shorten-podcast-pauses": {
      description: "Cut long gaps in a recording. Pauses of 0.9 seconds or more become 0.45 seconds and shorter ones stay. Set your own lengths with one command.",
      lede: "Under More options, choose Shorten pauses. A gap of 0.9 seconds or more becomes 0.45 seconds. Shorter gaps are left alone.",
      sections: [
        { h: "What gets cut", p: ["We put one gap between two sentences and shortened the clip."], list: [
          "0.5 and 0.8 second gaps did not change.",
          "With a 2 second gap the clip went from 5.9 to 4.5 seconds.",
          "With a 4 second gap it went from 7.9 to 4.5 seconds. Every long gap ends up the same length.",
        ] },
        { h: "Shorten and check", steps: [
          "Use a recording of up to 10 minutes and 200 MB. Wait for the cleaned version, then open More options.",
          "Choose Shorten pauses. The page shows how many seconds it saved.",
          "Play across the longest join. Choose Undo if the silence meant something. Otherwise save the shortened WAV.",
        ] },
        { h: "Choose your own lengths", p: ["The terminal version takes both numbers in milliseconds. This one cuts gaps of 0.6 seconds or more down to 0.25."],
          code: "npx -y tooldrawer clean-audio episode.wav --shorten-pauses --min-ms 600 --keep-ms 250 -o episode-tight.wav" },
      ],
      faq: [
        { q: "Why was nothing cut?", a: "A gap counts only if it is quiet after cleaning. Music, laughter or a second voice keeps it. So does a gap under 0.9 seconds." },
        { q: "When should I leave pauses in?", a: "When the sound has to match something else, such as a video, finished captions or music. Everything after a shortened gap moves earlier." },
      ],
    },
    "/clean-before-transcribing": {
      description: "Does noise removal improve transcription? In our 12-clip test it barely changed the total and sometimes added errors. See the counts, then try your clip.",
      lede: "Not reliably. In our 12-clip test, cleaning first took the total from 157 word errors to 151. It helped with a loud fan and added errors with a quieter one. Transcribe the original first.",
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
          "Transcribe a short excerpt in [Speech to Text](/transcribe) and save the TXT file.",
          "Clean the same excerpt here. Under More options, choose Transcribe and save that text too.",
          "Mark every place the two disagree and listen to the original at those points.",
        ] },
      ],
      faq: [
        { q: "When is cleaning worth trying?", a: "When the first transcript is empty or missing whole sentences, or when the noise is as loud as the person." },
        { q: "Why can clearer audio read worse?", a: "Soft sounds such as s, f and t look a lot like hiss. Cleaning can remove some of them along with the noise. A listener fills the gap from context, and the transcript shows a different word." },
      ],
    },
    "/long-interview-audio": {
      description: "Clean a recording of up to 2 hours in your browser. Plan for about 346 MB of WAV per hour and see what to check when the file is done.",
      lede: "One recording can be up to 2 hours long. The saved WAV takes about 346 MB an hour, so leave several GB free before you start.",
      sections: [
        { h: "How big the files get", p: ["The export is 48 kHz mono at 16 bits, which is 5.76 MB a minute however large the source was."], list: [
          "10 minutes: 58 MB",
          "30 minutes: 173 MB",
          "1 hour: 346 MB",
          "2 hours: 691 MB",
        ], after: "While you compare, the browser also keeps an original and a cleaned copy. For 2 hours those two take about 1.4 GB." },
        { h: "Check the result without hearing all of it", steps: [
          "Clean a 5 minute section first. If a soft voice disappears there, the full file will have the same problem.",
          "Run the whole interview and leave the tab open until Save appears.",
          "In the saved file, play the first question, an answer near the middle and the last ten seconds. The length should match the source.",
        ] },
      ],
      faq: [
        { q: "Why did a short clip work but the interview failed?", a: "Above 10 minutes or 200 MB the browser has to decode the sound in pieces, and some browsers cannot. Update the browser, or split the file at a natural break and clean each part." },
        { q: "What is missing for long recordings?", a: `Shorten pauses and Transcribe are offered up to 10 minutes and 200 MB. For a longer one, save the WAV and open it in [Speech to Text](/transcribe). Its ${MAX_FILE_MB} MB limit fits about 90 minutes of this WAV.` },
      ],
    },
    "/clean-voice-memo": {
      description: "Clean a noisy voice memo and listen again to the word you missed. What cleanup can bring out, what it cannot, and how big the saved WAV will be.",
      lede: "Choose the memo and switch between Original and Cleaned at the word you could not hear. The saved WAV has the same length, so times you wrote down still match.",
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
          "Start two seconds before it. Knowing the words around it makes it easier to hear.",
          "Play the same moment on both versions, then again with headphones.",
          "Still unsure? Write down what you think it is, mark it as a guess and ask the person who left the memo.",
        ] },
      ],
      faq: [
        { q: "Can I send the cleaned memo back?", a: "Yes, but it is much larger. The WAV is about 5.8 MB a minute. Convert it to M4A or MP3 in another app before you send it." },
        { q: "Which files do phones make?", a: "Most record M4A, which opens here directly." },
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
      title: "Put a Product Photo on a White Background for Free | ToolDrawer",
      description: "Give your product photo a white background for free. Check for shadows around the edges and save a PNG for your shop without uploading the original.",
      lede: "Give your product a white background for free. Choose a photo, pick White and check for leftover shadows before saving the PNG.",
      sections: [
        { h: "How do I get a clean white background around a product?", steps: [
          "Photograph one item against a contrasting wall. For a white mug, try a dark sheet behind it.",
          "Choose the photo here. Switch to Dark to check the rim and the gap inside the handle, then to White to spot leftover shadow under the mug.",
          "Choose Save with white background. Open the PNG on a colored page. The area around the product should stay white.",
        ] },
        { h: "Why the original background matters", p: ["We compared two cutouts with the known outline of a drawn mug. On a contrasting wall the handle stayed open and the shadow disappeared. On a near-white wall part of the shadow stayed and the mug turned partly transparent."] },
        { h: "Make a square listing image in a terminal", p: ["The browser keeps the shape of your photo. This command centers the product on a white 1,000 × 1,000 canvas with at least 80 pixels of margin on each side."],
          code: "npx -y tooldrawer cutout mug.jpg --square 1000 --bg white -o mug-square.png" },
      ],
      faq: [
        { q: "What if the handle fills in?", a: "Try a backdrop that stands out through the handle. Leave space between the mug and the wall to soften the shadow." },
        { q: "Does it work on glass?", a: "Clear glass can keep reflections and colors from the room. Photograph it against white to begin with and check the result for patches that need touching up." },
      ],
    },
    "/portrait-cutout": {
      title: "Free Headshot Cutout for a Speaker Slide | ToolDrawer",
      description: "Cut out a headshot for free on your device. Check hair and glasses against light and dark colors, then save a transparent PNG for a speaker slide.",
      lede: "Start with a headshot. Cut it out for free in your browser, check the hairline and save a transparent PNG to place over your slide.",
      sections: [
        { h: "How do I keep fine hair when cutting out a portrait?", steps: [
          "Crop to head and shoulders in your photo editor first. Leave room around loose strands, then choose the cropped photo here.",
          "Switch between White and Dark. Compare the hairline and the arms of the glasses with the original.",
          "Return to Transparent and choose Save transparent PNG. Place it on the slide and check the outline at presentation size.",
        ] },
        { h: "Why cropping first helps", p: ["The model looks at a 1,024 × 1,024 version of the photo. In a full-length portrait the head takes up very few of those pixels. Cropping gives the model more detail to work with."] },
        { h: "Which strands can disappear?", p: ["In our test with a drawn portrait, strands four pixels wide stayed solid. Single-pixel strands came out partly transparent. The contrast between the hair and the wall matters too."] },
        { h: "Match several speakers", p: ["Run this command on each photo with a different output name. Each portrait gets an 800 × 800 transparent canvas. Check that the eyes line up when you arrange them on the slide."],
          code: "npx -y tooldrawer cutout speaker.jpg --square 800 -o speaker-square.png" },
      ],
      faq: [
        { q: "Why is there a pale edge on a dark slide?", a: "The edge pixels can hold some of the old background color. Try a photo taken against a darker wall." },
        { q: "What about glasses?", a: "Look through the lenses for wall color left behind. Use an image editor to touch up those areas." },
      ],
    },
    "/transparent-sticker": {
      title: "Make a Transparent PNG Sticker From a Photo for Free | ToolDrawer",
      description: "Make a transparent sticker from a photo for free. Check the gaps around the subject, save a PNG and optionally trim it to a 512 × 512 square in a terminal.",
      lede: "Cut out one subject for free and save a transparent PNG. The browser keeps the full frame, so crop your photo first for a tighter fit.",
      sections: [
        { h: "How do I make a photo sticker without a box around it?", steps: [
          "Choose a photo with a clear outline, such as a boot with loose laces. Anything crossing the boot can end up in the sticker.",
          "Check the gaps between the laces on White and Dark. Switch back to Transparent and choose Save transparent PNG.",
          "Place the PNG over a bright color. You should see that color around the boot and through the gaps.",
        ], after: "Try the same check with [this flower](/examples/daisy.png) and [its cutout](/examples/daisy-cutout.webp). Look between the petals." },
        { h: "Make a 512 × 512 sticker in a terminal", p: ["Run this on the original photo. It trims empty space and centers the boot in a transparent square with a little padding."],
          code: "npx -y tooldrawer cutout boot.jpg --trim --square 512 -o boot-sticker.png",
          after: "Our 1,600 × 1,200 test picture became a 15 KB PNG. With --trim alone it became 1,153 × 898 pixels and 33 KB." },
      ],
      faq: [
        { q: "Why did the corners turn black when I sent the sticker?", a: "Some apps convert photos to JPEG, which cannot store transparent pixels. Send the original PNG as a file to keep the corners clear." },
        { q: "How do I add a white border?", a: "Open the transparent PNG in an image editor and add an outline or stroke to the layer. This page does not draw one." },
      ],
    },
    "/double-image-size": {
      title: "Double a Thumbnail to an Exact Pixel Width for Free | ToolDrawer",
      description: "Double a 320 × 180 thumbnail to 640 × 360 for free. Set the width, check the height and save a PNG without stretching the image or uploading it.",
      lede: "To double a 320 × 180 thumbnail for free, enter 640 in Export width. The height changes to 360 automatically. Choose Save PNG.",
      sections: [
        { h: "How do I double both dimensions without stretching the image?", steps: [
          "Choose a thumbnail. The preview starts at 4×, so a thumbnail 320 pixels wide opens with an export width of 1,280.",
          "Multiply the original width by two. Enter that number in Export width and check the height beside it.",
          "Choose Save PNG. Open the file properties to confirm 640 × 360 pixels for this example. Check diagonal lines in the saved image for jagged edges.",
        ] },
        { h: "Compared with ordinary resizing", p: [
          "We reduced a 640 × 360 drawing to 320 × 180 and doubled it again. In this test, Image Upscaler came closer to the original than ordinary bicubic resizing. A different image can give a different result.",
          "The PNG grew from 5 KB to 57 KB. For a 3× example, compare [a 224-pixel macaw](/examples/macaw.webp) with [the 672-pixel version](/examples/macaw-3x.webp).",
        ] },
        { h: "Set the same width in a terminal", code: "npx -y tooldrawer upscale thumb.png --width 640 -o thumb-640.png",
          after: "For the full 4× enlargement of the same thumbnail, replace --width 640 with --width 1280 and use a new output name." },
      ],
      faq: [
        { q: "Will my thumbnail fit?", a: "Start with a file up to 12 MB, 600,000 pixels in total and 1,024 pixels per side. A 1,024 × 576 thumbnail fits. A 1,280 × 720 thumbnail is too wide." },
        { q: "Can I choose the height separately?", a: "The height follows the width. For a square result, crop the original to a square first." },
      ],
    },
    "/enlarge-transparent-png": {
      title: "Enlarge a PNG for Free Without Losing Transparency | ToolDrawer",
      description: "Enlarge a transparent logo or badge up to 4× for free. Keep the corners clear, check for a fringe on your slide and save the larger PNG.",
      lede: "Choose a transparent PNG to enlarge it for free without filling in the background. A 256 × 256 badge can become a 1,024 × 1,024 PNG.",
      sections: [
        { h: "How can I tell if my enlarged logo is still transparent?", steps: [
          "Choose the PNG. Zoom in and drag the divider across the outline to compare the original and enlarged edges.",
          "Keep the full 4× size or set Export width to the width you need. Choose Save PNG.",
          "Place the saved file on a colored slide. The color should show through the corners and holes in the logo. Try a dark slide too, so you can spot a pale fringe.",
        ] },
        { h: "What we measured on a 256 × 256 badge", p: ["After enlargement the corners stayed fully clear and the center stayed solid. The soft edge was one to two pixels wide. The file grew from 6 KB to 132 KB."] },
        { h: "How much of a slide will it fill?", p: ["On a 1,920-pixel-wide slide, the original badge covers about 13% of the width at its native size. The enlarged badge covers 53%."] },
      ],
      faq: [
        { q: "What if my logo already has a white box around it?", a: "A white background stays white when enlarged. Use [Background Remover](/remove-background) first and check the cutout. If you see Upscale transparent PNG, choose it to pass the cutout straight to Image Upscaler." },
        { q: "Is there a size limit for the original?", a: "Use a PNG up to 12 MB and 600,000 pixels, with neither side over 1,024 pixels. If you have the original SVG, you can size it directly in a slide editor that supports it." },
      ],
    },
    "/upscale-lettering": {
      title: "Can I Enlarge a Label for Free and Trust the Text? | ToolDrawer",
      description: "Enlarge a label for free and compare the lettering with the original. Small digits can change. Learn what to check before saving the PNG.",
      lede: "Enlarge a label for free and compare it with the original before saving a PNG. The tool can change a digit or invent a letter that was too blurry to read.",
      sections: [
        { h: "How do I check the lettering after enlarging a label?", steps: [
          "Write down what you can read in the original. Choose the image here, then zoom in and slide the divider across one character at a time.",
          "Look closely at similar shapes such as B and 8, 5 and 6, or 0 and D. If a digit is unclear, check another copy or take a sharper photo.",
          "Choose Save PNG for a larger illustration. Reopen it at the size you’ll use and check the text again.",
        ] },
        { h: "When B6 became B8", p: ["We drew “LOT 4078 B6 EXP 09/27” at six font sizes and ran text recognition on the originals and enlarged copies."], list: [
          "At 10 to 20 pixels, the software read every enlarged version correctly.",
          "At 8 pixels, it read “B6” correctly in the original and “B8” in the enlargement.",
          "At 6 pixels, it read the enlarged label as “LOY 4D78 B5 EXP 02127”.",
        ], after: "These results apply to this label. A different font, background or blur can change which characters are easy to confuse." },
      ],
      faq: [
        { q: "Can I recover an unreadable serial number?", a: "No. The model fills in likely shapes, and a likely digit is not evidence. Take a sharper photo or find another record." },
        { q: "What if the label is a small part of a large photo?", a: "Crop a copy around the label first. The upscaler accepts up to 1,024 pixels per side, 600,000 pixels in total and 12 MB." },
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
