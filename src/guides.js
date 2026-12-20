import { websiteApps } from "./website.js";
import { workflowGuides } from "./workflow-guides.js";
import { examples } from "./examples.js";
import { DRAWERS } from "./tools/drawers.js";
import { searchPagesFor } from "./search-paths.js";

// The model behind each tool. The entry screen speaks plainly about privacy
// and download size; the technical name lives here, in How it works.
const MODELS = {
  voice: "Kokoro 82M",
  transcribe: "Moonshine Tiny",
  ...Object.fromEntries(DRAWERS.filter(d => !["CSV", "PDF-lib"].includes(d.model)).map(d => [d.id, d.model])),
};

const IMG_INPUT = "JPG, PNG or WebP";
const TEXT_INPUT = "TXT, Markdown or PDF or pasted text";
const TRACE_LIMIT = "The model looks at up to 512 pixels per side. Large, distinct shapes work best.";
const ERASE_LIMIT = "The model invents replacement pixels inside your marks. Check textures and edges before sharing. Images are resized to at most 1600 pixels per side.";
const COMPARE_LIMIT = "Similar lines may pair incorrectly. Each side keeps its original line numbers and headings. Check the source layout separately.";
const CLIENT_CHECK_LIMIT = "No. Names, logos and hidden content may be missed. Review the original and actual email recipients before sending.";
const FIT_THREAD_LIMIT = "Ranking stays local. Only selected lines appear in the export. Read adjacent replies for corrections before you copy or send.";
const DUMPLING_LIMIT = "The first two seconds are sampled. A single photo becomes an animated reaction. Poor light or occlusion can hide expressions.";

// Shared by the Worker, the standalone router and the machine-readable catalog.
// Keep examples and instructions public and independent of the user's working data.
export const guides = {
  ...workflowGuides,
  "split-song": {
    input: "MP3, WAV, M4A or video · up to 4 minutes",
    output: "Separated WAV stems or custom mix WAV",
    limit: "Runs on this device up to 4 minutes. Quiet backing parts or dense mixes can bleed slightly between tracks; listen to Solo before saving.",
    linkText: "Split a song into stems",
    title: "Split Any Song | Separate vocals, drums, bass and other tracks",
    description: "Split a song into vocals, drums, bass and other tracks on your device. Toggle Karaoke or Solo while listening and save any stem or mix as WAV.",
    heading: "How to split a song into stems",
    steps: [
      "Choose a song or try the built-in groove sample.",
      "Play the mix and toggle Vocals, Drums, Bass or Other—or tap Karaoke or Solo.",
      "Save your custom mix or any individual track as a stereo WAV.",
    ],
    question: "Can I make a karaoke track?",
    answer: "Yes. Tap Karaoke to mute the vocals while keeping drums, bass and other instruments, listen to check the mix, and click Save WAV.",
    related: ["clean-audio", "clip"],
  },
  "depth-pop": {
    input: "JPG, PNG or WebP photo",
    output: "Looping 3D tilt clip or portrait blur / depth PNG",
    limit: "Depth is estimated from a single photo. Thin wires, glass, reflections and busy edges can warp slightly when tilted far.",
    linkText: "Turn a photo into 3D",
    title: "3D Photo Pop | Turn any photo into a tilting 3D view or portrait blur",
    description: "Estimate depth in a photo on your device to preview an interactive 3D tilt, tap-to-focus portrait blur or grayscale depth map, and save a clip or PNG.",
    heading: "How to turn a photo into a 3D view",
    steps: [
      "Choose a photo with a clear subject or try the sample.",
      "Move across the preview to tilt in 3D, or switch to Portrait blur and tap anywhere to move focus.",
      "Save a looping 3D clip or a PNG on your device.",
    ],
    question: "Does it work on portraits and pets?",
    answer: "Yes. Photos with a clear foreground subject and background separate best. Switch to Portrait blur and tap the subject to check the edge.",
    related: ["cutout", "upscale"],
  },
  attention: {
    input: "Screenshot, photo or poster",
    output: "Heatmap PNG",
    limit: "Warm colors indicate stronger predicted attention. This estimate cannot measure eye movements or clicks.",
    linkText: "Predict attention on my landing page",
    title: "Attention Heatmap | Predict attention on my landing page",
    description: "See what might catch the eye first. Adjust the overlay to compare hot spots with your headline or call to action. Save the heatmap for your design review.",
    heading: "How to see what stands out in a design",
    steps: [
      "Choose a screenshot, poster or photo.",
      "Adjust the overlay to compare hot spots with your headline or call to action.",
      "Save the heatmap for your design review."
    ],
    question: "Does this track viewers?",
    answer: "No. The model looks only at the pixels in the image you choose. Use a real usability test to learn what people actually notice.",
    related: [
      "grab",
      "upscale"
    ]
  },
  charts: {
    input: "PDF · up to 30 pages",
    output: "PNG files or ZIP",
    limit: "Up to 50 crops or 48 MB of PNGs. Check the edges for missing labels and captions.",
    linkText: "Extract charts from a PDF report",
    title: "Pull the Charts | Extract charts from a PDF report",
    description: "Save figures and tables from a PDF as images. Review the figures in page order. Save a single PNG or download all the crops together.",
    heading: "How to save figures from a PDF",
    steps: [
      "Choose an unlocked PDF with up to 30 pages.",
      "Review the figures in page order.",
      "Save a single PNG or download all the crops together."
    ],
    question: "Can I edit the numbers?",
    answer: "For editable cells, open Spreadsheet with a screenshot of the table. Here you get a PNG of each figure.",
    related: [
      "spreadsheet",
      "extract"
    ]
  },
  grab: {
    input: IMG_INPUT,
    output: "Transparent PNG",
    limit: "Choose a clear object. Fine details and overlapping items can merge into the selection.",
    linkText: "Tap to cut out one object in my photo",
    title: "Grab Anything | Tap to cut out one object in my photo",
    description: "Tap one object to lift it out of a photo. Tap inside the object. Use Choose another to try a different point. Check the edges against the grid and save a transparent PNG.",
    heading: "How to lift one object out of a photo",
    steps: [
      "Open a photo containing the object you want.",
      "Tap inside the object. Use Choose another to try a different point.",
      "Check the edges against the grid and save a transparent PNG."
    ],
    question: "How do I refine the selection?",
    answer: "Choose another point well inside the object, away from a shared edge. For a small subject, crop your original photo first.",
    related: [
      "cutout",
      "erase"
    ]
  },
  whiteboard: {
    input: IMG_INPUT,
    output: "Straightened PNG",
    limit: "Visible edges help. If a corner is missing, adjust it manually. Faint marks can wash out during cleanup.",
    linkText: "Straighten my whiteboard photo",
    title: "Whiteboard Rescue | Straighten my whiteboard photo",
    description: "Straighten a board photo and soften shadows. Drag the four corners to the board edges. Straighten the photo, compare the cleanup and save a PNG.",
    heading: "How to straighten a whiteboard photo",
    steps: [
      "Choose a photo with the whole board visible.",
      "Drag the four corners to the board edges.",
      "Straighten the photo, compare the cleanup and save a PNG."
    ],
    question: "What if the edges are hard to see?",
    answer: "Use the numbers to place each corner in order, starting at the top left. Pick Original color to keep faint marker strokes.",
    related: [
      "extract",
      "attention"
    ]
  },
  takes: {
    input: "Short video · up to 2 minutes",
    output: "Video clip or timing notes",
    limit: "Hold a thumbs-up for a second after each take. Brief gestures can be missed. Clip boundaries are approximate.",
    linkText: "Find thumbs up markers in my video",
    title: "Keep That Take | Find thumbs up markers in my video",
    description: "Find video takes marked with a thumbs-up. Choose a take and adjust its start and end in seconds. Preview the range and save a video or its timings.",
    heading: "How to find a take by a thumbs-up",
    steps: [
      "Open a video with a thumbs-up after each good take.",
      "Choose a take and adjust its start and end in seconds.",
      "Preview the range and save a video or its timings."
    ],
    question: "How should I mark a take?",
    answer: "Hold one thumb up in view for a full second after each take. Keep the tab visible while saving. Use the timing file for precise cuts in an editor.",
    related: [
      "clip",
      "caption"
    ]
  },
  upscale: {
    input: "Small JPG, PNG or WebP",
    output: "PNG up to 3× the original width and height",
    limit: "Use up to 600,000 pixels, 1,024 pixels per side and 12 MB. Crop larger photos first.",
    linkText: "Enlarge a small photo",
    title: "Image Upscaler | Enlarge a Small Image 3×",
    description: "Enlarge a small image 2× or 3× in your browser. Compare fine edges at 100% and save a PNG that keeps the original transparency.",
    heading: "How to make a small photo bigger",
    steps: [
      "Choose a small photo or try the drawer thumbnail. The model runs locally.",
      "Choose View at 100% and pan to a fine edge. Switch between Original and Enhanced to compare at the same size.",
      "In Enhanced, lower Detail if edges look harsh. Keep the full 3× size or set Export width to twice the original width for 2×. Choose Save PNG.",
    ],
    question: "Will this recover missing details?",
    answer: "The model estimates brightness between pixels. It can introduce outlines or change lettering. Check the original for fine print.",
    related: ["cutout"],
  },
  cluster: {
    input: "Pasted notes, TXT or Markdown",
    output: "Editable groups with headings and TXT export",
    limit: "Use 2 to 120 nonempty English lines, up to 1,000 characters each and 30,000 total. Check the suggested groups before sharing.",
    linkText: "Sort notes by topic",
    title: "Note Sorter | Group Notes and Feedback by Topic",
    description: "Sort a list of ideas, meeting notes or customer feedback by meaning in your browser. Review the groups, edit headings and save a TXT file.",
    heading: "How to group a messy list by topic",
    steps: [
      "Choose a file or paste your list and select Continue. Put each idea on its own line.",
      "Select Group notes. Try a different group count to combine or separate topics.",
      "Edit the headings and move lines in the result. Copy or save the current version as TXT.",
    ],
    question: "What happens to repeated notes?",
    answer: "Each nonempty line stays in the result, including repeats. The sorter trims spaces at the ends and uses words from each group for its heading.",
    related: ["extract", "fit-thread"],
  },
  "trace": {
    "input": IMG_INPUT,
    "output": "PNG or printable PDF",
    "limit": TRACE_LIMIT,
    "linkText": "Trace My Toy",
    "title": "Trace My Toy | PNG or printable PDF",
    "description": "Turn a favorite photo into a coloring sheet. Pick a photo with a simple background. Save a PNG or print the PDF with its small reference photo.",
    "heading": "How to use Trace My Toy",
    "steps": [
      "Pick a photo with a simple background.",
      "Adjust the amount of detail and the ink darkness.",
      "Save a PNG or print the PDF with its small reference photo."
    ],
    "question": "How sharp is the outline?",
    "answer": TRACE_LIMIT,
    "related": [
      "cutout",
      "erase"
    ]
  },
  "erase": {
    "input": IMG_INPUT,
    "output": "Retouched PNG",
    "limit": ERASE_LIMIT,
    "linkText": "Erase a Distraction",
    "title": "Erase a Distraction | Retouched PNG",
    "description": "Brush away a small object in a photo. Pick a picture and adjust the brush size. Compare the result with the original, then save your PNG.",
    "heading": "How to use Erase a Distraction",
    "steps": [
      "Pick a picture and adjust the brush size.",
      "Paint over a small distraction and choose Erase.",
      "Compare the result with the original, then save your PNG."
    ],
    "question": "Does this recover hidden detail?",
    "answer": ERASE_LIMIT,
    "related": [
      "trace",
      "cutout"
    ]
  },
  "compare": {
    "input": TEXT_INPUT,
    "output": "Line-by-line revision report or TXT",
    "limit": COMPARE_LIMIT,
    "linkText": "What Changed?",
    "title": "What Changed? | Line-by-line revision report or TXT",
    "description": "Compare revisions and see exactly what moved. Choose the earlier version or paste its text. Review exact wording, section changes and unmatched lines before saving.",
    "heading": "How to use What Changed?",
    "steps": [
      "Choose the earlier version or paste its text.",
      "Add the revision and select Compare versions.",
      "Review exact wording, section changes and unmatched lines before saving."
    ],
    "question": "Can the comparison miss a change?",
    "answer": COMPARE_LIMIT,
    "related": [
      "client-check",
      "extract"
    ]
  },
  "client-check": {
    "input": TEXT_INPUT,
    "output": "Review list or TXT",
    "limit": CLIENT_CHECK_LIMIT,
    "linkText": "Wrong Client Check",
    "title": "Wrong Client Check | Review list or TXT",
    "description": "Find leftover client names before sending a proposal. Pick a proposal or paste the draft. Check every recipient line, possible company and spelling against the draft.",
    "heading": "How to use Wrong Client Check",
    "steps": [
      "Pick a proposal or paste the draft.",
      "Enter the intended recipient and choose Check names.",
      "Check every recipient line, possible company and spelling against the draft."
    ],
    "question": "Does this certify my document?",
    "answer": CLIENT_CHECK_LIMIT,
    "related": [
      "compare",
      "redact"
    ]
  },
  "fit-thread": {
    "input": TEXT_INPUT,
    "output": "Selected excerpts or TXT",
    "limit": FIT_THREAD_LIMIT,
    "linkText": "Fit This Thread",
    "title": "Fit This Thread | Selected excerpts or TXT",
    "description": "Pick relevant messages for your next chat. Paste the conversation with speaker labels or choose a text file. Check corrections and attribution, then copy only the excerpts you approve.",
    "heading": "How to use Fit This Thread",
    "steps": [
      "Paste the conversation with speaker labels or choose a text file.",
      "Enter a question and character budget to rank the messages.",
      "Check corrections and attribution, then copy only the excerpts you approve."
    ],
    "question": "What gets shared?",
    "answer": FIT_THREAD_LIMIT,
    "related": [
      "client-check",
      "extract"
    ]
  },
  "dumpling": {
    "input": "Photo or short video",
    "output": "Animated GIF",
    "limit": DUMPLING_LIMIT,
    "linkText": "Dumpling Double",
    "title": "Dumpling Double | Animated GIF",
    "description": "Turn a selfie into an animated dumpling sticker. Pick a photo or a short video with one clearly visible face. Save the looping GIF. The sticker contains only the drawing.",
    "heading": "How to use Dumpling Double",
    "steps": [
      "Pick a photo or a short video with one clearly visible face.",
      "Preview the dumpling acting out your expression.",
      "Save the looping GIF. The sticker contains only the drawing."
    ],
    "question": "How much video is used?",
    "answer": DUMPLING_LIMIT,
    "related": [
      "cutout",
      "trace"
    ]
  },
  voice: {
    input: "Pasted or typed text",
    output: "WAV audio file",
    limit: "Playback speed (1×, 1.25×, 1.5× or 0.8×) does not affect the WAV, which saves at 1×.",
    linkText: "Read text aloud",
    title: "Free Text to Speech with Kokoro | WAV Download",
    description: "Choose from 12 voices to hear a draft, replay a sentence or download a WAV file. Your text stays in your browser. No account needed.",
    heading: "How to turn text into speech",
    steps: [
      "Choose Edit text to paste your draft, or open Examples to try a sample.",
      "Use Change voice to pick a narrator. Press Play to hear the text and follow along.",
      "Select a sentence to hear it again, or save the whole recording as a WAV file.",
    ],
    question: "Does playback speed change my download?",
    answer: "No. The WAV always saves at 1×. Press the speed button to cycle through 1.25×, 1.5× and 0.8×. Try 0.8× while proofreading to catch missing words, then return to 1× to hear the exported pace.",
    related: ["transcribe", "clean-audio"],
  },
  transcribe: {
    input: "MP3, WAV, M4A, OGG, FLAC, video or microphone",
    output: "Plain text or TXT",
    limit: "Choose one recording at a time. Video requires a browser that can decode its audio.",
    linkText: "Transcribe audio",
    title: "Free Speech to Text | Transcribe MP3, M4A & WAV",
    description: "Transcribe an English voice memo, meeting or microphone recording in your browser. Replay the original to check a quote, then copy the text or save a TXT file.",
    heading: "How it works",
    steps: [
      "Choose an audio or video file, or drop it on the page. To use your microphone, select Record and then Stop.",
      "Keep this tab open while your device transcribes the English speech.",
      "Replay the recording to check names and numbers. Select a paragraph timestamp when available. Copy the text or download the TXT file.",
    ],
    question: "What gets downloaded?",
    answer: "On first use, your browser downloads Moonshine Tiny, a speech model of about 50 MB. Your recording stays on this device.",
    related: ["voice", "clean-audio", "youtube"],
  },
  youtube: {
    input: "YouTube link or copied captions",
    output: "Searchable transcript or TXT",
    limit: "Public captions may be unavailable. Only the video ID is sent for lookup.",
    linkText: "Get a YouTube transcript",
    title: "YouTube Transcript | Search and Download Captions",
    description: "Paste a video link to search public YouTube captions, jump to timestamps and download a text transcript.",
    heading: "How to get a YouTube transcript",
    steps: [
      "Paste the video link to look for public captions.",
      "Search for a phrase or select a timestamp to open the video there.",
      "Copy the transcript or save it as a TXT file.",
    ],
    question: "What if the captions don’t load?",
    answer: "Copy the text from Show transcript on YouTube and paste it here. On desktop Chrome or Edge, you can also choose a tab and share its audio. Play the part you want, then stop sharing. Your device transcribes the English speech.",
    related: ["transcribe", "voice"],
  },
  redact: {
    input: "Image, PDF, TXT or pasted text",
    output: "Flattened PNG, image-only PDF or edited text",
    limit: "Review each page for missed details. Large documents may need to be split.",
    linkText: "Redact private details",
    title: "Redact PDFs, Screenshots and Text Online for Free",
    description: "Hide sensitive details in a PDF, image or text on your device. Review suggested masks, cover missed details and save a flattened image or document.",
    heading: "How to hide private details before sharing",
    steps: [
      "Choose a screenshot or PDF, or paste text to make a separate redacted copy.",
      "Check suggested masks. On an image, tap words or drag a box over anything the tool missed.",
      "Review every page, save a new copy and open it to check that all sensitive details are hidden.",
    ],
    question: "What happens to the original text?",
    answer: "A single page saves as a flattened PNG. Multiple pages save as an image-only PDF. Pasted text produces an editable copy. Automatic suggestions can miss information, so review the result before sharing.",
    related: ["extract", "spreadsheet"],
  },
  "clean-audio": {
    input: "One audio or video file",
    output: "48 kHz mono WAV",
    limit: "Best on steady noise behind one voice, such as a fan, hum, hiss or traffic. It does not remove echo or other voices. The export combines stereo channels.",
    linkText: "Clean up audio",
    title: "Audio Enhancer | Remove Background Noise from Voice Recordings",
    description: "Reduce steady background noise in speech with RNNoise. Compare the original and cleaned recording, then save a mono WAV or transcribe it on your device.",
    heading: "How to clean up a noisy recording",
    steps: [
      "Choose a voice memo, interview or video up to 10 minutes long. No separate noise sample is needed.",
      "Press Play and switch between Original and Cleaned. Listen for the background noise between words.",
      "Select Cleaned and choose Save clean WAV. Leave Shorten pauses off to preserve timing. Open More options to transcribe the recording.",
    ],
    question: "Will my recording stay in stereo?",
    answer: "Audio Enhancer exports one channel. Keep the original stereo recording if you need separate left and right channels for editing.",
    related: ["transcribe", "voice"],
  },
  cutout: {
    input: "One photo such as JPG, PNG or WebP",
    output: "PNG with a transparent, white or dark background",
    limit: "Photos up to 4,096 pixels on the longest side keep their full size. Larger photos are scaled down.",
    linkText: "Remove a photo background",
    title: "Free Background Remover | Transparent PNG",
    description: "Remove a photo background locally in your browser. Save a transparent PNG or give the subject a solid white or dark background.",
    heading: "How to make a transparent product photo",
    steps: [
      "Choose a JPG, PNG or WebP photo with a clear subject.",
      "Slide across the preview to compare the cutout with the original. Check fine edges against light and dark backgrounds.",
      "Choose Save transparent PNG to use your own background later. For a solid background, pick White or Dark under Preview background, then choose Save with white background or Save with dark background.",
    ],
    question: "Will the preview background appear in my PNG?",
    answer: "Only if you choose the save button that names the color. Save transparent PNG and Upscale transparent PNG both keep the background transparent.",
    related: ["upscale"],
  },
  extract: {
    input: "One image or PDF",
    output: "Editable text or TXT",
    limit: "OCR works best on clear, printed English.",
    linkText: "Extract text from a scan",
    title: "Free OCR | Extract Text from Images and PDFs",
    description: "Copy printed English text from a screenshot, scan or PDF with on-device OCR. Correct the result, download TXT or listen to it in Text to Speech.",
    heading: "How to copy text from a scan",
    steps: [
      "Choose a photo, screenshot or PDF. A straight, sharp image gives printed letters the best chance of recognition.",
      "Compare the extracted words with the source and correct any errors in the editor. Check a quote is case-sensitive and flags whitespace or smart quote changes in the text.",
      "Copy the text, save a TXT file or open it in Text to Speech or Redact.",
    ],
    question: "Why did text inside a PDF image get skipped?",
    answer: "Extract uses a page’s existing text layer when available. On a page containing both selectable text and an image, try a screenshot of just the image to run OCR on that area.",
    related: ["voice", "redact"],
  },
  spreadsheet: {
    input: "One or more photos or PDFs",
    output: "Editable rows and CSV",
    limit: "Receipt mode extracts totals for each page, not individual purchases.",
    linkText: "Convert a table to CSV",
    title: "Convert Receipts and Table Images to CSV",
    description: "Scan receipts, invoice PDFs or a photographed table into an editable spreadsheet. Check the rows and download CSV for Excel or Google Sheets.",
    heading: "How to turn receipt photos into a spreadsheet",
    steps: [
      "Choose Receipts & invoices for expenses or Photographed table for a grid of cells.",
      "Select your images or PDFs. Compare the scanned text with the generated rows and correct any amounts.",
      "Save the CSV and import it into your spreadsheet app.",
    ],
    question: "Can I scan several receipts at once?",
    answer: "Yes. Receipt mode makes one row per page with the source, merchant, date and total. For separate rows, photograph each receipt on its own.",
    related: ["extract", "redact"],
  },
  caption: {
    input: "Audio or video with English speech",
    output: "SRT, WebVTT, plain text (TXT) or captioned video",
    limit: "You can edit words. Timing is automatic. Video export depends on browser support.",
    linkText: "Make subtitles",
    title: "Free Subtitle Generator | SRT and WebVTT",
    description: "Generate and edit English captions in your browser without uploading the recording. Download timed subtitles as SRT or VTT, or save the words alone as TXT.",
    heading: "How to make subtitles for a video",
    steps: [
      "Choose a video or audio recording with English speech.",
      "Tap a timestamp to replay a line. Correct the words while keeping the generated timing.",
      "Save SRT for a video editor or VTT for a web player. Choose Save TXT for the edited words without timestamps.",
    ],
    question: "Can I save a video with captions burned in?",
    answer: "Compatible browsers can record a captioned copy in real time. Keep the tab open for the length of the video. If that option is unavailable, import the subtitle file into your editor.",
    related: ["transcribe", "clip"],
  },
  audiobook: {
    input: "PDF, TXT, Markdown or pasted text",
    output: "WAV by chapter or one combined WAV",
    limit: "Each part accepts up to 30,000 characters.",
    linkText: "Create an audiobook",
    title: "Turn PDF or Text into an Audiobook | WAV Chapters",
    description: "Listen to a PDF, article or Markdown file as narrated chapters. Review the text, choose a Kokoro voice and save individual chapters or one WAV file.",
    heading: "How to listen to a PDF in chapters",
    steps: [
      "Choose a PDF, TXT or Markdown file, or paste an article.",
      "Review the extracted text, remove repeated page headers and choose a narrator.",
      "Generate the audio and save each chapter separately or download the complete recording.",
    ],
    question: "How much text can I narrate at once?",
    answer: "Use up to 30,000 characters per part. The narrator starts new chapters at chapter headings and breaks long passages into sections of roughly 2,400 characters.",
    related: ["voice", "extract"],
  },
  clip: {
    input: "Audio or video with English speech",
    output: "16 kHz mono WAV excerpt",
    limit: "Search relies on recognized words. Even with a video source, the clip contains audio only.",
    linkText: "Trim a recording",
    title: "Find a Quote and Trim Audio by Transcript",
    description: "Find a spoken phrase in an interview or video, preview the exact start and end times and export a short WAV audio clip on your device.",
    heading: "How to clip a quote from an interview",
    steps: [
      "Choose an audio or video recording with English speech.",
      "Search for a few distinctive words and select the matching passage.",
      "Preview both ends, fine-tune the start and end times and save the clip as WAV.",
    ],
    question: "Can I use a video as the source?",
    answer: "Yes. Clip saves the selected sound as a 16 kHz mono WAV. To keep a video and add subtitles, open Caption.",
    related: ["caption", "clean-audio"],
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
    const { title, description } = guides[id];
    const sep = title.indexOf(" | ");
    meta = {
      title: title + " | ToolDrawer",
      name: websiteApps[id] || (sep === -1 ? title : title.slice(0, sep)),
      description,
      path: "/" + id,
      imagePath: "/art/" + id + ".webp",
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
      operatingSystem: "Any modern web browser",
      isAccessibleForFree: true,
      offers: FREE_OFFER,
      isPartOf: { "@id": origin + "/#website" },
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

/** The Model row of a tool's guide, or undefined when it has no model. */
export function guideModel(id) {
  return MODELS[id] && MODELS[id] + ", runs on this device";
}

export function renderGuide(id) {
  const cached = guideHtmlCache[id];
  if (cached !== undefined) return cached;
  const { heading, steps, question, answer, related, input, output, limit } = guides[id];
  let stepsHtml = "";
  for (let i = 0; i < steps.length; i++) stepsHtml += "<li>" + escapeHtml(steps[i]) + "</li>";
  let relatedHtml = "";
  for (let i = 0; i < related.length; i++) {
    const key = related[i];
    relatedHtml += `<a href="/${key}">${escapeHtml(guides[key].linkText)}</a>`;
  }
  // Task pages for this tool: plain links, so they load their own page.
  for (const [path, text] of searchPagesFor(id)) relatedHtml += `<a href="${path}">${escapeHtml(text)}</a>`;
  const html = `<h2>${escapeHtml(heading)}</h2>
    <dl><div><dt>Input</dt><dd>${escapeHtml(input)}</dd></div>
      <div><dt>Output</dt><dd>${escapeHtml(output)}</dd></div>${MODELS[id] ? `
      <div><dt>Model</dt><dd>${escapeHtml(guideModel(id))}</dd></div>` : ""}</dl>
    <ol>${stepsHtml}</ol>
    <h3>${escapeHtml(question)}</h3>
    <p>${escapeHtml(answer)}</p>
    <details><summary>Example and limits</summary>
      <p>${escapeHtml(examples[id])}</p><p>${escapeHtml(limit)}</p>
    </details>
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
