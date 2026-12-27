// Screen, unify, score and classify raw multi-source discovery samples against ToolDrawer rules.
// Follows license rules from .agents/skills/new-tool/scripts/intake.mjs and docs/open-model-strategy.md.
import { detectOverlap } from "./inventory.mjs";

const MIB = 1024 * 1024;
// Exact standard permissive set from .agents/skills/new-tool/scripts/intake.mjs so both screens agree.
const STANDARD_PERMISSIVE = new Set(["mit", "apache-2.0", "bsd-3-clause", "bsd-2-clause", "cc0-1.0"]);
const COPYLEFT_LICENSES = /\b(?:agpl|gpl|lgpl|cc-by-sa)\b/i;
const REVIEW_LICENSES = /openmdw|rail|llama|gpl|agpl|lgpl|cc-by-sa|mpl|geo-restricted|other|unknown/i;
const BLOCKED_LICENSES = /(?:^|[^a-z])nc(?:[^a-z]|$)|non[\s_-]?commercial|cc-by-nc|proprietary|geo[\s_-]?restricted|all-rights-reserved|research[\s_-]?only|academic[\s_-]?only/i;

// Commodity or non-ToolDrawer categories rejected as poor fit for single-job local tools.
const COMMODITY_PATTERNS = [
  { re: /\b(?:llm|large language model|chatbot|instruct|text-generation|causal[- ]lm|qwen\d|llama-?\d|mistral-?\d|deepseek-?r1|phi-?\d|gemma-?\d|coding assistant)\b/i, reason: "General-purpose LLM or chat model, not a single-job file tool." },
  { re: /\b(?:text-to-image|stable diffusion|flux\.?1|sdxl|lora adapter|dreambooth|controlnet checkpoint|video generation|text-to-video)\b/i, reason: "Heavy generative diffusion/video model outside Free Local device budget." },
  { re: /\b(?:benchmark suite|evaluation harness|leaderboard|awesome list|curated list|paper list)\b/i, reason: "Collection or benchmark repository rather than a runnable model." },
];

// Obscure, concrete single-job patterns that map cleanly to a verifiable file outcome + agent handoff.
export const OBSCURE_JOB_CATALOG = [
  {
    id: "document-layout",
    pattern: /\b(?:document layout|doc layout|doclayout|layout detection|layout analysis|page layout|pp doclayout|docling|surya layout)\b/i,
    job: "Detect headings, paragraphs, figures and tables on a scanned page or PDF image and export structured regions JSON/annotated PNG.",
    input: "a scanned page, receipt or document image (PNG/JPG/WebP)",
    want: "structured regions (text blocks, tables, figures, headers) without uploading the document",
    check: "inspecting color-coded bounding boxes over the original page and verifying the JSON region list",
    leave: "a structured layout JSON (plus optional annotated preview PNG)",
    pairTool: "upscale",
    pairPrompt: "Enlarge this low-resolution scanned page and pull out its text and table regions so I can parse it.",
    modality: "document",
    fileOut: "json",
    fileIn: "png",
  },
  {
    id: "formula-recognition",
    pattern: /\b(?:formula\w*|math ocr|latex ?ocr|pix2tex|texify|unimernet|rapid ?latex|mathpix)\b/i,
    job: "Turn a photo or screenshot of a mathematical equation into editable LaTeX.",
    input: "a screenshot or photo of a printed or handwritten equation (PNG/JPG/WebP)",
    want: "clean LaTeX source I can paste into notes or a paper",
    check: "comparing the rendered equation preview beside the original image",
    leave: "a `.tex` or `.txt` file with the exact LaTeX string",
    pairTool: "cutout",
    pairPrompt: "Isolate this formula crop cleanly and convert it into LaTeX.",
    modality: "document",
    fileOut: "tex",
    fileIn: "png",
  },
  {
    id: "table-structure",
    pattern: /\b(?:table[- ]?transformer|table structure|table recognition|table extraction|rapidtable|slanet|tatr)\b/i,
    job: "Extract rows, columns and merged cells from a screenshot or scan of a table into CSV/HTML.",
    input: "a photo or screenshot of a financial or data table (PNG/JPG/WebP)",
    want: "a clean CSV or HTML table structure without retyping rows",
    check: "comparing the detected row/column grid overlay against the original image",
    leave: "a structured `.csv` or `.json` table export",
    pairTool: "upscale",
    pairPrompt: "Sharpen this tiny table screenshot and extract its grid into a spreadsheet file.",
    modality: "document",
    fileOut: "csv",
    fileIn: "png",
  },
  {
    id: "document-dewarp",
    pattern: /\b(?:dewarp|deskew|doc-?tr|document rectification|shadow removal|illumination correction|binariz|scan cleanup|uvdoc|docshadow)\b/i,
    job: "Flatten curled pages, straighten skew or strip shadows from phone photos of paper documents.",
    input: "a phone photo of a curved, skewed or shadowed paper page (JPG/PNG/WebP)",
    want: "a flat, evenly lit scan-quality image ready to share or archive",
    check: "dragging the before/after divider over text lines and margins",
    leave: "a flattened PNG image",
    pairTool: "upscale",
    pairPrompt: "Flatten this phone photo of a receipt and sharpen the small print.",
    modality: "document",
    fileOut: "png",
    fileIn: "png",
  },
  {
    id: "audio-dereverb",
    pattern: /\b(?:dereverb|de-reverb|reverberation|room echo|echo removal|wpe|bandwidth extension|audio super[- ]?resolution|speech restoration)\b/i,
    job: "Remove hollow room echo and reverberation from a voice recording and save a dry WAV.",
    input: "a reverberant voice memo, interview or lecture recording (WAV/MP3/M4A)",
    want: "a dry, close-mic sounding voice recording without room echo",
    check: "flipping between Original and Dry at the exact same second at matched loudness",
    leave: "a dereverberated WAV file",
    pairTool: "transcribe",
    pairPrompt: "Take the room echo out of this conference room recording and transcribe it.",
    modality: "audio",
    fileOut: "wav",
    fileIn: "wav",
  },
  {
    id: "audio-events",
    pattern: /\b(?:sound event|audio tagging|audioset|ced-|beats|panns|ast-finetuned|acoustic event|environmental sound|bird|cough|clap)\b/i,
    job: "Detect and timestamp specific non-speech sounds (applause, sirens, dogs, music, clicks) in an audio or video file.",
    input: "an audio or video recording (WAV/MP3/M4A/MP4)",
    want: "a timestamped list of detected sound events with confidence scores",
    check: "clicking each timestamp marker on the waveform to hear the exact sound",
    leave: "a timestamped JSON or CSV sound-event log",
    pairTool: "clean-audio",
    pairPrompt: "Find every siren and door slam in this outdoor recording, then clean up the speech track.",
    modality: "audio",
    fileOut: "json",
    fileIn: "wav",
  },
  {
    id: "pitch-midi",
    pattern: /\b(?:audio[- ]to[- ]midi|basic[- ]pitch|pitch detection|pitch estimation|f0|crepe|rmvpe|fcpe|music transcription|chord recognition|beat tracking|tempo)\b/i,
    job: "Extract musical notes, pitch contour or chords from a solo instrument or vocal recording as MIDI or JSON.",
    input: "a solo vocal, hummed melody or instrument recording (WAV/MP3/M4A)",
    want: "editable MIDI notes or timed pitch/chord annotations",
    check: "playing back the detected notes synced beside the original recording",
    leave: "a `.mid` MIDI file (or timed JSON note list)",
    pairTool: "remove-music",
    pairPrompt: "Isolate the vocal melody from this demo track and export the notes as MIDI.",
    modality: "audio",
    fileOut: "mid",
    fileIn: "wav",
  },
  {
    id: "voice-activity-segments",
    pattern: /\b(?:voice activity|vad|silero[- ]vad|ten[- ]vad|fireredvad|speech segmentation|endpointing)\b/i,
    job: "Detect exact speech vs silence intervals in a long recording and export timestamps or trimmed audio.",
    input: "a long voice recording with dead air or intermittent speech (WAV/MP3/M4A)",
    want: "exact speech start/end timestamps or a silence-trimmed WAV",
    check: "scrubbing speech regions highlighted on the waveform",
    leave: "a JSON/SRT speech-region timeline or trimmed WAV",
    pairTool: "transcribe",
    pairPrompt: "Find all the spoken segments in this two-hour field recording and transcribe only the parts where someone talks.",
    modality: "audio",
    fileOut: "json",
    fileIn: "wav",
  },
  {
    id: "audio-spoof-check",
    pattern: /\b(?:anti[- ]?spoof|spoofing|deepfake audio|synthetic speech detection|aasist|rawgat|voice clone detect)\b/i,
    job: "Score whether an audio clip contains synthetic/cloned speech cues and flag suspicious segments.",
    input: "a short voice clip or voicemail (WAV/MP3/M4A)",
    want: "a clear per-window authenticity score and diagnostic report (clearly marked as probabilistic, not legal proof)",
    check: "listening to flagged windows on the waveform alongside score bars",
    leave: "a JSON authenticity report",
    needsSound: true,
    pairTool: "clean-audio",
    pairPrompt: "Check this voicemail for synthetic voice artifacts and transcribe what it says.",
    modality: "audio",
    fileOut: "json",
    fileIn: "wav",
  },
  {
    id: "image-deblur",
    pattern: /\b(?:deblur\w*|motion blur|defocus|nafnet|restormer|fftformer|stripformer)\b/i,
    job: "Sharpen motion-blurred or out-of-focus photos locally and save a restored PNG.",
    input: "a blurry handheld photo (JPG/PNG/WebP)",
    want: "a sharper restored image without uploading personal photos",
    check: "sliding a 100% zoom before/after divider over faces, signs and text",
    leave: "a deblurred PNG image",
    pairTool: "upscale",
    pairPrompt: "Remove the motion blur from this photo of a street sign and enlarge it so I can read it.",
    modality: "vision",
    fileOut: "png",
    fileIn: "png",
  },
  {
    id: "low-light-enhance",
    pattern: /\b(?:low[- ]?light|night photo|illumination enhance|zero[- ]dce|retinex|cidnet|llie|underexposed|dehaze|derain)\b/i,
    job: "Brighten dark, underexposed or hazy photos without blowing out highlights.",
    input: "a dark, backlit or hazy photo (JPG/PNG/WebP)",
    want: "a balanced, clear photo with recovered shadow detail",
    check: "comparing Original and Enhanced side-by-side with a divider slider",
    leave: "an enhanced PNG image",
    pairTool: "cutout",
    pairPrompt: "Brighten this dark product photo and remove the background.",
    modality: "vision",
    fileOut: "png",
    fileIn: "png",
  },
  {
    id: "object-inpaint",
    pattern: /\b(?:inpaint|lama|migan|mi-gan|object removal|watermark removal|blemish|erase)\b/i,
    job: "Brush over an unwanted object, dust spot or date stamp in a photo and cleanly fill it in.",
    input: "a photo plus a brush mask over the distraction (JPG/PNG/WebP)",
    want: "a clean photo with the masked spot filled seamlessly",
    check: "toggling before/after at 100% around the filled edges",
    leave: "a cleaned PNG image",
    photosOnly: true,
    pairTool: "cutout",
    pairPrompt: "Remove the stray cable behind this product, then cut out the background.",
    modality: "vision",
    fileOut: "png",
    fileIn: "png",
  },
  {
    id: "depth-map",
    pattern: /\b(?:depth anything|monocular depth|depth estimation|depth map|depth npu|bts depth|normal estimation|surface normal|midas|depth pro)\b/i,
    job: "Generate an accurate depth map (16-bit grayscale or colorized) from any single photo for 3D blur, parallax or CNC relief.",
    input: "a single photo (JPG/PNG/WebP)",
    want: "a depth map PNG I can use for lens blur, 3D parallax or relief carving",
    check: "comparing the depth map beside the source photo and checking near/far ordering",
    leave: "a grayscale depth-map PNG",
    pairTool: "cutout",
    pairPrompt: "Cut out the subject from this portrait and also export a depth map for background blur.",
    modality: "vision",
    fileOut: "png",
    fileIn: "png",
  },
  {
    id: "photo-colorize",
    pattern: /\b(?:coloriz\w*|deoldify|ddcolor|black and white|bw photo|old photo restoration)\b/i,
    job: "Add natural color to a black-and-white photograph locally on your device.",
    input: "a grayscale or vintage black-and-white photo (JPG/PNG/WebP)",
    want: "a naturally colorized photo without uploading family archives",
    check: "dragging the before/after slider across skin tones, clothing and sky",
    leave: "a colorized PNG image",
    photosOnly: true,
    pairTool: "upscale",
    pairPrompt: "Colorize this old black-and-white family photo and enlarge it for printing.",
    modality: "vision",
    fileOut: "png",
    fileIn: "png",
  },
  {
    id: "barcode-qr",
    pattern: /\b(?:barcode|qr code|datamatrix|zbar|zxing|code detection)\b/i,
    job: "Detect and decode damaged, skewed or tiny barcodes and QR codes in photos.",
    input: "a photo of a package label, badge or screen (JPG/PNG/WebP)",
    want: "every decoded barcode/QR value with its bounding box",
    check: "verifying highlighted code boxes on the image beside copied decoded values",
    leave: "a JSON or TXT list of decoded values",
    pairTool: "upscale",
    pairPrompt: "Enlarge this blurry shipping label photo and read every barcode on it.",
    modality: "document",
    fileOut: "json",
    fileIn: "png",
  },
  {
    id: "face-privacy-blur",
    pattern: /\b(?:face anonym|blur face|license plate|plate detection|privacy blur|redact face|face detection)\b/i,
    job: "Automatically blur faces or license plates in a photo before sharing it publicly.",
    input: "a street, event or classroom photo (JPG/PNG/WebP)",
    want: "a privacy-safe copy with every face or plate blurred, with click-to-toggle exceptions",
    check: "reviewing each detected region box on the preview before saving",
    leave: "a redacted PNG image",
    pairTool: "cutout",
    pairPrompt: "Blur the bystanders' faces in this photo before I share it.",
    modality: "vision",
    fileOut: "png",
    fileIn: "png",
  },
];

const SOUND_WORDS = /\b(?:audio|speech|voice|sound|music|wav2vec2)\b/i;

// What the model takes in, from its pipeline tag, or from plain words when the card has no tag.
export function inputDomain(record) {
  const task = String(record?.hf?.pipeline_tag ?? record?.task ?? "").toLowerCase();
  if (/^(?:text|video)-/.test(task)) return "other";
  if (/audio|speech|voice/.test(task)) return "audio";
  if (/image|object-detection|depth|mask|video|keypoint/.test(task)) return "vision";
  if (task) return "other";
  const words = [record?.id, record?.title, record?.summary, ...(record?.tags ?? []), ...(record?.topics ?? [])]
    .filter(Boolean).join(" ").replace(/[_\-/]+/g, " ");
  if (SOUND_WORDS.test(words)) return null;
  return /\b(?:face|facial|liveness|image|photo|gps|email|invoice)\b/i.test(words) ? "not-audio" : null;
}

function jobConflict(job, domain, text) {
  if (job.modality === "audio" ? domain && domain !== "audio" : domain === "audio" || domain === "other") {
    return `Its words match "${job.id}", but its declared input is not ${job.modality === "audio" ? "sound" : "a picture"}.`;
  }
  if (job.needsSound && !domain && !SOUND_WORDS.test(text)) {
    return `Its words match "${job.id}", but nothing on the card says it takes sound.`;
  }
  if (job.photosOnly && /\b(?:manga|anime|comic|cartoon)\b/i.test(text)) {
    return `Its words match "${job.id}", but it is made for drawings, not photos.`;
  }
  return null;
}

// Words like "vad" and "anti-spoofing" are shared by unrelated fields, so a job must also fit the model's input.
export function matchObscureJob(text, domain = null) {
  return findJob(text, domain).job;
}

function findJob(text, domain) {
  const normalized = String(text ?? "").replace(/[_\-/]+/g, " ");
  let conflict = null;
  for (const job of OBSCURE_JOB_CATALOG) {
    const match = job.pattern.exec(normalized);
    if (!match) continue;
    const problem = jobConflict(job, domain, normalized);
    if (!problem) return { job, conflict: null, matchedTerms: match[0] };
    conflict ??= problem;
  }
  return { job: null, conflict };
}

// Mirror the license screening semantics of .agents/skills/new-tool/scripts/intake.mjs.
export function screenLicense({ hf = null, github = null }) {
  const blocked = [];
  const review = [];
  let rawLicense = null;
  const notices = [];

  if (hf) {
    if (hf.private !== false || hf.gated !== false || hf.disabled) {
      blocked.push("Public ungated HF access unconfirmed (private, gated or disabled).");
    }
    rawLicense = hf.cardData?.license ?? null;
    const labels = [rawLicense].flat().filter(Boolean).map(x => String(x).trim().toLowerCase());
    const { license_name, license_link, base_model, datasets } = hf.cardData ?? {};
    const checkList = [...labels, license_name, license_link].filter(Boolean);
    if (checkList.some(x => BLOCKED_LICENSES.test(String(x)))) {
      blocked.push(`Non-commercial or otherwise restricted terms (${checkList.join(", ")}).`);
    }
    if (labels.length !== 1 || !STANDARD_PERMISSIVE.has(labels[0])) {
      review.push(`Missing, multiple or non-standard HF license (${labels.join(", ") || "none"}).`);
    }
    for (const label of labels) {
      if (REVIEW_LICENSES.test(label)) review.push(`Inspect terms and obligations for ${label}.`);
    }
    for (const [k, v] of Object.entries({ license_name, license_link, base_model, datasets })) {
      if (v != null) review.push(`Review ${k} from pinned card.`);
    }
  }

  if (github) {
    const spdx = github.licenseSpdx ? github.licenseSpdx.toLowerCase() : null;
    if (!hf) review.push("GitHub code terms do not establish rights to redistribute weights.");
    if ([spdx, github.licenseName].some(x => x && BLOCKED_LICENSES.test(x))) {
      blocked.push(`Restrictive GitHub license (${github.licenseSpdx ?? github.licenseName}).`);
    } else if (!spdx || !STANDARD_PERMISSIVE.has(spdx)) {
      review.push(`GitHub license needs verification (${github.licenseSpdx ?? github.licenseName ?? "unspecified"}).`);
    }
    if (github.archived) review.push("GitHub repository is archived.");
  }

  if (!hf && !github) {
    review.push("Paper-only entry: no repository or model license metadata found.");
  }

  const primaryNotices = [];
  const otherNotices = [];
  for (const f of hf?.siblings ?? []) {
    if (/(?:^|\/)(?:licen[cs]e|notice|copying)(?:$|[._-])/i.test(f.rfilename)) {
      primaryNotices.push(f.rfilename);
    } else if (/^readme(?:$|[._-])/i.test(f.rfilename)) {
      otherNotices.push(f.rfilename);
    }
  }
  notices.push(...[...new Set([...primaryNotices, ...otherNotices])].slice(0, 10));

  const label = Array.isArray(rawLicense)
    ? rawLicense.join(" + ")
    : (rawLicense ? String(rawLicense) : "unspecified");

  const lowerLabel = label.toLowerCase();
  const isPermissiveSingle = STANDARD_PERMISSIVE.has(lowerLabel);
  const yolo = hf ? copyleftYolo(hf) : null;
  if (yolo) {
    review.push(`"${yolo}" points to a YOLO family usually released under AGPL-3.0 or GPL-3.0. A permissive label on the copy does not change that. Trace the training code and weights.`);
  }
  const isCopyleft = Boolean(yolo) || COPYLEFT_LICENSES.test(lowerLabel) || COPYLEFT_LICENSES.test(github?.licenseSpdx ?? "");
  if (isCopyleft) {
    review.push("Strong copyleft license requires legal/distribution compatibility check before shipping in ToolDrawer.");
  }

  const status = blocked.length
    ? "blocked"
    : isCopyleft
      ? "copyleft-review"
      : !isPermissiveSingle
        ? "review"
        : review.length
          ? "permissive-review"
          : "clean";
  return { label, codeLabel: github?.licenseSpdx ?? github?.licenseName ?? null, status, blocked, review: [...new Set(review)], notices };
}

// YOLOX and similarly named permissive projects have no version number here, so they do not match.
function copyleftYolo(hf) {
  const words = [hf.id, hf.library_name, ...(hf.tags ?? []), ...(hf.siblings ?? []).map(f => f.rfilename)].filter(Boolean).join(" ").replace(/[_\-/.]+/g, " ");
  return /\b(?:ultralytics|yolo ?v?(?:5|7|8|9|10|11|12|26)[nsmlx]?)\b/i.exec(words)?.[0] ?? null;
}

// The stage a graph plays in a multi-graph model, or null for a graph that may stand alone.
function graphRole(file) {
  const path = file.toLowerCase().replace(/\.onnx$/, "");
  if (/encoder/.test(path) && /decoder/.test(path) && !/vae|text|vision|audio/.test(path)) return null;
  const coder = /(?:(vision|audio|text|image|prompt|vae|speech|mask)[_-]?)?(encoder|decoder)/.exec(path);
  if (coder) return [coder[1], coder[2]].filter(Boolean).join("-");
  return /(?:^|[^a-z])(embed_tokens|audio_model|text_model|vision_model|unet|backbone|neck|head|vocoder|denoiser|joiner)(?:[^a-z]|$)/.exec(path)?.[1] ?? null;
}

// Name without folder or precision, so q4 and fp16 copies of one graph compare equal.
function graphStem(file) {
  return file.toLowerCase().split("/").pop().replace(/\.onnx$/, "")
    .split(/[_.-]+/).filter(x => !/^(?:fp?\d+s?|u?q?int\d+|q\d+\w*|w\d+\w*|bnb\d+|quantized|op(?:set)?\d+|\d+k|best)$/.test(x)).join("-");
}

// Compute exact asset bytes without double-counting mutually exclusive ONNX variants.
export function inspectBytes({ hf = null, github = null }) {
  const notes = [];
  if (hf && Array.isArray(hf.siblings) && hf.siblings.length) {
    const asset = f => ({ file: f.rfilename, bytes: f.size ?? null, ...(f.sha256 ? { sha256: f.sha256 } : {}) });
    const external = hf.siblings.filter(f => /(?:\.onnx[_.-]data|\.data)(?:[_.-]\d+)?$/i.test(f.rfilename)).map(asset);
    const onnxGraphs = hf.siblings.filter(f => /\.onnx$/i.test(f.rfilename)).map(f => {
      const graph = asset(f);
      const tensors = external.filter(t => t.file.startsWith(graph.file) && /^[_.-]data(?:[_.-]\d+)?$/i.test(t.file.slice(graph.file.length)));
      const sizes = [graph, ...tensors].map(t => t.bytes);
      const graphBytes = sizes.every(n => Number.isSafeInteger(n) && n > 0) ? sizes.reduce((a, b) => a + b, 0) : null;
      const archSpecific = /(?:^|[_.-])(?:arm64|aarch64|avx\w*|x86_64|neon)(?:[_.-]|$)/i.test(graph.file);
      const quantized = /(?:^|[_.-])(?:q4|q4f16|q8|int8|uint8|quantized|bnb4)(?:[_.-]|$)/i.test(graph.file);
      return { ...graph, tensors, graphBytes, archSpecific, quantized };
    });
    const support = hf.siblings
      .filter(f => /(?:^|\/)(?:tokenizer(?:_config)?|vocab|(?:preprocessor_|processor_|generation_)?config|merges|special_tokens_map|added_tokens|sentencepiece(?:[.]bpe)?|spiece)[.]/i.test(f.rfilename))
      .map(asset);
    const supportBytes = support.reduce((sum, f) => sum + (Number.isSafeInteger(f.bytes) ? f.bytes : 0), 0);

    // Group ONNX graphs by stem role (e.g., encoder + decoder vs single model variants).
    const portableGraphs = onnxGraphs.filter(g => !g.archSpecific && Number.isSafeInteger(g.graphBytes) && g.graphBytes > 0);
    const nonExperimental = portableGraphs.filter(g => !/^(?:experiments|legacy|archive|training|runs)\//i.test(g.file));
    const validGraphs = nonExperimental.length
      ? nonExperimental
      : portableGraphs.length
        ? portableGraphs
        : onnxGraphs.filter(g => Number.isSafeInteger(g.graphBytes) && g.graphBytes > 0);

    if (validGraphs.length) {
      // Every stage of a multi-graph model has to load, so count the smallest copy of each one.
      const stages = new Map();
      for (const g of validGraphs) {
        const role = graphRole(g.file);
        if (role && !(stages.get(role)?.graphBytes <= g.graphBytes)) stages.set(role, g);
      }
      const gaps = [];
      let selected = [];
      if (stages.size > 1) {
        selected = [...stages.values()];
        if (validGraphs.some(g => !graphRole(g.file))) gaps.push("Verify which graphs run together.");
        notes.push(`Multi-graph ONNX (${[...stages.keys()].join(" + ")}): counted the smallest portable copy of each stage.`);
      } else {
        // Prefer quantized portable variant when available, otherwise smallest portable ONNX graph.
        const sorted = [...validGraphs].sort((a, b) => a.graphBytes - b.graphBytes);
        selected = [sorted[0]];
        if (validGraphs.length > 1) notes.push(`Found ${validGraphs.length} ONNX variants; counted smallest portable variant (${sorted[0].file}) without double-counting alternates.`);
        const names = new Set(validGraphs.map(g => graphStem(g.file)));
        if (names.size > 1) {
          gaps.push("Verify which graphs run together.");
          notes.push(`Graph names differ beyond precision (${[...names].slice(0, 4).join(", ")}). If they are separate stages, the real download is larger. Check the card.`);
        }
      }
      const selectedBytes = selected.reduce((sum, g) => sum + g.graphBytes, 0);
      const totalBytes = selectedBytes + supportBytes;
      const selectedFiles = [...selected.flatMap(g => [{ file: g.file, bytes: g.bytes, sha256: g.sha256 ?? null }, ...g.tensors]), ...support];
      if (selected.some(g => g.archSpecific)) gaps.push("Find a portable graph without CPU-specific instructions.");
      if (support.some(f => !Number.isSafeInteger(f.bytes) || f.bytes < 0) || onnxGraphs.some(g => g.graphBytes == null)) {
        gaps.push("Resolve missing graph, tensor or support file sizes.");
      }
      if (external.some(t => !onnxGraphs.some(g => g.tensors.includes(t)))) gaps.push("Identify unassigned external tensors.");
      if (selectedFiles.some(f => f.bytes > 25 * MIB)) {
        notes.push("Exceeds Cloudflare 25 MiB single-asset cap; requires models.tooldrawer.app chunked/mirrored delivery.");
      }
      if (selected.some(g => g.tensors.length > 0)) {
        notes.push("Uses external tensor sidecar (.onnx_data); must pin graph and data together.");
      }
      return {
        format: "onnx",
        known: true,
        totalBytes,
        modelBytes: selectedBytes,
        supportBytes,
        selectedFiles,
        gaps,
        variantCount: onnxGraphs.length,
        hasPickleOnly: false,
        notes,
      };
    }

    if (onnxGraphs.length) {
      return { format: "onnx", known: false, totalBytes: null, modelBytes: null, supportBytes,
        selectedFiles: [], variantCount: onnxGraphs.length, hasPickleOnly: false,
        notes: ["Incomplete ONNX graph or tensor sizes."] };
    }
    // No ONNX graph: inspect safetensors / tflite / gguf / wasm / pickle weights.
    const safetensors = hf.siblings.filter(f => /\.safetensors$/i.test(f.rfilename)).map(asset);
    const safeBytes = safetensors.every(f => Number.isSafeInteger(f.bytes)) && safetensors.length
      ? safetensors.reduce((s, f) => s + f.bytes, 0) : null;
    const altRuntime = hf.siblings.filter(f => /\.(?:tflite|wasm|gguf)$/i.test(f.rfilename)).map(asset);
    const pickle = hf.siblings.filter(f => /\.(?:pkl|pt|pth|ckpt|bin)$/i.test(f.rfilename)).map(asset);
    if (safeBytes && safeBytes > 0) {
      notes.push("No ONNX graph yet; counted safetensors weights + support files (conversion to ONNX required).");
      return {
        format: "safetensors",
        known: true,
        totalBytes: safeBytes + supportBytes,
        modelBytes: safeBytes,
        supportBytes,
        selectedFiles: safetensors.slice(0, 6),
        variantCount: safetensors.length,
        hasPickleOnly: false,
        notes,
      };
    }
    if (altRuntime.length && altRuntime.some(f => Number.isSafeInteger(f.bytes) && f.bytes > 0)) {
      const smallest = [...altRuntime].filter(f => Number.isSafeInteger(f.bytes) && f.bytes > 0).sort((a, b) => a.bytes - b.bytes)[0];
      notes.push(`Alternative edge format detected (${smallest.file}); check browser WASM/ONNX compatibility.`);
      return {
        format: smallest.file.split(".").pop().toLowerCase(),
        known: true,
        totalBytes: smallest.bytes + supportBytes,
        modelBytes: smallest.bytes,
        supportBytes,
        selectedFiles: [smallest],
        variantCount: altRuntime.length,
        hasPickleOnly: false,
        notes,
      };
    }
    if (pickle.length) {
      const pBytes = pickle.every(f => Number.isSafeInteger(f.bytes)) ? pickle.reduce((s, f) => s + f.bytes, 0) : null;
      notes.push("Only pickle/PyTorch checkpoint files (.pt/.pth/.bin/.ckpt); unsafe to deserialize directly without safe export review.");
      return {
        format: "pickle-checkpoint",
        known: Number.isSafeInteger(pBytes) && pBytes > 0,
        totalBytes: pBytes,
        modelBytes: pBytes,
        supportBytes,
        selectedFiles: pickle.slice(0, 4),
        variantCount: pickle.length,
        hasPickleOnly: true,
        notes,
      };
    }
  }

  // Fallback: inspect GitHub release assets for ONNX/weights.
  if (github?.releaseAssets?.length) {
    const onnxAssets = github.releaseAssets.filter(a => /\.onnx(?:\.gz|\.zip)?$/i.test(a.name) && Number.isSafeInteger(a.bytes));
    if (onnxAssets.length) {
      const smallest = [...onnxAssets].sort((a, b) => a.bytes - b.bytes)[0];
      notes.push(`Measured from GitHub release asset ${smallest.name} (needs HF/content-addressed pin before shipping).`);
      return {
        format: "onnx-github-release",
        known: true,
        totalBytes: smallest.bytes,
        modelBytes: smallest.bytes,
        supportBytes: 0,
        selectedFiles: [{ file: smallest.name, bytes: smallest.bytes, sha256: null }],
        variantCount: onnxAssets.length,
        hasPickleOnly: false,
        notes,
      };
    }
  }

  notes.push("No weight files found in public API metadata (paper-only, code-only or weights hosted externally).");
  return {
    format: "none",
    known: false,
    totalBytes: null,
    modelBytes: null,
    supportBytes: 0,
    selectedFiles: [],
    variantCount: 0,
    hasPickleOnly: false,
    notes,
  };
}

export function classifyFeasibility({ bytes, license, hf = null, github = null }) {
  if (license.status === "blocked") {
    return { tier: "blocked", localViable: false, phoneRisk: "blocked", reason: license.blocked.join(" ") };
  }
  if (!bytes.known && bytes.format === "onnx") {
    return { tier: "bundle-review", localViable: true, phoneRisk: "unknown", reason: "Resolve missing ONNX graph or tensor sizes." };
  }
  if (!bytes.known || bytes.format === "none") {
    const reason = hf
      ? "HF repo contains no ONNX, safetensors, tflite or wasm weights in public file metadata (custom or unsupported archive format)."
      : github
        ? "Code repo with no measurable ONNX/safetensors weights in metadata or latest release."
        : "Paper-only entry with no released weights linked.";
    return { tier: "unverified-no-weights", localViable: false, phoneRisk: "unknown", reason };
  }
  if (bytes.gaps?.length || bytes.format === "onnx-github-release") {
    return { tier: "bundle-review", localViable: true, phoneRisk: "unknown",
      reason: bytes.gaps?.join(" ") || "Release asset size alone cannot establish a complete portable bundle." };
  }
  const mb = bytes.totalBytes / MIB;
  const customCode = Boolean(hf?.config?.auto_map || (hf?.siblings ?? []).some(f => /\.py$/i.test(f.rfilename)));
  if (bytes.hasPickleOnly) {
    return {
      tier: "blocked-pickle",
      localViable: false,
      phoneRisk: "unknown",
      reason: "Weights are pickle-based (.pt/.pth/.bin) with no ONNX/safetensors export; requires safe upstream export.",
    };
  }
  if (mb > 900) {
    return {
      tier: "pro-or-too-large",
      localViable: false,
      phoneRisk: "exceeds-jetsam",
      reason: `Estimated weights (${mb.toFixed(1)} MiB) exceed Free Local browser/device budget; candidate for Pro or major distillation only.`,
    };
  }
  if (bytes.format === "onnx" || bytes.format === "onnx-github-release") {
    if (mb <= 80) {
      return {
        tier: "size-fit-phone",
        localViable: true,
        phoneRisk: customCode ? "review-custom-code" : "low",
        reason: `ONNX artifact is ${mb.toFixed(1)} MiB (estimate from download size only; working memory is unmeasured and a physical phone test is still required).`,
      };
    }
    if (mb <= 350) {
      return {
        tier: "size-fit-desktop",
        localViable: true,
        phoneRisk: "medium-shrink-recommended",
        reason: `ONNX artifact is ${mb.toFixed(1)} MiB (test desktop CPU/WASM and CLI first, then measure on a physical phone).`,
      };
    }
    return {
      tier: "cli-or-shrink-first",
      localViable: true,
      phoneRisk: "high-jetsam-risk",
      reason: `ONNX artifact is ${mb.toFixed(1)} MiB (likely heavy for mobile Safari; check desktop CLI or lossless delivery first).`,
    };
  }
  if (bytes.format === "safetensors" || bytes.format === "tflite" || bytes.format === "wasm") {
    if (mb <= 350) {
      return {
        tier: "conversion-needed",
        localViable: true,
        phoneRisk: mb <= 80 ? "low-after-onnx" : "medium-after-onnx",
        reason: `${bytes.format} weights are ${mb.toFixed(1)} MiB; fits local size envelope once exported and verified in ONNX Runtime CPU/WASM.`,
      };
    }
    return {
      tier: "cli-or-shrink-first",
      localViable: false,
      phoneRisk: "high-jetsam-risk",
      reason: `${bytes.format} weights are ${mb.toFixed(1)} MiB and lack ONNX export; needs conversion and quantization before browser trial.`,
    };
  }
  return {
    tier: "conversion-needed",
    localViable: mb <= 350,
    phoneRisk: "unknown",
    reason: `Format ${bytes.format} (${mb.toFixed(1)} MiB) requires runtime/ONNX compatibility check.`,
  };
}

// Merge HF models, GitHub repos and papers into unified deduplicated candidate records.
export function unifyRawSample(sample) {
  const byKey = new Map();
  const hfById = new Map((sample.hfModels ?? []).map(m => [m.id.toLowerCase(), m]));
  const ghById = new Map((sample.githubRepos ?? []).map(r => [r.fullName.toLowerCase(), r]));
  const usedHf = new Set();
  const usedGh = new Set();

  const addRecord = (key, rec) => {
    if (!byKey.has(key)) byKey.set(key, rec);
  };

  // Start with HF models (strongest metadata for exact revisions and byte counts).
  for (const hf of sample.hfModels ?? []) {
    const matchingPaper = (sample.papers ?? []).find(p =>
      (p.hfModel && p.hfModel.toLowerCase() === hf.id.toLowerCase()) ||
      (hf.arxivId && p.arxivId === hf.arxivId)
    ) ?? null;
    const matchingGh = (sample.githubRepos ?? []).find(r =>
      (r.linkedHfModels ?? []).some(id => id.toLowerCase() === hf.id.toLowerCase()) ||
      (matchingPaper?.githubRepo && r.fullName.toLowerCase() === matchingPaper.githubRepo.toLowerCase())
    ) ?? null;
    if (matchingGh) usedGh.add(matchingGh.fullName.toLowerCase());
    usedHf.add(hf.id.toLowerCase());
    addRecord(`hf:${hf.id.toLowerCase()}`, {
      key: `hf:${hf.id.toLowerCase()}`,
      primarySource: "huggingface",
      sources: ["huggingface", ...(matchingGh ? ["github"] : []), ...(matchingPaper || hf.arxivId ? ["papers"] : [])],
      id: hf.id,
      hfId: hf.id,
      title: matchingPaper?.title ? `${hf.id} (${matchingPaper.title})` : hf.id,
      task: hf.pipeline_tag ?? null,
      summary: [matchingPaper?.title, matchingPaper?.summary?.slice(0, 320), matchingGh?.description].filter(Boolean).join(" — "),
      tags: hf.tags ?? [],
      topics: matchingGh?.topics ?? [],
      hf,
      github: matchingGh,
      paper: matchingPaper ?? (hf.arxivId ? { arxivId: hf.arxivId, paperUrl: `https://arxiv.org/abs/${hf.arxivId}`, title: null, summary: "" } : null),
      discoveredBy: [...new Set([...(hf.discoveredBy ?? []), ...(matchingGh?.discoveredBy ?? []), ...(matchingPaper?.discoveredBy ?? [])])],
    });
  }

  // Remaining GitHub repos not already linked to an HF model.
  for (const gh of sample.githubRepos ?? []) {
    if (usedGh.has(gh.fullName.toLowerCase())) continue;
    const matchingPaper = (sample.papers ?? []).find(p =>
      (p.githubRepo && p.githubRepo.toLowerCase() === gh.fullName.toLowerCase()) ||
      (gh.linkedArxivIds ?? []).includes(p.arxivId)
    ) ?? null;
    const linkedHf = (gh.linkedHfModels ?? []).map(id => hfById.get(id.toLowerCase())).find(Boolean) ?? null;
    addRecord(`gh:${gh.fullName.toLowerCase()}`, {
      key: `gh:${gh.fullName.toLowerCase()}`,
      primarySource: "github",
      sources: ["github", ...(linkedHf ? ["huggingface"] : []), ...(matchingPaper ? ["papers"] : [])],
      id: gh.fullName,
      hfId: linkedHf?.id ?? null,
      title: gh.fullName,
      task: null,
      summary: [gh.description, matchingPaper?.title].filter(Boolean).join(" — "),
      tags: [],
      topics: gh.topics ?? [],
      hf: linkedHf,
      github: gh,
      paper: matchingPaper,
      discoveredBy: [...new Set([...(gh.discoveredBy ?? []), ...(matchingPaper?.discoveredBy ?? [])])],
    });
  }

  // Remaining papers not already attached to an HF model or GitHub repo.
  for (const paper of sample.papers ?? []) {
    const alreadyLinked = [...byKey.values()].some(r => r.paper?.arxivId === paper.arxivId);
    if (alreadyLinked) continue;
    const linkedHf = paper.hfModel ? hfById.get(paper.hfModel.toLowerCase()) ?? null : null;
    const linkedGh = paper.githubRepo ? ghById.get(paper.githubRepo.toLowerCase()) ?? null : null;
    addRecord(`paper:${paper.arxivId}`, {
      key: `paper:${paper.arxivId}`,
      primarySource: "papers",
      sources: ["papers", ...(linkedGh ? ["github"] : []), ...(linkedHf ? ["huggingface"] : [])],
      id: `arxiv:${paper.arxivId}`,
      hfId: linkedHf?.id ?? null,
      title: paper.title,
      task: null,
      summary: paper.summary?.slice(0, 400) ?? "",
      tags: paper.categories ?? [],
      topics: linkedGh?.topics ?? [],
      hf: linkedHf,
      github: linkedGh,
      paper,
      discoveredBy: paper.discoveredBy ?? ["papers"],
    });
  }

  return [...byKey.values()];
}

// Plausible task families only. A tag cannot establish file formats or preprocessing.
const PIPELINES = {
  "audio-dereverb": ["audio-to-audio"],
  "audio-events": ["audio-classification"],
  "pitch-midi": ["audio-to-audio", "audio-classification"],
  "audio-spoof-check": ["audio-classification"],
  "voice-activity-segments": ["audio-classification"],
  "document-layout": ["object-detection", "image-segmentation"],
  "table-structure": ["object-detection", "image-to-text"],
  "formula-recognition": ["image-to-text"],
  "document-dewarp": ["image-to-image"],
  "image-deblur": ["image-to-image"],
  "low-light-enhance": ["image-to-image"],
  "object-inpaint": ["image-to-image"],
  "photo-colorize": ["image-to-image"],
  "depth-map": ["depth-estimation"],
  "face-privacy-blur": ["object-detection"],
  "barcode-qr": ["object-detection", "image-to-text"],
};

export function evaluateCandidate(record, inventory) {
  const fullText = [
    record.id,
    record.title,
    record.task,
    record.summary,
    ...(record.tags ?? []),
    ...(record.topics ?? []),
  ].filter(Boolean).join(" ");

  const { job: jobMatch, conflict, matchedTerms } = findJob(fullText, inputDomain(record));
  const license = screenLicense({ hf: record.hf, github: record.github });
  const bytes = inspectBytes({ hf: record.hf, github: record.github });
  const feasibility = classifyFeasibility({ bytes, license, hf: record.hf, github: record.github });
  const overlap = detectOverlap({ ...record, inferredJob: jobMatch?.job ?? "" }, inventory);

  const rejectReasons = [];
  for (const c of COMMODITY_PATTERNS) {
    if (c.re.test(fullText)) rejectReasons.push(c.reason);
  }
  if (license.status === "blocked") rejectReasons.push(...license.blocked);
  if (overlap.status === "existing-overlap") {
    rejectReasons.push(overlap.note);
  }
  if (!feasibility.localViable) {
    rejectReasons.push(feasibility.reason);
  }
  if (!jobMatch && rejectReasons.length === 0) {
    rejectReasons.push(conflict ?? "No clear obscure single-job file transformation identified from public metadata (risk of generic or vague workflow).");
  }

  // Score (0–100) for ranking viable candidates transparently.
  let score = 0;
  const breakdown = {};

  // 1. Local feasibility & ONNX readiness (0–32)
  const feasPoints = {
    "size-fit-phone": 32,
    "size-fit-desktop": 26,
    "conversion-needed": 18,
    "cli-or-shrink-first": 10,
  }[feasibility.tier] ?? 0;
  score += feasPoints;
  breakdown.feasibility = feasPoints;

  // 2. License cleanliness (0–20): strongly prefer standard permissive MIT/Apache/BSD over copyleft/unknown.
  const licPoints = {
    clean: 20,
    "permissive-review": 17,
    review: 9,
    "copyleft-review": 3,
    blocked: 0,
  }[license.status] ?? 0;
  score += licPoints;
  breakdown.license = licPoints;

  // 3. Obscure useful job clarity & agent composability (0–24)
  const jobPoints = jobMatch ? 24 : 4;
  score += jobPoints;
  breakdown.jobFit = jobPoints;

  // 4. Obscurity sweet spot (0–14): reward under-the-radar gems with real signal, penalize mega-famous or zero-signal stubs.
  const likes = record.hf?.likes ?? 0;
  const downloads = record.hf?.downloads ?? 0;
  const stars = record.github?.stars ?? record.paper?.githubStars ?? 0;
  let obscurityPoints = 6;
  if ((likes >= 3 && likes <= 400) || (stars >= 25 && stars <= 2500)) obscurityPoints = 14;
  else if ((downloads >= 100 && downloads <= 50000) || (likes >= 1 && likes < 3)) obscurityPoints = 11;
  else if (likes > 2000 || stars > 10000) obscurityPoints = 6; // well-known, less obscure
  else if (likes === 0 && downloads < 20 && stars < 10) obscurityPoints = 4; // weak signal
  score += obscurityPoints;
  breakdown.obscurity = obscurityPoints;

  // 5. Overlap & multi-source evidence bonus/penalty (-10 to +10)
  let evidencePoints = 0;
  if (record.sources.length >= 2) evidencePoints += 6;
  if (record.hf?.sha && /^[a-f0-9]{40}$/.test(record.hf.sha)) evidencePoints += 4;
  if (overlap.status === "retired-overlap") evidencePoints -= 4; // viable, but carries historical caution
  if (overlap.status === "adjacent-live") evidencePoints -= 2;
  score += evidencePoints;
  breakdown.evidenceAndOverlap = evidencePoints;

  // A popularity score cannot clear missing evidence.
  const pipeline = record.hf?.pipeline_tag || null;
  const holds = [...license.review, ...(bytes.gaps ?? [])];
  if (license.status !== "clean" && !license.review.length) holds.push("Verify weight license terms.");
  const revision = /^[a-f0-9]{40}$/.test(record.hf?.sha) ? record.hf.sha : null;
  if (!/^[\w.-]+\/[\w.-]+$/.test(record.hfId ?? "")) holds.push("Confirm the weight repository identity.");
  if (!revision) holds.push("Pin the weight repository to an immutable revision.");
  if (!pipeline) holds.push("Confirm input modality from the model card.");
  else if (jobMatch && !PIPELINES[jobMatch.id]?.includes(pipeline)) {
    holds.push(`Confirm that ${pipeline} produces the proposed result, including any missing stages.`);
  }
  if (feasibility.tier === "bundle-review" && !bytes.gaps?.length) holds.push(feasibility.reason);
  if (bytes.format !== "onnx") holds.push("Locate a portable ONNX export and measure its full bundle.");
  if (feasibility.tier === "cli-or-shrink-first") holds.push("Measure a smaller local delivery or desktop baseline.");
  if (record.hf?.config?.auto_map || record.hf?.siblings?.some(f => /\.py$/i.test(f.rfilename))) {
    holds.push("Check whether inference requires custom code without running it.");
  }
  if (overlap.status === "retired-overlap") holds.push("Check why the earlier tool was retired and identify what changed.");
  const verdict = rejectReasons.length ? "rejected" : holds.length ? "review" : "candidate";
  const decision = {
    pipeline,
    matchedTerms: matchedTerms ?? null,
    declaredLanguages: [record.hf?.cardData?.language].flat().filter(x => typeof x === "string"),
    proposedInput: jobMatch?.fileIn ?? null,
    proposedOutput: jobMatch?.fileOut ?? null,
    supportedInputs: "unverified",
    browser: "untested",
    reasons: verdict === "rejected" ? [...new Set(rejectReasons)] : holds,
    next: verdict === "candidate"
      ? "Verify pinned weight terms, input limits and actual output before a CPU/WASM trial."
      : verdict === "review" ? "Resolve the listed gaps before intake." : "Skip this candidate.",
    fallback: verdict === "candidate"
      ? "Test CPU/WASM if GPU fails and the pinned original if compact delivery fails. If CPU fails, preserve input and stop locally."
      : "Keep the existing workflow. Seek another local export with verified rights and input support.",
  };

  const links = {
    huggingface: record.hfId ? `https://huggingface.co/${record.hfId}${revision ? "/tree/" + revision : ""}` : null,
    huggingfaceApi: record.hf?.apiUrl ?? null,
    github: record.github?.htmlUrl ?? (record.paper?.githubRepo ? `https://github.com/${record.paper.githubRepo}` : null),
    paper: record.paper?.paperUrl ?? null,
    hfPaper: record.paper?.hfPaperUrl ?? null,
  };

  return {
    key: record.key,
    id: record.id,
    title: record.title,
    primarySource: record.primarySource,
    sources: record.sources,
    discoveredBy: record.discoveredBy,
    verdict,
    score,
    breakdown,
    jobCategory: jobMatch?.id ?? null,
    job: jobMatch?.job ?? null,
    jobSpec: jobMatch ?? null,
    links,
    revision,
    decision,
    signals: {
      hfLikes: record.hf?.likes ?? null,
      hfDownloads: record.hf?.downloads ?? null,
      hfLastModified: record.hf?.lastModified ?? null,
      ghStars: record.github?.stars ?? record.paper?.githubStars ?? null,
      ghPushedAt: record.github?.pushedAt ?? null,
      paperPublished: record.paper?.published ?? null,
      paperUpvotes: record.paper?.upvotes ?? null,
    },
    license,
    bytes,
    feasibility,
    overlap,
    rejectReasons: [...new Set(rejectReasons)],
  };
}

export function evaluateSample(sample, inventory, { topN = 3 } = {}) {
  const unified = unifyRawSample(sample);
  const evaluated = unified.map(r => evaluateCandidate(r, inventory));
  const shortlist = evaluated
    .filter(c => c.verdict !== "rejected")
    .sort((a, b) => b.score - a.score || (a.bytes.totalBytes ?? Infinity) - (b.bytes.totalBytes ?? Infinity));

  const accepted = shortlist.filter(c => c.verdict === "candidate");
  // Enforce job-category diversity in the top N so top 3 surfaces distinct obscure jobs when available.
  const top = [];
  const seenJobs = new Set();
  for (const cand of accepted) {
    if (top.length >= topN) break;
    if (cand.jobCategory && seenJobs.has(cand.jobCategory)) continue;
    top.push(cand);
    if (cand.jobCategory) seenJobs.add(cand.jobCategory);
  }
  for (const cand of accepted) {
    if (top.length >= topN) break;
    if (!top.includes(cand)) top.push(cand);
  }

  const rejected = evaluated
    .filter(c => c.verdict === "rejected")
    .sort((a, b) => b.sources.length - a.sources.length || b.score - a.score);

  return {
    capturedAt: sample.capturedAt,
    focus: sample.focus,
    customQuery: sample.customQuery ?? null,
    stats: {
      ...sample.stats,
      unifiedCount: unified.length,
      acceptedCount: accepted.length,
      reviewCount: shortlist.length - accepted.length,
      rejectedCount: rejected.length,
      topCount: top.length,
    },
    warnings: sample.warnings ?? [],
    top,
    shortlist,
    rejected,
  };
}
