import { VOICE_COUNT } from "./guides.js";
import { SEARCH_PATHS } from "./search-paths.js";
import { DOWNLOAD_SIZE } from "./tools/drawers.js";
import {
  MAX_BROWSER_AUDIO_MB, MAX_FILE_MB, MAX_RECORDING_MINUTES, MAX_REMOVE_MUSIC_MINUTES, MAX_REMOVE_MUSIC_PHONE_MINUTES, MAX_VIDEO_MINUTES,
} from "./tools/limits.js";
import { QUICK_DOWNLOAD_SIZE } from "./tools/quick-voices.js";

// Task pages answer one search with the working tool on the page. Every claim
// here must stay true of the tool it opens: sizes come from DOWNLOAD_SIZE
// (src/tools/drawers.js), formats from src/guides.js, privacy from /privacy. Describe other products by behavior only, never by name.
// Text may hold internal links as [label](/path). Nothing else is markup.
// Sections hold paragraphs (p), an ordered how-to (steps), a bullet list (list) and a
// command or its output (code), in that order, then a closing paragraph (after).
// A step that starts in the page's own tool says "in [Tool](/tool#example)".
// answerFirst puts the first section above the tool.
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
          "Press Play in [Text to Speech](/voice#example) to hear the radio story. Listen for “A tiny radio sat on the windowsill.”",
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
        p: ["You get a 24 kHz mono WAV at the speed you hear, with the voice at the same pitch. For [an exact pace](/voiceover-timing), use the local command."],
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
          "Press Play. Check the word “station” at 1×. The file saves at the speed you hear.",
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
    related: ["/presentation-narration", "/local-subtitles"],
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
          "Choose Try a podcast sample in [Speech to Text](/transcribe#example).",
          "Replay the original. Check that the podcast started in a closet and moved to a studio. Compare with [the sample text](/examples/podcast.txt).",
          "If a word is wrong, choose Edit text, correct it and select Save edits. Choose Save TXT and open the TXT file to check your changes.",
        ],
      },
      {
        h: "How it works",
        steps: [
          "Select Choose file for audio or video. To use your microphone, get permission from everyone involved, press Record and then Stop when you finish.",
          "Keep this tab open while your device transcribes the English speech.",
          "Check [names and numbers](/verify-voice-memo) against the recording. Use Copy or Save TXT before closing the tab.",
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
    path: "/transcribe-audio-in-claude",
    tool: "transcribe",
    title: "Can Claude Transcribe Audio? Add This Free Tool | ToolDrawer",
    description:
      "Claude reads documents and images, not recordings. Add ToolDrawer to transcribe English speech in the chat for free. The audio file stays on your device.",
    h1: "Can Claude transcribe an audio file?",
    lede: "Not by itself. Claude’s help page lists documents and images, with no audio formats. Add ToolDrawer and Claude can open a free transcriber in the chat, or use it right here.",
    sections: [
      {
        h: "Add it to Claude once",
        steps: [
          "Open [the Claude setup](/install#claude) and choose Open in Claude. Keep No sign-in, then choose Add.",
          "Start a chat. Select + → Connectors and turn on ToolDrawer.",
          "Type “Open ToolDrawer to transcribe a voice memo.” A panel opens under Claude’s reply.",
          "Choose your recording inside the panel. Leave it out of the message box, because files attached there go to your chat provider.",
          "Fix any wrong words, then choose Send to chat. Now ask for a summary, a to-do list or a reply.",
        ],
      },
      {
        h: "What Claude gets",
        p: [
          "Claude gets the words you send. The recording is turned into text on your device and is not uploaded. If the memo is private, copy the text here on the website and keep it out of the chat.",
        ],
      },
      {
        h: "Good to know before you start",
        list: [
          `The first use downloads a ${DOWNLOAD_SIZE.transcribe} speech model. After that it opens from your device.`,
          "It understands English. Loud rooms and people talking over each other cause mistakes, so check names, dates and amounts.",
          "Claude Free allows one added connector. On a work plan, an owner has to add it.",
          "To use it on a phone, add ToolDrawer on claude.ai first. It then shows up in the Claude app.",
        ],
      },
    ],
    faq: [
      { q: "Why does Claude say it can’t open my MP3 or M4A?", a: "Its upload list covers files it can read or look at, such as PDFs and photos. Turn the recording into text first and Claude can work with every word." },
      { q: "Do I have to pay for the transcriber?", a: "No. ToolDrawer is free and has no account. It runs on your own computer or phone, so there are no minutes to buy." },
      { q: "Can Claude tell me who said what?", a: "Speech to Text gives you one transcript without names. Ask Claude to open [Identify Speakers](/identify-speakers) when you need to know who was talking." },
    ],
    related: ["/free-transcription", "/meeting-action-items", "/clean-voice-memo"],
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
          "Choose Cut out the daisy sample in [Background Remover](/cutout#example).",
          "Switch between Dark and White. Look for missing petal tips and bits of the old background in the gaps.",
          "Switch back to Transparent and choose Save transparent PNG. Place the file on a colored slide. The slide color should show between the petals.",
        ],
      },
      {
        h: "What does my browser download?",
        p: [
          `The first time you use the tool, your browser downloads about ${DOWNLOAD_SIZE.cutout} for the background removal model. It runs in this tab.`,
          "On a computer, a photo with small gaps inside the subject can download a second model, a little larger than the first. It fills holes the first model cut by mistake.",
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
    lede: "Reduce hum or hiss for free in your browser. Choose a recording up to 2 hours long, compare Original and Cleaned on a quiet word, then save a WAV.",
    sections: [
      {
        h: "Check that the voice still sounds clear",
        steps: [
          "Choose Clean the noisy clip sample in [Clean Up Audio](/clean-audio#example). For your own recording, choose a WAV, MP3, M4A or video file your browser can decode.",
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
        p: ["Save clean WAV gives you a 48 kHz recording. Stereo stays stereo. Leave Shorten pauses off to keep the original timing. Keep the source file too."],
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
      { q: "Can I remove background noise from a video?", a: "Choose a video with audio your browser can play, up to 2 hours long. Save the cleaned speech as a WAV. In your video editor, mute the original track and align the WAV with the start of the video. Leave Shorten pauses off to keep speech in sync." },
      { q: "Will my recording stay in stereo?", a: "Yes. The left and right sides are cleaned separately and saved in their own places. A mono recording stays mono. The terminal version still saves one channel." },
      { q: "Can I get a transcript of the cleaned audio?", a: `For English speech, choose Transcribe under Save clean WAV. It works for recordings up to about 90 minutes.` },
    ],
    related: ["/clean-before-transcribing", "/video-dialogue"],
  },
  {
    path: "/upscale-small-image",
    tool: "upscale",
    title: "Free Small Image Upscaler | Enlarge up to 4× | ToolDrawer",
    description:
      "Enlarge a small image up to 4× for free in your browser. Compare the original and enhanced versions, set the width and save it. No upload or account.",
    h1: "Enlarge a small image up to 4× for free",
    lede: "Enlarge a JPG, PNG, WebP or HEIC in your browser. A JPG or HEIC saves as a JPG, the rest as a PNG. Input limits are 1,024 pixels per side and 12 MB, and 600,000 pixels in total on a phone or tablet.",
    sections: [
      {
        h: "How do I make a 240 × 160 photo four times as wide?",
        steps: [
          "Choose Upscale the butterfly sample in [Image Upscaler](/upscale#example).",
          "Use + to zoom in. Drag the divider across a wing to compare Original with Enhanced. Look for a second outline along the edge.",
          "Leave Export width at 960 and choose Save PNG. Open the saved file and check that it measures 960 × 640 pixels.",
        ],
      },
      {
        h: "Will my image fit?",
        p: [
          "On a computer, any image up to 1,024 × 1,024 fits. On a phone or tablet, multiply the width by the height. An 800 × 750 thumbnail fits exactly. A 900 × 900 image has 810,000 pixels, so crop it to the part you need first.",
        ],
      },
      {
        h: "Choose the size you need",
        p: ["The preview shows the full 4× enlargement. For a narrower image, enter a lower Export width and check the height beside it. The tool resizes the image when you save, so check the saved file at the size you’ll use it."],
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
    related: ["/double-image-size", "/enlarge-transparent-png"],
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
          "Press Try a sample in [Remove Fillers & Pauses](/edit-video#example). It adds two ums to [this spoken update](/examples/speech/v1/af_heart-draft.mp3). The speaker says “The launch is still on track,” then hesitates before “but I need two more days.”",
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
    related: ["/reframe-video", "/local-subtitles"],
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
          "In [Remove Fillers & Pauses](/edit-video#example), choose Try a sample. It adds a two-second gap to [this spoken update](/examples/speech/v1/af_heart-draft.mp3). Press Play and listen after “two more days for testing.”",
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
    related: ["/reframe-video", "/word-by-word-captions"],
  },
  {
    path: "/horizontal-to-vertical-video",
    tool: "reframe-video",
    title: "Turn a Horizontal Interview Vertical, Speaker in Frame | ToolDrawer",
    description: "Make a vertical interview that follows the speaker. Check each handoff, pick another face or stack both people, then save a 9:16 copy without uploading.",
    h1: "How do I make a horizontal interview vertical and follow the speaker?",
    lede: `Choose a wide video up to ${MAX_VIDEO_MINUTES} minutes long. Follow speaker moves the vertical frame as people take turns. Check who stays in view, then save a free 9:16 copy with the original sound and length.`,
    sections: [
      {
        h: "Follow a conversation across the screen",
        steps: [
          "In Chrome on a computer, choose Try a sample in [Reframe Video](/reframe-video#example). Press Play. The person on the left speaks with [this voice](/examples/speech/v1/af_heart-draft.mp3) and the person on the right with [this one](/examples/speech/v1/am_michael-draft.mp3).",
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
    related: ["/add-captions-to-video", "/local-subtitles"],
  },
  {
    path: "/vertical-video-9-16",
    tool: "reframe-video",
    title: "Crop a Video to 9:16 Without Losing the Edges | ToolDrawer",
    description: "Fit a wide video into 9:16 for free on your computer. Keep the whole picture over a blurred copy or drag a tight crop, then save up to 1080 × 1920.",
    h1: "How can I crop a video to 9:16 without cutting off the edges?",
    lede: `Choose Whole picture to keep the full width over a blurred copy, or drag the blue frame to pick what stays. For a video with several sections, choose Apply to all. It’s free in desktop Chrome for videos up to ${MAX_VIDEO_MINUTES} minutes and saves up to 1080 × 1920.`,
    sections: [
      {
        h: "Compare a crop with the full width",
        steps: [
          "Choose Try a sample in [Reframe Video](/reframe-video#example). Pause on the wide shot of two people at a desk.",
          "With Follow speaker selected, drag the blue box sideways. Watch how much of the desk disappears from the vertical view.",
          "Choose Whole picture to fit the entire desk over a blurred copy in this section. Choose Apply to all to keep the full width throughout the video.",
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
    title: "Add Captions So a Video Works on Mute, Free | ToolDrawer",
    description: "Generate English captions on your computer. Correct names, preview the video on mute and save an MP4 or WebM with permanent captions and no watermark.",
    h1: "How can I caption a video so people can follow it on mute?",
    lede: `Choose an English video up to ${MAX_VIDEO_MINUTES} minutes long in desktop Chrome. Read each phrase with the sound off, fix mistakes and press Save video. The copy has permanent captions and no watermark. No account needed.`,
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
    related: ["/word-by-word-captions", "/remove-filler-words"],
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
          "Try a short English description such as “a green kettle on a table.” If the results look alike, add a color or match a still from another angle. To find headphones, try [this photo of a yellow pair](/examples/studio.webp). Very brief appearances can fall between the frames the browser checks.",
          `The model download is about ${DOWNLOAD_SIZE["find-moments"]}. The scan and photo comparison run locally without an account. Change your search while the video is open to reuse the scan.`,
        ],
      },
    ],
    faq: [
      { q: "Can I search for a line someone said?", a: "No. A search for “shoe” looks for the object on screen. To find the word in a conversation, open the recording in [Speech to Text](/transcribe) and search the transcript." },
      { q: "Can I save a moving clip?", a: "Choose a result, set the time around it and press Save clip. Depending on browser support, you get an MP4 or WebM. Add captions and Reframe open the clip in those tools without saving it first. If trimming is unavailable, use Copy timestamps to keep the times." },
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
          "Click a thumbnail or blue marker. Play through the transition. Exact keeps only that scene. On a longer video, compare ±2s with ±5s to hear whether the clip starts or ends in the middle of a sentence.",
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
      { q: "Does Save list keep the clips?", a: "No. It saves a sheet of the moments and their times, which a spreadsheet opens. Keep the original video for editing. Opening it again in a new tab starts a fresh scan." },
      { q: "Can I make a vertical highlight reel?", a: "Pick a clip and choose Reframe to [turn it vertical](/reframe-video). Use a video editor to join multiple clips into a reel." },
    ],
    related: ["/remove-pauses-from-video", "/add-captions-to-video"],
  },
  {
    path: "/who-is-speaking",
    tool: "identify-speakers",
    title: "See Who Spoke When in a Meeting Recording Free | ToolDrawer",
    description: "Find who spoke when in a meeting, interview or podcast. Label up to eight speakers, review overlapping turns and save JSON, SRT, VTT or TXT locally.",
    h1: "See who spoke when in a meeting recording",
    lede: "Choose a recording with up to eight voices. Identify Speakers groups speech by voice for free on your device. Replay each voice, give it a name and choose Save TXT for a timeline of who spoke when.",
    sections: [
      {
        h: "Check who answered a question",
        steps: [
          "Choose your recording or select Try a sample in [Identify Speakers](/identify-speakers#example). In the sample, [one voice](/examples/speech/v1/af_heart-draft.mp3) alternates with [another](/examples/speech/v1/am_michael-draft.mp3).",
          "Select a colored bar to hear that turn. In a meeting, play the question and the reply, especially if the answer starts before the question ends.",
          "Name the voices you recognize. If just one reply has the wrong label, change the speaker on that row. Choose Save TXT for a list of times and speakers.",
        ],
      },
      {
        h: "Read a saved timeline",
        p: ["Suppose the host announces when the gate opens and a guest reminds you which ticket to bring. Without a transcript, the TXT file shows just the times and labels."],
        code: "00:00 - 00:02 Host\n00:03 - 00:04 Guest",
        after: "Replay from 00:03 to check the ticket reminder. To keep the words beside each name, choose Add the words or [attach timed subtitles](/identify-speakers-in-audio) before saving.",
      },
      {
        h: "What the times tell you",
        list: [
          "Save JSON if you also want each speaker’s total speaking time.",
          "Two bars can overlap. Brief interruptions and similar voices can lead to a wrong label. Replay the exchange before quoting anyone.",
          `Choose one audio or video file up to ${MAX_FILE_MB} MB. Your browser needs to be able to decode the sound. The first use downloads about ${DOWNLOAD_SIZE["identify-speakers"]}.`,
        ],
      },
    ],
    faq: [
      { q: "Do I have to name every turn?", a: "No. Rename Speaker 1 once to change all the turns with that label. If only one reply is wrong, use the speaker menu on that row." },
      { q: "Will the timeline include what people said?", a: "Choose Add the words to put English speech beside each speaker. The timeline alone gives you speakers and times. If you only need the words, [transcribe the recording](/free-transcription) and download the text." },
    ],
    related: ["/interview-quote", "/meeting-action-items"],
  },
  {
    path: "/identify-speakers-in-audio",
    tool: "identify-speakers",
    title: "Add Speaker Names to a Transcript or Subtitles Free | ToolDrawer",
    description:
      "Label the voices in an interview, add the words and save a transcript or subtitles with speaker names. Free, on your device.",
    h1: "Add speaker names to an interview transcript",
    lede: "Choose the interview recording, then Add the words. You can also attach a timed transcript from the same edit. Listen to each voice and type its name or role. Choose Save TXT for a readable transcript or Save SRT for subtitles with visible names.",
    sections: [
      {
        h: "Label the host and guest in an interview",
        steps: [
          "Choose a WAV, MP3 or M4A. For English speech, select Add the words. If you already have a timed SRT, VTT or JSON file, such as [subtitles you made earlier](/local-subtitles), select Attach transcript. Plain TXT has no timing.",
          "Press Play beside each speaker. Type Host for the interviewer and Guest for the other voice. If two labels sound alike, check a second answer. Use Merge into… only if both labels belong to one person.",
          "Replay the first exchange. If a reply has the wrong name, change the speaker on that row. If the voice belongs to nobody on the list, choose Someone else.",
        ],
      },
      {
        h: "Check the names in the saved file",
        p: ["Suppose the host gives the opening time and the guest mentions the ticket. With the words added, Save TXT gives you the start time, speaker and words together."],
        code: "00:00 Host: The harbour gate opens at noon.\n00:03 Guest: Bring the blue ticket.",
        after: "For subtitles, choose Save SRT and play the file with the interview. Check that “Guest: Bring the blue ticket.” appears as the guest speaks. Save VTT stores the name in a voice tag, which your player may leave hidden.",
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
      { q: "Why do my subtitles show only speaker names?", a: "The recording alone gives you a [speaker timeline](/who-is-speaking). Choose Add the words or Attach transcript, check that the words appear beside the speakers and save again." },
    ],
    related: ["/interview-quote", "/meeting-action-items"],
  },
  {
    path: "/remove-background-music",
    tool: "remove-music",
    title: "Remove Music Behind a Voice Recording for Free | ToolDrawer",
    description: "Separate speech from background music for free in your browser. Compare the voice and backing track with the original, then save either as a stereo WAV.",
    h1: "Remove background music from a voice recording",
    lede: `Separate speech from music for free and save either track as a stereo WAV. Choose a file up to ${MAX_BROWSER_AUDIO_MB} MB. The limit is ${MAX_REMOVE_MUSIC_PHONE_MINUTES} minutes on phones and tablets or ${MAX_REMOVE_MUSIC_MINUTES} minutes on desktop.`,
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
        h: "Before you use the result",
        list: [
          `The first use downloads about ${DOWNLOAD_SIZE["remove-music"]}. Your recording stays on your device.`,
          "Singing can stay with the spoken voice. If the host talks over a chorus, listen to that section before using the result.",
          "For a fan, hum or hiss behind speech, use [Clean Up Audio](/clean-audio).",
        ],
      },
    ],
    faq: [
      { q: "How do I remove background music from audio for free?", a: "Open the clip in Remove Background Music and choose Voice only to hear the speech. Choose Save voice WAV to keep that track. No upload or account is required." },
      { q: "How much audio can I separate at once?", a: `Choose one file up to ${MAX_BROWSER_AUDIO_MB} MB. The time limit is ${MAX_REMOVE_MUSIC_MINUTES} minutes on desktop and ${MAX_REMOVE_MUSIC_PHONE_MINUTES} minutes on phones and tablets.` },
      { q: "Can I transcribe just the voice?", a: "Yes. For English speech, open More options and choose Transcribe. If a fan or hiss is still behind the voice, choose Clean up voice first and transcribe from there. Check the words where the music was loudest." },
    ],
    related: ["/remove-music-from-video", "/transcribe"],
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
          `Choose a file up to ${MAX_BROWSER_AUDIO_MB} MB. Clips can run for ${MAX_REMOVE_MUSIC_MINUTES} minutes on a desktop or ${MAX_REMOVE_MUSIC_PHONE_MINUTES} minutes on a phone or tablet.`,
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
    related: ["/video-dialogue", "/add-captions-to-video"],
  },
  ...workflowPages(),
];

for (const page of SEARCH_PAGES) {
  if (SEARCH_PATHS[page.path]?.[0] !== page.tool) throw new Error("Task page out of sync: " + page.path);
}
if (SEARCH_PAGES.length !== Object.keys(SEARCH_PATHS).length) throw new Error("Task page missing copy");

export const SEARCH_PAGE_BY_PATH = new Map(SEARCH_PAGES.map(page => [page.path, page]));

const LINK = /\[([^\]]+)\]\((#tool-panels|\/(?:[a-z0-9-]*(?:#(?:example|claude))?|examples\/(?:speech\/v1\/)?[a-z0-9_-]+\.(?:mp3|webp|png|txt|srt)))\)/g;
/**
 * On the page the tool sits above these steps, so a second copy would only lose
 * what someone opened. Markdown has no tool above, so it keeps the full link.
 */
export const inToolAbove = text => text.replace(/\b(in) \[[^\]]+\]\(\/[a-z-]+#example\)/gi, "[$1 the tool above](#tool-panels)");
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
  const guides = {
    "/podcast-intro": {
      related: ["/shorten-podcast-pauses", "/voiceover-timing"],
      description: "Clean a podcast interview and make a spoken intro for free. Save both WAV files, then join them with a short pause using an editor or ffmpeg.",
      lede: "Clean the interview here. Make a separate intro in Text to Speech. Both tools are free and run on your device. Join the two WAV files in an editor or with ffmpeg.",
      sections: [
        { h: "Prepare the two clips", steps: [
          "Choose an interview up to 2 hours long. Compare Original and Cleaned during the quietest answer. Select Cleaned and choose Save clean WAV.",
          "In [Text to Speech](/voice), try a short English introduction like “Today we meet the baker who starts work at midnight.” Press Play and listen for the last word.",
          "Save the intro as a WAV. For the command below, name the files intro.wav and interview-clean.wav.",
        ] },
        { h: "Join them with ffmpeg", p: [
          "The cleaned interview is 48 kHz, in stereo if your recording was. This command matches the intro to it, adds 0.6 seconds of silence and joins the two.",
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
      related: ["/remove-music-from-video", "/local-subtitles"],
      title: "Clean Up the Audio in a Video and Keep It in Sync | ToolDrawer",
      description: "Reduce noise in video dialogue for free. Keep the original timing, save a WAV and replace the camera sound in an editor or with ffmpeg.",
      lede: "Choose a video up to 2 hours long. Leave Shorten pauses off to keep speech in sync. Cleanup is free and gives you a WAV to put back under the picture.",
      sections: [
        { h: "Replace the camera sound in an editor", steps: [
          "Compare Original and Cleaned on a quiet line. Select Cleaned and choose Save clean WAV.",
          "Line the WAV up with the start of the original audio in your editor. Mute the camera track.",
          "Watch for the lips closing on a word like “map” near the start and again near the end. If both match, export the video.",
        ], after: `For English clips up to ${MAX_VIDEO_MINUTES} minutes long, use desktop Chrome to open the exported video in [Add Captions](/add-captions). Check the last line on mute.` },
        { h: "Swap the sound without an editor", p: ["For a video called clip.mp4 and a cleaned track called clip-clean.wav, run this ffmpeg command in their folder. It copies the picture and encodes only the new sound."],
          code: "ffmpeg -i clip.mp4 -i clip-clean.wav -map 0:v -map 1:a -c:v copy -c:a aac final.mp4",
          after: "The first map takes the picture from the video. The second takes the sound from the WAV. In our test both came out 12.0 seconds long." },
        { h: "What changes in the sound", p: ["A stereo camera track gives you a stereo WAV, so a car that passes from left to right still does. Surround sound becomes one channel. Keep the camera track for shots where the surround matters."] },
      ],
      faq: [
        { q: "How can I clean up video dialogue for free without losing sync?", a: "Use Clean Up Audio to reduce steady noise on your device. Keep every pause, including the silence before the first word. Replace the sound with the cleaned WAV and check the last line for drift." },
        { q: "Why do I hear the voice twice?", a: "Mute the camera track and play the WAV alone. If you still hear a room echo, noise reduction cannot reliably remove it." },
        { q: "What if my video will not open here?", a: "The browser has to decode its sound. Export the audio from your editor as WAV, MP3 or M4A and choose that file." },
      ],
    },
    "/fan-noise": {
      related: ["/clean-before-transcribing", "/video-dialogue"],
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
      related: ["/podcast-intro", "/remove-pauses-from-video"],
      description: "Shorten quiet gaps between sentences in a podcast for free. Preview the cuts, undo them or save a shorter WAV. Use the terminal to set your own pause length.",
      lede: "Trim pauses for free in recordings up to 2 hours. A quiet gap of 0.9 seconds or more becomes 0.45 seconds. Shorter gaps stay.",
      sections: [
        { h: "What gets cut", p: ["We tested five lengths of silence between two sounds. The quiet at the start and end of each clip stayed in place."], list: [
          "Gaps of 0.5 and 0.8 seconds stayed the same.",
          "A 0.9-second pause shrank to 0.45 seconds.",
          "Both the 2-second and 4-second gaps also shrank to 0.45 seconds. The longer gap saved 3.55 seconds.",
        ] },
        { h: "Shorten and check", steps: [
          "Choose a podcast episode and wait for the cleaned version.",
          "Choose Shorten pauses. The page shows how many seconds it saved.",
          "Play across the longest pause. Choose Undo if the answer now sounds rushed. Otherwise select Shortened and choose Save shortened WAV.",
        ] },
        { h: "Choose your own lengths", p: ["The terminal version takes both numbers in milliseconds. This one cuts gaps of 0.6 seconds or more down to 0.25."],
          code: "npx -y tooldrawer clean-audio episode.wav --shorten-pauses --min-ms 600 --keep-ms 250 -o episode-tight.wav" },
      ],
      faq: [
        { q: "How can I shorten long pauses in a podcast for free?", a: "Use Shorten pauses in Clean Up Audio to trim quiet gaps between voices on your device. For example, a two-second pause becomes 0.45 seconds, saving 1.55 seconds." },
        { q: "Why was nothing cut?", a: "A gap counts only if it is quiet after cleaning. Music, laughter or a second voice can keep it above that threshold." },
        { q: "When should I leave pauses in?", a: "When the sound has to match something else, such as a video, finished captions or music. Everything after a shortened gap moves earlier. If you shorten the pauses, [make new subtitles](/local-subtitles) from the saved WAV." },
      ],
    },
    "/clean-before-transcribing": {
      related: ["/verify-voice-memo", "/interview-quote"],
      title: "Should You Clean Up Audio Before Transcribing It? | ToolDrawer",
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
          "Choose an English excerpt up to 10 minutes and 200 MB. Run it through [Speech to Text](/transcribe) and choose Save TXT.",
          "Clean the same excerpt here. Choose Transcribe under Save clean WAV. Save the second TXT with a different name.",
          "Replay disagreements against the original. If one version says “fifteen” and the other says “fifty”, check the number before keeping either one.",
        ] },
      ],
      faq: [
        { q: "Can I clean up noisy audio and transcribe it for free?", a: "Yes. Clean Up Audio can send the cleaned clip directly to Speech to Text on your device. Try it when a loud fan masks whole sentences. The browser transcribes English and saves plain text." },
        { q: "Why can clearer audio give a worse transcript?", a: "Soft sounds such as s, f and t can resemble hiss. Cleaning can remove some of them along with the noise. Listen for the missing sound in the original." },
      ],
    },
    "/long-interview-audio": {
      related: ["/interview-quote", "/identify-speakers-in-audio"],
      description: "Clean a recording of up to 2 hours in your browser. Plan for about 346 MB of WAV per hour, twice that in stereo, and see what to check when the file is done.",
      lede: "Clean up to 2 hours of interview audio for free without uploading it. The saved WAV takes about 346 MB per hour in mono and 691 MB in stereo. Leave several GB of space for playback and export.",
      sections: [
        { h: "How big the files get", p: ["The export is 48 kHz at 16 bits. In mono that is 5.76 MB a minute, however large the source was. Stereo takes twice as much."], list: [
          "10 minutes: 58 MB",
          "30 minutes: 173 MB",
          "1 hour: 346 MB",
          "2 hours: 691 MB",
        ], after: "While you compare, the browser also keeps an original and a cleaned copy. For 2 hours of mono those two take about 1.4 GB. Stereo needs 2.8 GB." },
        { h: "Check the result without hearing all of it", steps: [
          "Try a five-minute excerpt with the quietest guest first. Compare a soft answer on Original and Cleaned.",
          "Choose the whole interview and keep the tab open. When it finishes, select Cleaned and choose Save clean WAV.",
          "In the saved file, play the first question, an answer near the middle and the last ten seconds. The length should match the source.",
        ] },
      ],
      faq: [
        { q: "Can I clean a two-hour interview for free in my browser?", a: "Yes, if your browser can decode the recording in pieces and has enough storage. Clean Up Audio saves about 691 MB for two hours of mono, or 1.4 GB in stereo. You can keep the WAV without an account." },
        { q: "Why did a short clip work but the interview failed?", a: "Above 10 minutes or 200 MB, some browsers cannot stream the audio from your file. Split the interview at a natural break and clean each part." },
        { q: "Can I transcribe the full interview?", a: `Transcribe is under Save clean WAV for recordings up to about 90 minutes. For a two-hour interview, save the WAV, split it into two one-hour files and open each in [Speech to Text](/transcribe). Shorten pauses works at any length.` },
      ],
    },
    "/clean-voice-memo": {
      related: ["/verify-voice-memo", "/clean-before-transcribing"],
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
        ], after: "For a written copy, open the saved English memo in [Speech to Text](/transcribe). Replay the address to check the digits." },
      ],
      faq: [
        { q: "How can I make a noisy voice memo clearer for free?", a: "Choose the memo in Clean Up Audio to reduce steady hiss or traffic. Play the unclear phrase on both versions. Cleanup cannot bring back a word the microphone missed." },
        { q: "Can I keep the memo as an M4A?", a: "You can open an M4A your browser can decode. The cleaned copy is a WAV, about 5.8 MB a minute in mono. Keep the original M4A or convert the WAV in an audio editor." },
      ],
    },
    "/meeting-action-items": {
      related: ["/identify-speakers-in-audio", "/interview-quote"],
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
          code: `grep -oE '[^.?!]+[.?!]' meeting.txt | grep -iwE "(I|we)( will|'ll|’ll)"`,
          after: "Check the matches by ear. This search can miss indirect requests such as “Could you send the file?”" },
      ],
      faq: [
        { q: "Does the transcript name the speakers?", a: "No. [Identify Speakers](/identify-speakers) can separate turns in the same recording. Listen to each voice before adding a name." },
        { q: "Can I record the meeting here?", a: `Yes, with everyone’s permission. The microphone stops at ${MAX_RECORDING_MINUTES} minutes. You can also choose an existing file up to ${MAX_FILE_MB} MB.` },
      ],
    },
    "/verify-voice-memo": {
      related: ["/clean-before-transcribing", "/free-transcription"],
      title: "Check a House Number in a Voice Memo Transcript | ToolDrawer",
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
      related: ["/identify-speakers-in-audio", "/clean-before-transcribing"],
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
      related: ["/remove-pauses-from-video", "/word-by-word-captions"],
      answerFirst: true,
      h1: "How can I make an SRT or VTT subtitle file for free?",
      description: "Create timed English subtitles on your computer with the local ToolDrawer command. Check the first and last lines against the final video.",
      lede: "Use the local transcribe command on your final audio or video to make timed English subtitles for free. Use SRT for the MP4 example below or VTT if your player asks for WebVTT.",
      sections: [
        { h: "Make the file", steps: [
          "Use a computer with Node.js 20.12 or later. Open a terminal in the folder containing your recording. The first run downloads ToolDrawer and its speech model.",
          "Replace clip.wav with your file name. For files other than WAV, install ffmpeg first. For WebVTT, use --format vtt -o clip.vtt.",
          "Run the command. Open the result with the video and check the first and last captions against the sound.",
        ], code: "npx -y tooldrawer transcribe clip.wav --format srt -o clip.srt" },
        { h: "What an SRT file looks like", p: ["Each caption has a number, a start and end time and its text. Here are both captions from a 4.8-second test recording."],
          code: "1\n00:00:00,270 --> 00:00:02,350\nThe harbour gate opens at noon.\n\n2\n00:00:03,030 --> 00:00:04,490\nBring the blue ticket.",
          after: "The second line starts at 3.03 seconds. Replay from the two-second mark and check that “Bring” lines up with the voice. To show who says it, [add speaker names](/identify-speakers-in-audio) using this SRT and the same recording." },
        { h: "Attach it to a video", p: ["If clip.wav came from clip.mp4, put clip.mp4 and clip.srt in the same folder. This ffmpeg command creates captioned.mp4 with a subtitle track the viewer can turn on."],
          code: "ffmpeg -i clip.mp4 -i clip.srt -map 0:v:0 -map 0:a:0 -map 1:s:0 -c copy -c:s mov_text captioned.mp4",
          after: "Open captioned.mp4 and switch subtitles off and on. The command keeps the first video and audio tracks and adds the new SRT as the only subtitle track." },
      ],
      faq: [
        { q: "Why are the captions late or early?", a: "Check whether the video was trimmed. Removing two seconds from the start makes the old captions two seconds late. Make fresh subtitles from the final cut and check the timing again." },
        { q: "Can I put captions directly on the picture?", a: "Yes. Open your video in [Add Captions](/add-captions) to create a copy with visible captions. Speech to Text produces English text without translation." },
      ],
    },
    "/lecture-notes": {
      related: ["/audio-flashcards", "/local-subtitles"],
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
          "Use Edit text to correct each match in context. Select Save edits and Save TXT. Give the file a name like 2026-10-12-tides.txt.",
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
      related: ["/proofread-aloud", "/clean-voice-memo"],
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
          "Choose Edit text to fix mistakes and delete false starts. Select Save edits, then Copy or Save TXT before leaving the page.",
        ] },
        { h: "Read it once before you send it", p: ["In all three test sentences that mentioned a ferry, the text said “fairy”. Both are real words, so a spelling check can miss the error."] },
      ],
      faq: [
        { q: "What if I restart a sentence?", a: "Both attempts can appear in the text. Repeat the full sentence so it is easier to cut the first try. Then copy the revised draft into [Text to Speech](/voice) and listen for any repeated words." },
        { q: "How long can I talk?", a: `Up to ${MAX_RECORDING_MINUTES} minutes in one recording. It stays in browser memory until you clear it or close the tab, so copy the text first.` },
      ],
    },
    "/proofread-aloud": {
      related: ["/record-draft", "/voiceover-timing"],
      title: "Hear a Draft Read Aloud to Proofread It | ToolDrawer",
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
      related: ["/presentation-narration", "/voiceover-timing"],
      title: "Fix How Text to Speech Pronounces a Name | ToolDrawer",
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
      related: ["/pronounce-names", "/portrait-cutout"],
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
      related: ["/add-captions-to-video", "/pronounce-names"],
      h1: "How can I fit a voiceover into 15 seconds for free?",
      description: "Start with 35 to 40 English words for 15 seconds. Check the WAV against your video, then shorten the line or pick a faster speed before you save.",
      lede: "Try 35 to 40 words, save the WAV and check its length in your editor. Cut words first. The speed button changes the saved file too.",
      sections: [
        { h: "Fit the words to the shot", steps: [
          "Press Play at 1× and leave a little room before the cut. The WAV saves at the speed you hear.",
          "Cut what the picture already shows. In our test with Heart, “Open the map and choose the nearest station.” took 3.00 seconds. “Choose the nearest station.” took 2.03.",
          "Save the shorter line. [Place the WAV on the video timeline](/ai-voiceover) and listen across the cut to check the last word.",
        ] },
        { h: "The same line in eight voices", p: ["We timed both lines in seconds, the long one first. Your recording may differ slightly."], list: [
          "Adam 2.98 and 2.15",
          "Heart 3.00 and 2.03",
          "Emma 3.13 and 2.28",
          "Sky 3.15 and 2.28",
          "Nova 3.20 and 2.48",
          "Michael 3.23 and 2.30",
          "Bella 3.33 and 2.20",
          "George 3.63 and 2.40",
        ], after: "Changing the voice can save more than half a second on one line." },
        { h: "Save at a different speed", p: ["The speed button saves at 0.8×, 1.25× or 1.5×. For any pace between, use [the local speech command](/agent-narration) with --speed. Listen to the new WAV before you replace the old take."],
          code: 'npx -y tooldrawer speak "Open the map and choose the nearest station." --speed 1.25 -o line.wav',
          after: "A 17.6 second script came out at 21.6 seconds at 0.8, 16.6 at 1.1, 14.8 at 1.25 and 11.4 at 1.5." },
      ],
      faq: [
        { q: "Will 40 words always fit?", a: "No. Names, numbers and pauses can stretch a line. Check the actual WAV in your editor before trimming the video." },
        { q: "Can I leave a pause for a visual?", a: "Save the line as two files and place the gap in your editor. You control its length to the frame." },
      ],
    },
    "/agent-narration": {
      related: ["/presentation-narration", "/voiceover-timing"],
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
      related: ["/pronounce-names", "/lecture-notes"],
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
      related: ["/upscale-lettering", "/double-image-size"],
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
      related: ["/enlarge-transparent-png", "/presentation-narration"],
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
      related: ["/enlarge-transparent-png", "/double-image-size"],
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
          after: "Our 1,600 × 1,200 test picture became a 15 KB PNG. With --trim alone it became 1,153 × 898 pixels and 33 KB. For a larger sticker, open the 512 × 512 PNG in [Image Upscaler](/upscale) and check the gaps again." },
      ],
      faq: [
        { q: "Why did the corners turn black when I sent the sticker?", a: "Some apps convert photos to JPEG, which cannot store transparent pixels. Send the original PNG as a file to keep the corners clear." },
        { q: "How do I add a white border?", a: "Open the transparent PNG in an image editor and add an outline or stroke to the layer. This page does not draw one." },
      ],
    },
    "/double-image-size": {
      related: ["/upscale-lettering", "/remove-background"],
      title: "Double a Thumbnail to an Exact Pixel Width for Free | ToolDrawer",
      description: "Double a 320 × 180 thumbnail to 640 × 360 for free. Set the width, check the height and save it without stretching the image or uploading it.",
      lede: "To double a 320 × 180 thumbnail for free, enter 640 in Export width. The height changes to 360 automatically. Then choose Save.",
      sections: [
        { h: "How do I double both dimensions without stretching the image?", steps: [
          "Choose a thumbnail. The preview starts at 4×, so a thumbnail 320 pixels wide opens with an export width of 1,280.",
          "Multiply the original width by two. Enter that number in Export width and check the height beside it.",
          "Choose Save. Open the file properties to confirm 640 × 360 pixels for this example. Check diagonal lines in the saved image for jagged edges.",
        ] },
        { h: "Compared with ordinary resizing", p: [
          "We reduced three 640 × 360 drawings to 320 × 180 and doubled them again. Image Upscaler came closer to the original than ordinary bicubic resizing on all three. Photos can behave differently, so compare your own image before you save.",
          "The files grew from 7 to 15 KB up to 70 to 178 KB. For a 3× example, compare [a 224-pixel macaw](/examples/macaw.webp) with [the 672-pixel version](/examples/macaw-3x.webp).",
        ] },
        { h: "Set the same width in a terminal", code: "npx -y tooldrawer upscale thumb.png --width 640 -o thumb-640.png",
          after: "Versions of the terminal command before 0.12.0 stop at 3×, or 960 pixels for this thumbnail." },
      ],
      faq: [
        { q: "Will my thumbnail fit?", a: "Start with a file up to 12 MB and 1,024 pixels per side. On a phone or tablet it can have 600,000 pixels in total. A 1,024 × 576 thumbnail fits. A 1,280 × 720 thumbnail is too wide." },
        { q: "Can I choose the height separately?", a: "The height follows the width. For a square result, crop the original to a square first." },
      ],
    },
    "/enlarge-transparent-png": {
      related: ["/portrait-cutout", "/transparent-sticker"],
      title: "Enlarge a PNG for Free Without Losing Transparency | ToolDrawer",
      description: "Enlarge a transparent logo or badge up to 4× for free. Keep the corners clear, check for a fringe on your slide and save the larger PNG.",
      lede: "Choose a transparent PNG to enlarge it for free without filling in the background. A 256 × 256 badge can become a 1,024 × 1,024 PNG.",
      sections: [
        { h: "How can I tell if my enlarged logo is still transparent?", steps: [
          "Choose the PNG. Zoom in and drag the divider across the outline to compare the original and enlarged edges.",
          "Keep the full 4× size or set Export width to the width you need. Choose Save PNG.",
          "Place the saved file on a colored slide. The color should show through the corners and holes in the logo. Try a dark slide too, so you can spot a pale fringe.",
        ] },
        { h: "What we measured on a 256 × 256 badge", p: ["After enlargement the corners stayed fully clear and the center stayed solid. The soft edge was about four pixels wide at the new size. The file grew from 12 KB to 531 KB."] },
        { h: "How much of a slide will it fill?", p: ["On a 1,920-pixel-wide slide, the original badge covers about 13% of the width at its native size. The enlarged badge covers 53%."] },
      ],
      faq: [
        { q: "What if my logo already has a white box around it?", a: "A white background stays white when enlarged. Use [Background Remover](/remove-background) first and check the cutout. If you see Upscale transparent PNG, choose it to pass the cutout straight to Image Upscaler." },
        { q: "Is there a size limit for the original?", a: "Use a PNG up to 12 MB, with neither side over 1,024 pixels. A phone or tablet takes up to 600,000 pixels in total. If you have the original SVG, you can size it directly in a slide editor that supports it." },
      ],
    },
    "/upscale-lettering": {
      related: ["/product-photo", "/double-image-size"],
      title: "Can I Enlarge a Label for Free and Trust the Text? | ToolDrawer",
      description: "Enlarge a label for free and compare the lettering with the original. Small digits can change. Learn what to check before you save.",
      lede: "Enlarge a label for free and compare it with the original before you save. The tool can change a digit or invent a letter that was too blurry to read.",
      sections: [
        { h: "How do I check the lettering after enlarging a label?", steps: [
          "Write down what you can read in the original. Choose the image here, then zoom in and slide the divider across one character at a time.",
          "Look closely at similar shapes such as B and 8, 5 and 6, or 0 and D. If a digit is unclear, check another copy or take a sharper photo.",
          "Choose Save for a larger illustration. Reopen it at the size you’ll use and check the text again.",
        ] },
        { h: "When the date changed", p: ["We drew “LOT 4078 B6 EXP 09/27” at six font sizes and ran text recognition on the originals and enlarged copies."], list: [
          "At 8 to 20 pixels, the software read every enlarged version correctly.",
          "At 6 pixels, it read “09/27” as “0227” in the enlargement. By eye, “B6” looked like “B5”.",
        ], after: "These results apply to this label. A different font, background or blur can change which characters are easy to confuse." },
      ],
      faq: [
        { q: "Can I recover an unreadable serial number?", a: "No. The model fills in likely shapes, and a likely digit is not evidence. Take a sharper photo or find another record." },
        { q: "What if the label is a small part of a large photo?", a: "Crop a copy around the label first. The upscaler accepts up to 1,024 pixels per side and 12 MB. On a phone or tablet, the crop can have 600,000 pixels in total." },
        { q: "Is there a better way to enlarge a sign or poster?", a: "Set the words again in the same typeface at the size you need. Enlarge only the picture behind them." },
      ],
    },
  };
  return Object.entries(guides).map(([path, guide]) => {
    const [tool, h1] = SEARCH_PATHS[path];
    return { path, tool, h1, title: h1 + " | ToolDrawer", ...guide };
  });
}
