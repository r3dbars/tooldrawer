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
    h1: "How can I turn text into a WAV file for free?",
    lede: "Paste English text, choose a voice and press Play. Select Save to download the whole reading as a WAV. Your browser does the work without an account.",
    sections: [
      {
        h: "Check a one-word change in a voiceover",
        steps: [
          "Open [the radio story in Text to Speech](/voice#example) and press Play. Listen for “A tiny radio sat on the windowsill.”",
          "Choose Edit text and replace “tiny” with “red”. Select Done and press Play to hear the change.",
          "Choose Save. Open the WAV in your audio player and check that you hear “red radio” before you use it in your project.",
        ],
      },
      {
        h: "Read articles and drafts aloud",
        p: [
          "Choose Edit text and paste an article, an email or your own draft. Press Play and follow the highlighted words as they are read.",
          "Select a sentence to hear it again. Try [proofreading a draft](/proofread-aloud) at 0.8× to catch missing words.",
        ],
      },
      {
        h: "How it runs on your device",
        p: [
          `The sample can play from a recording. To read your own text, the browser downloads a speech model for your voice. Heart and the other full voices use Kokoro 82M (${DOWNLOAD_SIZE.voice}).`,
          `Luna and Jasper share one Kitten TTS Nano download. Rosie and Bruno share another. Each pair needs ${QUICK_DOWNLOAD_SIZE}.`,
        ],
      },
      {
        h: "What you keep",
        p: ["You get a 24 kHz mono WAV at normal speed. Listen at 1× to hear the pace of the saved file. For [a faster or slower export](/voiceover-timing), use the local command."],
      },
      {
        h: "Limits",
        list: [
          `All ${VOICE_COUNT} voices speak English, with US and UK accents.`,
          "Long texts take longer to prepare on older phones. You can start listening before the whole file is ready.",
          "If a name or number sounds wrong, [try another spelling](/pronounce-names) and replay that sentence.",
        ],
      },
    ],
    faq: [
      { q: "Does it cost anything to save a second take?", a: "No. You can change the words or the voice and save another WAV for free." },
      { q: "Is my text uploaded?", a: "No. Your text is turned into speech in your browser. Basic diagnostics report which tool opened and whether a run worked, never your text. See the [privacy policy](/privacy)." },
      { q: "Can I use my own voice?", a: "You can choose a preset voice. This tool cannot copy a voice from a recording." },
    ],
    related: ["/ai-voiceover", "/presentation-narration", "/agent-narration"],
  },
  {
    path: "/ai-voiceover",
    tool: "voice",
    title: "Free AI Voiceover Generator for Videos | WAV | ToolDrawer",
    description:
      `Turn a video script into a natural AI voiceover and download a WAV for your editor. ${VOICE_COUNT} English voices, no sign-up, and the script stays in your browser.`,
    h1: "How do I make a free AI voiceover for a video?",
    lede: "Paste your English script and pick a narrator. Save the voice as a WAV, then place it under the video in your editor. No account or video upload needed.",
    sections: [
      {
        h: "Match a line to a shot",
        steps: [
          "Choose Edit text and try “Choose the nearest station.” Open Change voice and pick a narrator.",
          "Press Play. Check the word “station” at 1×, the speed you’ll hear in the saved file.",
          "Choose Save and import the WAV into your video editor. Line up “station” with the moment the map pin appears.",
          "Play across the cut. If the last word runs into the next shot, [shorten the line or change the pace](/voiceover-timing).",
        ],
      },
      {
        h: "Tips for a cleaner read",
        list: [
          "Compare [Heart](/examples/speech/v1/af_heart-draft.mp3) and [Michael](/examples/speech/v1/am_michael-draft.mp3) reading the same short draft.",
          "For an exact pause, save two clips and leave a gap between them in the editor.",
          "Check [names and numbers](/pronounce-names) by ear. Write “five kilograms” if you hear “five K G”.",
        ],
      },
      {
        h: "How it runs on your device",
        p: [
          `Your script stays in this browser. The first download depends on the voice you choose. Allow ${DOWNLOAD_SIZE.voice} for the full voices or ${QUICK_DOWNLOAD_SIZE} for a pair of Quick voices.`,
        ],
      },
      {
        h: "What the WAV includes",
        list: [
          "One preset English voice reads the entire script. Save a separate take for each narrator if you need dialogue.",
          "The WAV contains speech alone. To put the words on screen, export your narrated video and open it in [Add Captions](/add-captions).",
        ],
      },
    ],
    faq: [
      { q: "Do I need an account?", a: "No. Open the page, paste your script and save the WAV. Nothing to sign up for." },
      { q: "Can I clone the person in the video?", a: "No. The voices are presets. If viewers could mistake narration for a direct quote, label it as narration." },
    ],
    related: ["/free-text-to-speech", "/voiceover-timing", "/add-captions-to-video"],
  },
  {
    path: "/free-transcription",
    tool: "transcribe",
    title: "Free Audio Transcription Without Uploading | ToolDrawer",
    description:
      "Transcribe English speech from MP3, M4A, WAV or video for free in your browser. Replay the original to check a quote, then copy the words or save a TXT file.",
    h1: "How can I transcribe audio for free without uploading it?",
    lede: "Choose an English recording. Your browser turns it into text on this device without an account. Replay the original, fix mistakes and download a TXT file.",
    sections: [
      {
        h: "Check a quote from a podcast",
        steps: [
          "Open [Speech to Text with an English recording](/transcribe#example) and choose Try a podcast sample.",
          "Replay the original. Check that the podcast started in a closet and moved to a studio. Compare with [the sample text](/examples/podcast.txt).",
          "If a word is wrong, choose Edit text, correct it and select Save edits. Choose Download TXT and open the TXT file to check your changes.",
        ],
      },
      {
        h: "How it works",
        steps: [
          "Select Choose file for audio or video. To use your microphone, get permission from everyone involved, press Record and then Stop when you finish.",
          "Keep this tab open while your device transcribes the English speech.",
          "Check [names and numbers](/verify-voice-memo) against the recording. Use Copy or Download TXT before closing the tab.",
        ],
      },
      {
        h: "How the recording stays on your device",
        p: [
          `Your browser downloads Moonshine Tiny (about ${DOWNLOAD_SIZE.transcribe}) and runs it in this tab. Your recording stays on the device.`,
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
          "Speech to Text does not label speakers. To see when each person spoke, open the same recording in [Identify Speakers](/identify-speakers).",
        ],
      },
    ],
    faq: [
      { q: "How do I replay part of a recording?", a: "If a paragraph starts with a timestamp, select it to play the original from that point. Short clips may have no timestamps. Use the playback bar to go back a few seconds." },
      { q: "Can I download subtitles?", a: "The browser saves plain text. To make a timed SRT or VTT file, run [the local subtitle command](/local-subtitles) on the recording." },
    ],
    related: ["/interview-quote", "/meeting-action-items", "/record-draft"],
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
      h1: "How can I find action items in a meeting recording for free?",
      description: "Transcribe an English meeting on your device. Search the TXT file for promises, then replay each one to check who agreed to do what and by when.",
      lede: "Choose the meeting recording and download the transcript as TXT. Search for “I will” or “I’ll” and replay each match to check the task, owner and deadline.",
      sections: [
        { h: "Turn a promise into a task", steps: [
          "Choose an English meeting you have permission to transcribe. Keep the recording open while you search the downloaded text in an editor.",
          "Play the sentence before and after each match. Someone may have changed the plan a moment later.",
          "Write one line per task in your notes. For example, “Send the final file by Friday. Owner to confirm.” Check any unclear details with the speaker.",
        ] },
        { h: "Phrases to search for", list: [
          "For promises, try “I will”, “I'll”, “I can take” or “leave it with me”.",
          "For dates, look for “tomorrow”, “next week”, “by the” or “before”.",
          "For decisions, try “let’s go with” or “we agreed”.",
          "For loose ends, look for “can someone” or “let me check”.",
        ] },
        { h: "A worked example", p: [
          "We transcribed a 25-second meeting made with three preset voices. Searching for “I will” and “I'll” found these three promises.",
        ], list: [
          "“I will send the final file by Freddy.”",
          "“I'll call the caterer tomorrow morning.”",
          "“Then I'll update the budget by the 12th.”",
        ], after: "The first speaker said Friday. A search for “Friday” would have missed it, so search for the promise and check the date by ear." },
        { h: "Find likely promises in a TXT file", p: ["On Mac or Linux, name the transcript meeting.txt and run this in its folder. It looks for “I will”, “we will” and their contractions in sentences ending in punctuation."],
          code: "grep -oiE '[^.?!]*(I will|I.ll|we will|we.ll)[^.?!]*[.?!]' meeting.txt",
          after: "Check the matches by ear. This search can miss indirect requests such as “Could you send the file?”" },
      ],
      faq: [
        { q: "Does the transcript name the speakers?", a: "No. [Identify Speakers](/identify-speakers) can separate turns in the same recording. Listen to each voice before adding a name." },
        { q: "Can I record the meeting here?", a: `Yes, with everyone’s permission. The microphone stops at ${MAX_RECORDING_MINUTES} minutes. You can also choose an existing file up to ${MAX_FILE_MB} MB.` },
      ],
    },
    "/verify-voice-memo": {
      h1: "How can I check an address in a voice memo for free?",
      description: "Find a street name in a voice memo on your device. Replay the original number, check for corrections and copy the address you confirmed.",
      lede: "Choose the English voice memo and find the street in the transcript. Replay the number in the original audio before copying it. Was it eighteen or eighty?",
      sections: [
        { h: "Which numbers went wrong", p: [
          "In a test with eight preset voices and fourteen house numbers, the transcript got 108 of 112 numbers right. “Eighteen” became “a teen” twice and “eighty” became “A. T.” twice.",
          "For “18 Harbor Lane”, listen for the final n in “eighteen”. If the number is hard to hear, [try a cleaned copy](/clean-voice-memo) and compare it with the original.",
        ] },
        { h: "Check the whole address", steps: [
          "Use a paragraph timestamp or drag the playback bar to just before the street name.",
          "Keep listening for a correction, such as “sorry, the next one along”.",
          "If you’re unsure, ask the speaker. Choose Edit text, correct the address and select Save edits. Select just the address and use your device’s Copy command.",
        ] },
      ],
      faq: [
        { q: "What if I still cannot tell?", a: "Ask the speaker to repeat the number one digit at a time, such as “one eight”." },
        { q: "Will it spell the street name right?", a: "Even familiar names can sound alike. Compare the spelling with a written address from the speaker." },
      ],
    },
    "/interview-quote": {
      h1: "How can I check an interview quote for free?",
      description: "Find a line in an English interview, replay the question and answer on your device, then copy the checked quote with its time in the recording.",
      lede: "Transcribe the interview here, find a distinctive word and replay the original answer. Listen for small words like “can’t” that could reverse the meaning.",
      sections: [
        { h: "Listen for these", list: [
          "In a test of 48 short sentences, “I can approve the budget” became “I can’t approve the budget” twice.",
          "A restart can change an answer. Listen to the end before quoting the first few words.",
          "“That was a great show!” came back with a full stop. Listen for tone before choosing punctuation.",
        ] },
        { h: "Check one quote", steps: [
          "Choose an English recording you have permission to use. Find a word like “budget” with your browser’s Find command.",
          "Select the nearest earlier timestamp or drag the playback bar back to the interviewer’s question. Listen through the answer.",
          "Choose Edit text, correct the line and select Save edits. Copy the verified passage into your notes. If a word is unclear, check with the speaker before quoting it.",
        ], after: "To practice, play [a podcast clip](/examples/podcast.mp3) and check it against [the text we published](/examples/podcast.txt)." },
      ],
      faq: [
        { q: "How do I note where the quote is?", a: "Copy the paragraph timestamp beside the quote. If the clip has no timestamps, note the time shown on the player." },
        { q: "Does it show who is speaking?", a: "Not here. [Identify Speakers](/identify-speakers) shows who spoke when in the same recording." },
      ],
    },
    "/local-subtitles": {
      h1: "How can I make an SRT or VTT subtitle file for free?",
      description: "Create timed English subtitles on your computer with the local ToolDrawer command. Check the first and last lines against the final video.",
      lede: "Run the local command below on your final recording to save timed English subtitles as SRT or VTT. The browser tool here saves plain text only.",
      sections: [
        { h: "Make the file", steps: [
          "Use a computer with Node.js 20.12 or later. Open a terminal in the folder containing your recording. The first run downloads ToolDrawer and its speech model.",
          "Replace clip.wav in the command with your file name. For MP4 or MP3, install ffmpeg first. For WebVTT, change both instances of srt to vtt.",
          "Run the command. Open the result with the video and check the first and last captions against the sound.",
        ], code: "npx -y tooldrawer transcribe clip.wav --format srt -o clip.srt" },
        { h: "What an SRT file looks like", p: ["Each caption has a number, a start and end time and its text. Here are both captions from a 4.8-second test recording."],
          code: "1\n00:00:00,270 --> 00:00:02,350\nThe harbour gate opens at noon.\n\n2\n00:00:03,030 --> 00:00:04,490\nBring the blue ticket." },
        { h: "Attach it to a video", p: ["If clip.wav came from clip.mp4, put clip.mp4 and clip.srt in the same folder. This ffmpeg command creates captioned.mp4 with a subtitle track the viewer can turn on."],
          code: "ffmpeg -i clip.mp4 -i clip.srt -c copy -c:s mov_text captioned.mp4" },
      ],
      faq: [
        { q: "Why are the captions late or early?", a: "Check whether the video was trimmed. Removing two seconds from the start makes the old captions two seconds late. Make fresh subtitles from the final cut and check the timing again." },
        { q: "Can I put captions directly on the picture?", a: "Yes. Open your video in [Add Captions](/add-captions) to create a copy with visible captions. Speech to Text produces English text without translation." },
      ],
    },
    "/lecture-notes": {
      h1: "How do I turn a lecture into searchable notes for free?",
      description: "Transcribe an English lecture, check technical terms against the slides and save a TXT file that you can search by topic.",
      lede: "Choose the lecture recording, check the transcript against your slides and download it as TXT. You get the spoken words. Add your own headings and summary.",
      sections: [
        { h: "Look for sound-alikes", p: [
          "In our test lecture, “tidal range” came out as “title range”. Both words are spelled correctly, so a spelling check can miss the mistake.",
        ] },
        { h: "Check the terms and keep the notes", steps: [
          "Choose an English lecture you have permission to transcribe. List the key terms from the slides.",
          "Search for a term such as “tidal range”. If it is missing, find a nearby word like “tide” and replay that passage.",
          "Use Edit text to correct each match in context. Select Save edits and Download TXT. Give the file a name like 2026-10-12-tides.txt.",
        ] },
        { h: "Search every lecture at once", p: ["Save the TXT files in a folder called lectures. On Mac or Linux, run this from its parent folder to list the files that mention “spring tide”."],
          code: 'grep -il "spring tide" lectures/*.txt' },
      ],
      faq: [
        { q: "Can I record the lecture here?", a: `Ask for permission first. The microphone stops after ${MAX_RECORDING_MINUTES} minutes. For a longer lecture, [open an existing recording](/free-transcription) up to ${MAX_FILE_MB} MB.` },
        { q: "What about equations?", a: "Copy them from the slide. Spoken math loses its layout, and “x squared over two” can be read more than one way." },
      ],
    },
    "/record-draft": {
      h1: "How can I dictate a first draft for free?",
      description: "Speak into your microphone, replay your draft and correct the transcript in your browser. Copy the words or save a TXT file without an account.",
      lede: "Press Record, speak in English and press Stop. Your browser turns the recording into a draft you can edit, copy or download as TXT.",
      sections: [
        { h: "Do not dictate the punctuation", p: [
          "Try “The ferry left early. Can we catch the next one?” Speak naturally. Saying “comma” or “new line” can put those words in your draft.",
          "Check the punctuation yourself. In our test a question and an exclamation both ended with a full stop.",
        ] },
        { h: "From talking to a draft", steps: [
          "Find a quiet spot. Press Record and allow microphone access if prompted. If recording is blocked, choose an existing voice memo instead.",
          "Say one idea at a time. Press Stop, then replay the recording while you read.",
          "Choose Edit text to fix mistakes and delete false starts. Select Save edits, then Copy or Download TXT before leaving the page.",
        ] },
        { h: "Read it once before you send it", p: ["In all three test sentences that mentioned a ferry, the text said “fairy”. Both are real words, so a spelling check can miss the error."] },
      ],
      faq: [
        { q: "What if I restart a sentence?", a: "Both attempts can appear in the text. Repeat the full sentence so it is easier to cut the first try. Then [listen to the revised draft](/proofread-aloud) for any repeated words." },
        { q: "How long can I talk?", a: `Up to ${MAX_RECORDING_MINUTES} minutes in one recording. It stays in browser memory until you clear it or close the tab, so copy the text first.` },
      ],
    },
    "/proofread-aloud": {
      h1: "How can I hear my draft read aloud for free?",
      description: "Listen to an English draft at 0.8× in your browser. Replay a sentence, fix missing or swapped words in your document and check the revision at normal speed.",
      lede: "Paste your English draft and press Play. Follow the highlighted words as you listen. Try 0.8× to catch a missing word or hear “from” where you meant “form”.",
      sections: [
        { h: "Listen for a missing word", steps: [
          "Choose Edit text and try “I left the book on table.” Press Play and listen to the last two words.",
          "Add “the” before “table” and press Play again. Compare the rhythm of the two readings.",
          "Try a paragraph of your draft. Select a sentence to replay it, make corrections in your own document and save it. Paste the revision here for a final listen at 1×.",
        ] },
        { h: "What to check by eye", p: [
          "“Their”, “there” and “they’re” sound alike. Read those words on the page and check capitalization, spelling and punctuation separately.",
          "A strange pronunciation can also be a mistake by the voice. [Test a name](/pronounce-names) before changing the spelling in your document.",
        ] },
      ],
      faq: [
        { q: "How long does a page take?", a: "Heart reads about 178 words a minute, so 500 words take just under 3 minutes at 1×." },
        { q: "Does this change my document?", a: "No. The browser reads the copy you paste on this device. Save your corrections in the original document." },
      ],
    },
    "/pronounce-names": {
      h1: "How do I get a free AI voice to say a name correctly?",
      description: "Test a name in an English sentence. Try a second spelling for the narrator, compare the sound and keep the original spelling in captions.",
      lede: "Play the name in a full sentence. If the voice mispronounces it, try spelling it by sound in the script. Keep the correct spelling on screen.",
      sections: [
        { h: "Test the name before saving", steps: [
          "Start with a pronunciation you can check, such as the person saying their own name. Pick the English voice you plan to use.",
          "Press Play on “Welcome to Lake Mira.” Then try “Welcome to Lake Mee-rah.” Compare both readings with the sound you want.",
          "Save the better take as a WAV and listen once more. Check the name again if you [add captions to the video](/add-captions-to-video).",
        ] },
        { h: "Respellings we tried", p: ["These examples came from the local command. The voice sometimes spelled out an unfamiliar word one letter at a time."], list: [
          "Tamsin was read as letters. “Tam-sin” worked.",
          "Niamh sounded like NYE-um. “Neve” worked. “Neeve” was read as letters.",
          "Siobhan sounded like SHAOW-bahn, and “Shivawn” was read as letters.",
          "Leicester and Worcester matched our target pronunciations as written.",
        ] },
        { h: "Numbers and symbols to write out", list: [
          "For 3/4, write “three quarters” if you hear “three four”.",
          "For 12/04, write the month as a word so the date is clear.",
          "For 5 kg, write “five kilograms” if the voice spells out “K G”.",
        ] },
      ],
      faq: [
        { q: "Will every voice say it the same way?", a: "Pronunciation can vary by voice and device. Test with the narrator and device you will use for the final recording." },
        { q: "Can I type phonetic symbols?", a: "No. Use ordinary letters." },
      ],
    },
    "/presentation-narration": {
      h1: "How can I add narration to my slides for free?",
      description: "Make a separate English voiceover for each slide. Save a WAV, check it against the slide timing and replace one clip when a figure changes.",
      lede: "Paste the notes for one slide, choose an English voice and save a WAV. Insert it on that slide in your presentation app. Repeat for each slide.",
      sections: [
        { h: "How many words fit on a slide?", p: ["We timed the same 52-word script in eight voices with the local command."], list: [
          "Heart: 17.6 seconds",
          "Emma, Nova and Sky: 18.0",
          "Adam: 18.1",
          "Bella: 19.3",
          "Michael: 20.2",
          "George: 20.6",
        ], after: "For a 20 second slide, write about 45 words. That leaves a moment to look at the chart." },
        { h: "Make one clip", steps: [
          "Try “Sales rose from twelve to twenty units.” Press Play and compare both numbers with the chart.",
          "Save the WAV and name it after the slide, such as slide-03.wav.",
          "Insert it on the slide. Play the presentation through the transition and [adjust the timing](/voiceover-timing) if the last word gets cut off.",
        ] },
        { h: "Make the whole deck", p: ["For a longer deck, save the notes as slide-01.txt, slide-02.txt and so on in one folder. With [the local command](/agent-narration) on Mac or Linux, run this in that folder to create a WAV beside each file."],
          code: 'for f in slide-*.txt; do npx -y tooldrawer speak --text-file "$f" --voice George -o "${f%.txt}.wav"; done' },
      ],
      faq: [
        { q: "How do I update one figure?", a: "Edit that slide's text, use the same voice and save again. Check the new length, since “two hundred and twelve” takes longer to say than “two hundred”." },
        { q: "How much space do the WAV files need?", a: "About 48 KB a second. Thirty slides of 20 seconds come to about 29 MB." },
      ],
    },
    "/voiceover-timing": {
      h1: "How can I fit a voiceover into 15 seconds for free?",
      description: "Start with 35 to 40 English words for 15 seconds. Check the WAV against your video and shorten the line or use the local command to change the saved pace.",
      lede: "Try 35 to 40 words, save the WAV and check its length in your editor. Cut words first. The browser speed button changes playback only.",
      sections: [
        { h: "Fit the words to the shot", steps: [
          "Press Play at 1× and leave a little room before the cut. The saved voice always plays at that pace.",
          "Cut what the picture already shows. In our test with Heart, “Open the map and choose the nearest station.” took 3.00 seconds. “Choose the nearest station.” took 2.03.",
          "Save the shorter line. [Place the WAV on the video timeline](/ai-voiceover) and listen across the cut to check the last word.",
        ] },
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
        { h: "Save at a different speed", p: ["To change the pace of the saved file, use [the local speech command](/agent-narration) with --speed. Listen to the new WAV before you replace the old take."],
          code: 'npx -y tooldrawer speak "Open the map and choose the nearest station." --speed 1.25 -o line.wav',
          after: "A 17.6 second script came out at 21.6 seconds at 0.8, 16.6 at 1.1, 14.8 at 1.25 and 11.4 at 1.5." },
      ],
      faq: [
        { q: "Will 40 words always fit?", a: "No. Names, numbers and pauses can stretch a line. Check the actual WAV in your editor before trimming the video." },
        { q: "Can I leave a pause for a visual?", a: "Save the line as two files and place the gap in your editor. You control its length to the frame." },
      ],
    },
    "/agent-narration": {
      h1: "How can my coding agent make a voiceover for free?",
      description: "Run ToolDrawer’s speak command on your computer to save an English WAV. Have your agent verify the file path and duration without sending the script to chat.",
      lede: "Have your agent run ToolDrawer’s speak command locally. It saves an English WAV without a speech API key. Add --json to get the file path and duration.",
      sections: [
        { h: "Make and check a short demo", steps: [
          "Use Node.js 20.12 or later and a folder where demo.wav does not already exist. The first run downloads the package and speech model.",
          "Run the command below. For a private script, replace the quoted sentence with --text-file script.txt and run it yourself.",
          "Check that ok is true, the path points to demo.wav and durationSec is positive. Open the WAV and listen through the word “offline”.",
        ], code: 'npx -y tooldrawer speak "The new map works offline." --voice Heart -o demo.wav --json' },
        { h: "What comes back", p: ["With --json the command prints one object. For the line above it included these fields."],
          code: '{"ok": true, "path": "/your/folder/demo.wav", "voiceName": "Heart", "durationSec": 2.15, "sampleRate": 24000, "bytes": 103244}',
          after: "The command accepts up to 30,000 characters per script. Split a longer script into sections and give each WAV a different name." },
        { h: "Ask your agent", list: [
          "“Use npx -y tooldrawer speak with --text-file script.txt to make intro.wav. Keep the text out of chat. Tell me the path and the length.”",
          "“Make the same line in Heart, Adam, Emma and George as four files so I can pick one.”",
        ] },
        { h: "Voices it can choose", p: ["[Hear Heart](/examples/speech/v1/af_heart-radio.mp3) or try Bella, Nova, Sky, Michael or Adam for a US accent. Emma and George have UK accents. The four Quick voices are available in the browser only."] },
      ],
      faq: [
        { q: "Does my agent need to read the script?", a: "No. Ask it to pass the file path with --text-file and report only the result path and duration. A connected agent that opens the script may share its contents with its provider." },
        { q: "Is there a server version of this?", a: "Agents that use MCP can run the local server and call speak. [Setup](/install) has the command for each client." },
      ],
    },
    "/audio-flashcards": {
      h1: "How can I make English audio flashcards for free?",
      description: "Make two WAV files for each flashcard. Put the question on the front and the answer on the back so you can listen, pause and test yourself.",
      lede: "Save the question and answer as separate WAV files. In a flashcard app that accepts WAV, attach the question to the front and the answer to the back.",
      sections: [
        { h: "Make one card", steps: [
          "Type “Name a planet with rings.” Choose a voice, press Play and save the question as rings-question.wav.",
          "Replace the text with “Saturn.” Save the new reading as rings-answer.wav. Saturn is one possible answer.",
          "Attach the clips and try the card. Make sure you hear only the question until you flip it.",
        ] },
        { h: "Make a set from a list", p: ["Put a file name and a sentence on each line of cards.csv."],
          code: "rings-question,Which planet has rings?\nrings-answer,Saturn." },
        { h: "Turn the list into audio", p: ["Run [the local speech command](/agent-narration) in the folder with your list on Mac or Linux. Use a unique file name for each line, with letters, numbers or hyphens. Check the first pair before making a large set."],
          code: 'while IFS=, read -r name text || [ -n "$name" ]; do npx -y tooldrawer speak "$text" -o "$name.wav" </dev/null; done < cards.csv' },
        { h: "Cards worth making", list: [
          "Try “fifteen” on one card and “fifty” on the next.",
          "One sentence in a US voice such as Heart and a UK voice such as Emma.",
          "A question that needs a full answer, so you practice speaking and not only listening.",
        ] },
      ],
      faq: [
        { q: "How do I leave time to think?", a: "Keep the answer in its own file and flip when you are ready. A fixed silence is too long on easy cards and too short on hard ones." },
        { q: "Can I use it for another language?", a: "The voices are designed for English. Check unfamiliar words against a trusted pronunciation before practicing them." },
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
