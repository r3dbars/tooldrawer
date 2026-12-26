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
    title: "Remove Filler Words From a Video for Free | ToolDrawer",
    description: "Cut ums and uhs from an English video in your browser. Check each cut in the transcript, restore words you want to keep and save a new video. No upload.",
    h1: "How do I remove ums and uhs from a video for free?",
    lede: `Choose an English video up to ${MAX_VIDEO_MINUTES} minutes long in Chrome on a computer. Press Remove fillers, play the edits and save a new copy. Your video stays on your device. No account needed.`,
    sections: [
      {
        h: "Listen for the first word after an um",
        steps: [
          "Choose Try a sample in [Remove Fillers & Pauses](/edit-video#example). The speaker says “The launch is still on track,” then hesitates before “but I need two more days.”",
          "Press Remove fillers. Look for the crossed-out um in the transcript. Play from “the launch” and listen for the start of “but.”",
          "If the cut sounds rushed, click the crossed-out word to put it back. Choose Save video and check the same sentence in the saved copy.",
        ],
      },
      {
        h: "Cut a repeated take by hand",
        p: [
          "If you said the same sentence twice, select the first attempt in the transcript and press Delete. Watch the speaker’s face as the second take starts. A change in posture can make the picture jump. Undo reverses the last edit.",
          `The first download is about ${DOWNLOAD_SIZE["edit-video"]}. Keep this tab open while the browser transcribes the video and while it saves the MP4 or WebM.`,
        ],
      },
    ],
    faq: [
      { q: "Why can I still hear an um?", a: "The transcript can miss a hesitation. The editor also skips cuts that could clip another word or a second voice. If you see the um in the transcript, you can select it and press Delete." },
      { q: "Can I shorten silences too?", a: "Choose Clean up video to do both at once. To keep the words and only [shorten long pauses](/remove-pauses-from-video), use Shorten pauses." },
      { q: "When should I add captions?", a: "Open the saved edit in [Add Captions](/add-captions). Each cut changes the timing of the words that follow it." },
    ],
    related: ["/remove-pauses-from-video", "/add-captions-to-video"],
  },
  {
    path: "/remove-pauses-from-video",
    tool: "edit-video",
    title: "Shorten Long Pauses in a Video for Free | ToolDrawer",
    description: "Shorten silence between sentences without deleting filler words. Preview the new pace, restore a pause and save a shorter video on your computer.",
    h1: "How can I cut long pauses from a video for free?",
    lede: `Use Shorten pauses to trim quiet gaps between spoken words. It leaves the ums in place. Choose an English clip of up to ${MAX_VIDEO_MINUTES} minutes in desktop Chrome. No upload or account needed.`,
    sections: [
      {
        h: "Try it on a two-second silence",
        steps: [
          "In [Remove Fillers & Pauses](/edit-video#example), choose Try a sample. Press Play and listen to the gap after “two more days for testing.”",
          "Select Shorten pauses. Replay that sentence and the question about Tuesday. You should hear a shorter wait and still hear the hesitation before the question.",
          "Watch each join in your own recording. Click a crossed-out pause to restore it if a gesture ends too soon. Press Save video to keep the shorter MP4 or WebM.",
        ],
      },
      {
        h: "Decide which pauses to keep",
        p: [
          `The first model download is about ${DOWNLOAD_SIZE["edit-video"]}. Once the transcript appears, look for the gaps marked in seconds.`,
        ],
        list: [
          "A gap marked “review” stays in place if the picture changes or the editor can’t check it. Leave enough time to read a slide or see a demonstration.",
          "Play a question and its answer together. A beat of silence can make it clear that someone else is about to speak.",
        ],
      },
    ],
    faq: [
      { q: "Will this trim silence at the beginning or end?", a: "No. Shorten pauses needs a word on each side of the gap. Use a video editor to trim the opening or closing shot." },
      { q: "What if I also want to cut filler words?", a: "Use Clean up video, or [remove individual fillers](/remove-filler-words) after checking the pace." },
      { q: "Will my existing subtitles still line up?", a: "After the first cut, the old timings can drift. Make [new subtitles from the shorter file](/local-subtitles) before attaching them." },
    ],
    related: ["/remove-filler-words", "/word-by-word-captions"],
  },
  {
    path: "/horizontal-to-vertical-video",
    tool: "reframe-video",
    title: "Turn a Horizontal Video Vertical for Free | ToolDrawer",
    description: "Make a vertical interview that follows the speaker. Check each handoff, pick another face or stack both people, then save a 9:16 copy without uploading.",
    h1: "How do I make a horizontal video vertical for free?",
    lede: `Choose a wide video up to ${MAX_VIDEO_MINUTES} minutes long. Follow speaker moves the vertical frame as people take turns. Check who stays in view, then save a 9:16 copy with the original sound and length.`,
    sections: [
      {
        h: "Follow a conversation across the screen",
        steps: [
          "Open [Reframe Video](/reframe-video#example) in Chrome on a computer and choose Try a sample. Press Play. The person on the left starts the update and the person on the right asks for more time.",
          "Pause where the voice changes. Select that section on the timeline and click a face in the wide picture to choose who appears in the vertical preview. In a narrow window, open Framing to see the wide shot.",
          "For a quick exchange, try Split screen where both faces are visible. Watch the cut to the close-up, then choose Save video.",
        ],
      },
      {
        h: "Check the speaker on your own footage",
        p: [
          "The sample uses two drawings with known positions. On a real interview, overlapping voices or a face turned away can fool the tracker. Replay the first second of each reply and check whose lips are moving.",
          `Your browser downloads about ${DOWNLOAD_SIZE["reframe-video"]} of models for your footage. It processes the video locally without an account. The saved file is MP4 when supported, otherwise WebM.`,
        ],
      },
    ],
    faq: [
      { q: "Can I keep a guest’s reaction on screen?", a: "Yes. Choose the guest for that section, or stack both people with Split screen when they share the shot." },
      { q: "What if the speaker points to a slide?", a: "Use Whole picture for that section. It keeps the edges of the slide visible over a blurred background. See [how a 9:16 crop affects detail](/vertical-video-9-16)." },
      { q: "Can I make the interview shorter here?", a: "Reframing keeps the full running time. [Cut words and pauses](/edit-video) first, then choose the edited video here." },
    ],
    related: ["/vertical-video-9-16", "/add-captions-to-video"],
  },
  {
    path: "/vertical-video-9-16",
    tool: "reframe-video",
    title: "Crop a Video to 9:16 for Free | ToolDrawer",
    description: "Convert a wide video to 9:16 on your computer. Compare a tight crop with the whole picture, check the edges and save a vertical copy up to 1080 × 1920.",
    h1: "How can I crop a video to 9:16 for free?",
    lede: `Open a wide clip in desktop Chrome and move the gold frame over the part you want to keep. Save video makes a vertical copy up to 1080 × 1920. Videos can be up to ${MAX_VIDEO_MINUTES} minutes long.`,
    sections: [
      {
        h: "Compare a crop with the full width",
        steps: [
          "Choose Try a sample in [Reframe Video](/reframe-video#example). Pause on the wide shot of two people at a desk.",
          "With Follow speaker selected, drag the gold box sideways. Watch how much of the desk disappears from the vertical view.",
          "Choose Whole picture to fit the entire desk over a blurred copy. Try this on a screen recording if the crop cuts off a menu or a line of text.",
          "Check the corners of each section before you press Save video. Reopen the MP4 or WebM and read the smallest text at the size viewers will see it.",
        ],
      },
      {
        h: "Why a 1080p crop can look soft",
        p: [
          "A full-height 9:16 crop from a 1920 × 1080 frame keeps only about 608 pixels across. Enlarging that strip to 1080 pixels cannot recover the lost detail. A 3840 × 2160 original gives you 1215 pixels across before resizing.",
          "A 720p source normally saves at 720 × 1280. Larger sources can also save at that size if the browser cannot encode the larger frame.",
        ],
      },
    ],
    faq: [
      { q: "Can I use a video that is already 9:16?", a: "No. Start with a wider original. Reframing keeps the duration and changes the shape of the picture." },
      { q: "Should I add text before cropping?", a: "Crop first. A narrow frame can cut off the ends of existing lines. [Add captions to the vertical copy](/add-captions) once the framing is final." },
      { q: "Do I need to upload the original?", a: `No. Your computer downloads about ${DOWNLOAD_SIZE["reframe-video"]} for the models and makes the vertical file locally. No account required.` },
    ],
    related: ["/horizontal-to-vertical-video", "/find-video-highlights"],
  },
  {
    path: "/word-by-word-captions",
    tool: "add-captions",
    title: "Add Word-by-Word Captions for Free | ToolDrawer",
    description: "Show one word at a time or highlight it inside a phrase. Preview the timing against English speech and save a video with the words on screen.",
    h1: "How do I add word-by-word captions for free?",
    lede: `In desktop Chrome, choose an English video up to ${MAX_VIDEO_MINUTES} minutes long. Pick One word to show each word alone or Highlight to keep the phrase visible as the speaker talks.`,
    sections: [
      {
        h: "See which style you can read at normal speed",
        steps: [
          "Choose Try a sample in [Add Captions](/add-captions#example). Play [the podcast recording](/examples/podcast.mp3) in the preview and watch for “closet” at the end of the first sentence.",
          "Replay with Highlight. Check whether the color reaches “studio” as you hear it. If short words still flash by too fast, switch to Classic and read the whole phrase with the sound off.",
          "Open Edit text to correct a word. If you add a word, the editor estimates its timing. Press the timestamp beside the line to hear it again, then choose Save video.",
        ],
      },
      {
        h: "Check the last word in the download",
        p: [
          "Open the new MP4 or WebM in a player. Listen for the final word and check it stays readable against the picture. Captions are permanent, so keep the original for another style.",
          `Timing runs on your device without sign-up or video uploads. The speech model is about ${DOWNLOAD_SIZE["add-captions"]}.`,
        ],
      },
    ],
    faq: [
      { q: "Can I compare two colors without starting over?", a: "Yes. Save one version, change the color under Style and save again while the same clip is open." },
      { q: "Can I use timings I already have?", a: "Choose the video and a matching timed words JSON file together to skip transcription. If you [cut out a pause](/remove-pauses-from-video), generate timings for that shorter edit." },
    ],
    related: ["/add-captions-to-video", "/local-subtitles"],
  },
  {
    path: "/add-captions-to-video",
    tool: "add-captions",
    title: "Add Captions to a Video for Free Without a Watermark | ToolDrawer",
    description: "Generate English captions on your computer. Correct names, preview the video on mute and save an MP4 or WebM with permanent captions and no watermark.",
    h1: "How can I add captions to a video for free?",
    lede: `Choose an English video up to ${MAX_VIDEO_MINUTES} minutes long in desktop Chrome. Check the captions and press Save video. You get a copy with permanent captions and no watermark. No account needed.`,
    sections: [
      {
        h: "Make the video easy to follow on mute",
        steps: [
          "In [Add Captions](/add-captions#example), try the sample or choose your final cut. Play it once with sound. In the sample, listen for “We started this podcast in a closet.”",
          "Open Edit text and compare the line with what you heard. On your own video, check names and numbers. Press a line’s timestamp to replay it.",
          "Choose Classic under Style. With your computer muted, check that you can read each phrase before it disappears and that it leaves the picture clear.",
          "Select Save video. Open the downloaded MP4 or WebM and check the last caption against the voice.",
        ],
      },
      {
        h: "Keep a clean original",
        p: [
          "The words become part of the saved picture. To fix a typo later, start from the original video so the new text won’t cover an older caption. Large videos may save at a lower resolution.",
          `The first transcription needs a speech model of about ${DOWNLOAD_SIZE["add-captions"]}. Your video and the words stay in your browser.`,
        ],
      },
    ],
    faq: [
      { q: "Can viewers turn the captions off?", a: "No. For optional subtitles, use the [SRT guide](/local-subtitles) to make a separate timed file with the local command." },
      { q: "Should I add captions before making a vertical version?", a: "First [make the video vertical](/reframe-video), then caption that copy. This keeps the ends of lines inside the narrower frame." },
    ],
    related: ["/word-by-word-captions", "/local-subtitles"],
  },
  {
    path: "/find-video-moments",
    tool: "find-moments",
    title: "Search a Video by Description or Photo for Free | ToolDrawer",
    description: "Find a scene by describing what you see or matching a photo. Check the suggested timestamps, save a still image or cut a clip without uploading your video.",
    h1: "How can I find a scene in a video for free?",
    lede: `Choose a video up to ${MAX_VIDEO_MINUTES} minutes long, describe what appears on screen and press Find. You can also match a photo. Play the suggested moments to check which one you want to keep.`,
    sections: [
      {
        h: "Find the red shoe in the sample",
        steps: [
          "Select Try a sample in [Find Video Moments](/find-moments#example). After the scan, type “a red shoe” and press Find.",
          "Click a result to play it. Look for the shoe in the first three seconds. Choose Save frame to keep a PNG of the match.",
          "Search for “a beach” and look for the palm tree near the end. Now choose Match a reference photo and select the PNG to find the shoe again.",
        ],
      },
      {
        h: "Find an object in your own footage",
        p: [
          "Try a short English description such as “a green kettle on a table.” If the results look alike, add a color or use a still from another angle. Very brief appearances can fall between the frames the browser checks.",
          `The model download is about ${DOWNLOAD_SIZE["find-moments"]}. The scan and photo comparison run locally without an account. Change your search while the video is open to reuse the scan.`,
        ],
      },
    ],
    faq: [
      { q: "Can I search for a line someone said?", a: "No. A search for “shoe” looks for the object on screen. To find the word in a conversation, open the recording in [Speech to Text](/transcribe) and search the transcript." },
      { q: "Can I save a moving clip?", a: "Choose a result, set the time around it and press Save clip. Depending on browser support, you get an MP4 or WebM. If trimming is unavailable, use Copy timestamps to keep the times." },
    ],
    related: ["/find-video-highlights", "/horizontal-to-vertical-video"],
  },
  {
    path: "/find-video-highlights",
    tool: "find-moments",
    title: "Find Video Highlights and Save Clips for Free | ToolDrawer",
    description: "Get suggested highlights from scene changes and sound levels. Review the moments, choose how much to keep and save a clip or a list of times on your device.",
    h1: "How do I find video highlights for free?",
    lede: `Choose a video up to ${MAX_VIDEO_MINUTES} minutes long. Best moments automatically suggests places to replay based on picture changes and, when available, sound levels. Pick the highlights yourself before saving.`,
    sections: [
      {
        h: "Check a suggested highlight before cutting",
        steps: [
          "Choose Try a sample in [Find Video Moments](/find-moments#example). Leave Best moments selected. Watch for the change from a red shoe to a chart, then to a beach.",
          "Click a thumbnail or gold marker. Play through the transition. On a longer video, compare ±2s with ±5s to hear whether the clip starts or ends in the middle of a sentence.",
          "Use Save clip for the selected moment. Open the saved MP4 or WebM and check both ends. If your browser cannot trim the clip, choose Copy timestamps.",
        ],
      },
      {
        h: "What makes a moment stand out?",
        p: [
          "A slide change or a burst of applause can stand out even when the best answer in an interview is quiet. For a particular quote, [check the transcript](/transcribe). For a specific object, [search by description or photo](/find-video-moments).",
          `No account or upload is needed. Your browser downloads about ${DOWNLOAD_SIZE["find-moments"]} and scans the footage on your device.`,
        ],
      },
    ],
    faq: [
      { q: "Does Save JSON keep the clips?", a: "No. It saves a list of moments and their times. Keep the original video for editing. Opening it again in a new tab starts a fresh scan." },
      { q: "Can I make a vertical highlight reel?", a: "Save each clip separately and [turn it vertical](/reframe-video). Use a video editor to join multiple clips into a reel." },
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
