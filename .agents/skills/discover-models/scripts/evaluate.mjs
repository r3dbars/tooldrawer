// Screen, unify, score and classify raw multi-source discovery samples against ToolDrawer rules.
// Follows license rules from .agents/skills/new-tool/scripts/intake.mjs and docs/open-model-strategy.md.
import { detectOverlap } from "./inventory.mjs";
import { DECLARED_NC_DATASET_PATTERNS, isUnsettledLabel, matchNcDatasets, matchUseRestrictions } from "../../new-tool/scripts/rights-text.mjs";
import { classifyFeasibility, inspectBytes } from "./bundle.mjs";
export { classifyFeasibility, inspectBytes };

// Exact standard permissive set from .agents/skills/new-tool/scripts/intake.mjs so both screens agree.
const STANDARD_PERMISSIVE = new Set(["mit", "apache-2.0", "bsd-3-clause", "bsd-2-clause", "cc0-1.0"]);
const COPYLEFT_LICENSES = /\b(?:agpl|gpl|lgpl|cc-by-sa)\b/i;
const REVIEW_LICENSES = /openmdw|rail|llama|gpl|agpl|lgpl|cc-by-sa|mpl|geo-restricted|other|unknown/i;
const BLOCKED_LICENSES = /(?:^|[^a-z])nc(?:[^a-z]|$)|non[\s_-]?commercial|proprietary|geo[\s_-]?restricted|all[\s_-]+rights[\s_-]+reserved|(?:research|academic|enterprise|commercial)[\s_-]?only|no[\s_-]+redistribution/i;

// Commodity or non-ToolDrawer categories rejected as poor fit for single-job local tools.
const COMMODITY_PATTERNS = [
  { re: /\b(?:llm|large language model|chatbot|instruct|text-generation|causal[- ]lm|qwen\d|llama-?\d|mistral-?\d|deepseek-?r1|phi-?\d|gemma-?\d|coding assistant)\b/i, reason: "General-purpose LLM or chat model, not a single-job file tool." },
  { re: /\b(?:text-to-image|stable diffusion|flux\.?1|sdxl|lora adapter|dreambooth|controlnet checkpoint|video generation|text-to-video)\b/i, reason: "Heavy generative diffusion/video model outside Free Local device budget." },
  { re: /\b(?:benchmark suite|evaluation harness|leaderboard|awesome list|curated list|paper list)\b/i, reason: "Collection or benchmark repository rather than a runnable model." },
];

// Obscure, concrete single-job patterns that map cleanly to a verifiable file outcome + agent handoff.
export const OBSCURE_JOB_CATALOG = [
  {
    id: "document-moire",
    pattern: /\b(?:document moir[eé] (?:detect\w*|classif\w*)|moir[eé] detection\b.*\bdocument (?:analysis|quality))\b/i,
    job: "Flag scans that may need retaking because of interference patterns.",
    input: "a scanned page or photograph of a document",
    want: "a shortlist of pages to check for moiré",
    check: "comparing scores to interference visible at full size, including clean pages with fine print",
    leave: "a JSON file with a score for each page",
    pairTool: "upscale",
    pairPrompt: "Flag scans with interference patterns and enlarge only the clean pages.",
    modality: "document", fileIn: "png", fileOut: "json",
  },
  {
    id: "line-segments",
    pattern: /\b(?:line segment detection|scalelsd|mlsd)\b/i,
    job: "Find straight line segments in a photo and export their endpoints.",
    input: "a photo of a building or object",
    want: "coordinates I can reuse to trace perspective lines",
    check: "overlaying segments and checking endpoints at corners and gaps",
    leave: "a JSON list of start and end coordinates in original pixels",
    pairTool: "upscale",
    pairPrompt: "Enlarge this facade photo and find the straight lines in the enlarged copy.",
    modality: "vision", fileIn: "png", fileOut: "json",
  },
  {
    id: "image-edges",
    pattern: /\b(?:edge detection|dexined)\b/i,
    job: "Extract an edge map for tracing an object in a photo.",
    input: "a photo of an object",
    want: "a clean guide to the visible contours",
    check: "overlaying the edge map on the original and looking for double outlines and lost details",
    leave: "a grayscale PNG edge map",
    pairTool: "cutout",
    pairPrompt: "Isolate the object and extract its edges for tracing.",
    modality: "vision", fileIn: "png", fileOut: "png",
  },
  {
    id: "photo-dehaze",
    pattern: /\b(?:dehaze(?:former)?|dehazing|haze removal)\b/i,
    job: "Reduce atmospheric haze in an outdoor photo.",
    input: "a hazy landscape photo",
    want: "clearer distant details with natural color",
    check: "confirming the graph returns pixels or reconstructing them from curves, then checking sky colors and halos",
    leave: "a restored PNG with the original dimensions",
    pairTool: "upscale",
    pairPrompt: "Reduce the haze in this landscape, then enlarge it for printing.",
    modality: "vision", fileIn: "png", fileOut: "png",
  },
  {
    id: "beat-markers",
    pattern: /\b(?:downbeat tracking|beat tracking|tempo estimation)\b/i,
    job: "Mark beats and downbeats in a recording for timing edits.",
    input: "a recording with a rhythmic pulse",
    want: "editable timing markers derived from beat scores",
    check: "listening at the predicted timestamps, including tempo changes and silent sections",
    leave: "a JSON list of beat and downbeat times in seconds",
    pairTool: "remove-music",
    pairPrompt: "Separate the backing track and mark its beats for my video cuts.",
    modality: "audio", fileIn: "wav", fileOut: "json",
  },
  {
    id: "document-layout",
    pattern: /\b(?:document layout|doc layout|doclayout|layout detection|layout analysis|page layout|pp doclayout|docling|surya layout)\b/i,
    job: "Find the headings, paragraphs, figures and tables on a scanned page and save them as JSON or a marked PNG.",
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
    pattern: /\b(?:dereverb(?:eration)?|de reverb|room echo|echo removal|wpe)\b/i,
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
    pattern: /\b(?:sound event|audio tagging|audioset|beats|panns|ast finetuned|acoustic event|environmental sound|bird|cough|clap)\b/i,
    needsSound: true,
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
    pattern: /\b(?:audio[- ]to[- ]midi|basic[- ]pitch|pitch detection|pitch estimation|f0|crepe|rmvpe|fcpe|music transcription|chord recognition)\b/i,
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
    pattern: /\b(?:deblur\w*|motion blur|defocus|nafnet|fftformer|stripformer)\b/i,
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
    pattern: /\b(?:low[- ]?light|night photo|illumination enhance|zero[- ]dce|retinex|cidnet|llie|underexposed)\b/i,
    job: "Brighten dark or underexposed photos without blowing out highlights.",
    input: "a dark or backlit photo (JPG/PNG/WebP)",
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
    job: "Make a depth map, grayscale or colored, from one photo for 3D blur, parallax or CNC relief.",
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

const SOUND_WORDS = /\b(?:audio|speech|voice|sound|music|wav2vec2|audioset|acoustic)\b/i;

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
  if (job.photosOnly && /\b(?:manga|anime|comic|cartoon|line art)\b/i.test(text)) {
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

const strings = (...items) => [...new Set(items.flat().filter(x => typeof x === "string").map(x => x.trim()).filter(Boolean))];

// Keep independent declarations, including evidence that disagrees with the card.
// A benchmark mention alone does not establish use as training data.
function rightsEvidence(hf) {
  const card = hf?.cardData ?? {};
  const tags = strings(hf?.tags, card.tags);
  const tagged = prefix => tags.filter(t => t.toLowerCase().startsWith(prefix)).map(t => t.slice(prefix.length));
  const evaluation = [];
  for (const entry of Array.isArray(card["model-index"]) ? card["model-index"] : []) {
    for (const row of Array.isArray(entry?.results) ? entry.results : []) {
      evaluation.push(row?.dataset?.name, row?.dataset?.type);
    }
  }
  return {
    labels: [...new Set(strings(card.license, hf?.license, tagged("license:")).map(s => s.toLowerCase()))],
    baseModels: strings(card.base_model, tagged("base_model:").map(t => t.split(":").at(-1))),
    datasets: strings(card.datasets, tagged("dataset:")),
    evaluationDatasets: strings(evaluation),
    licenseName: card.license_name ?? null,
    licenseLink: card.license_link ?? null,
    redistribution: "unverified",
  };
}

export function screenLicense({ hf = null, github = null, repositories = github ? [github] : [] }) {
  const blocked = [];
  const review = [];
  let rawLicense = null;
  const notices = [];
  const rights = rightsEvidence(hf);

  if (hf) {
    if (hf.private !== false || hf.gated !== false || hf.disabled) {
      blocked.push("Public ungated HF access unconfirmed (private, gated or disabled).");
    }
    rawLicense = hf.cardData?.license ?? null;
    const labels = [rawLicense].flat().filter(Boolean).map(x => String(x).trim().toLowerCase());
    const { license_name, license_link, base_model, datasets } = hf.cardData ?? {};
    const checkList = [...rights.labels, license_name, license_link].filter(Boolean);
    if (checkList.some(x => BLOCKED_LICENSES.test(String(x)) || matchUseRestrictions(x).length)) {
      blocked.push(`Non-commercial or otherwise restricted terms (${checkList.join(", ")}).`);
    }
    if (rights.labels.some(x => !labels.includes(x))) review.push("Reconcile differing card and metadata license declarations.");
    if (rights.baseModels.length && base_model == null) review.push("Review base_model from metadata tags.");
    if (rights.datasets.length && datasets == null) review.push("Review datasets from metadata tags.");
    if (rights.evaluationDatasets.length) review.push("Check dataset roles in the model evaluation metadata.");
    const training = rights.datasets.join(" ");
    if (matchNcDatasets(training).length || DECLARED_NC_DATASET_PATTERNS.some(p => p.re.test(training)) ||
        /\b(?:cc[\s_-]?)?by[\s_-]?nc\b|non[\s_-]?commercial/i.test(training)) {
      blocked.push("Declared dataset metadata indicates restricted use. Verify the training source before considering this model.");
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

  rights.code = repositories.map(r => ({ repo: r.fullName ?? null, label: r.licenseSpdx ?? r.licenseName ?? null }));
  if (repositories.length > 1) review.push("Confirm which linked repositories supply runtime code and which terms apply.");
  for (const repo of repositories) {
    const spdx = repo.licenseSpdx ? repo.licenseSpdx.toLowerCase() : null;
    if (!hf) review.push("GitHub code terms do not establish rights to redistribute weights.");
    if ([spdx, repo.licenseName].some(x => x && (BLOCKED_LICENSES.test(x) || matchUseRestrictions(x).length))) {
      blocked.push(`Restrictive GitHub license (${repo.licenseSpdx ?? repo.licenseName}).`);
    } else if (!spdx || !STANDARD_PERMISSIVE.has(spdx)) {
      review.push(`GitHub license needs verification (${repo.licenseSpdx ?? repo.licenseName ?? "unspecified"}).`);
    }
    if (repo.archived) review.push("GitHub repository is archived.");
  }

  if (!hf && !github) {
    review.push("Paper-only entry: no repository or model license metadata found.");
  }

  const primaryNotices = [];
  const otherNotices = [];
  for (const f of hf?.siblings ?? []) {
    if (/(?:^|\/)(?:(?:model|weights|data|code|third[_-]?party)[._-])?(?:licen[cs]e|notice|copying|attributions?)(?:$|[._-])/i.test(f.rfilename)
        && !/\.(?:onnx|safetensors|pt|bin|pkl|gguf|zip|py)$/i.test(f.rfilename)) {
      primaryNotices.push(f.rfilename);
    } else if (/^readme(?:$|[._-])/i.test(f.rfilename)) {
      otherNotices.push(f.rfilename);
    }
  }
  notices.push(...new Set([...primaryNotices, ...otherNotices]));

  const label = Array.isArray(rawLicense)
    ? rawLicense.join(" + ")
    : (rawLicense ? String(rawLicense) : "unspecified");

  const lowerLabel = label.toLowerCase();
  const isPermissiveSingle = STANDARD_PERMISSIVE.has(lowerLabel);
  const yolo = hf ? copyleftYolo(hf) : null;
  if (yolo) {
    review.push(`"${yolo}" points to a YOLO family usually released under AGPL-3.0 or GPL-3.0. A permissive label on the copy does not change that. Trace the training code and weights.`);
  }
  const isCopyleft = Boolean(yolo) || [...rights.labels, ...rights.code.map(c => c.label)].some(x => COPYLEFT_LICENSES.test(x));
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
  if (blocked.length) rights.redistribution = "blocked";
  const codeLabel = strings(rights.code.map(c => c.label)).join(" + ") || null;
  return { label, codeLabel, status, blocked, review: [...new Set(review)], notices, rights };
}

// YOLOX and similarly named permissive projects have no version number here, so they do not match.
function copyleftYolo(hf) {
  const words = [hf.id, hf.library_name, ...(hf.tags ?? []), ...(hf.siblings ?? []).map(f => f.rfilename)].filter(Boolean).join(" ").replace(/[_\-/.]+/g, " ");
  return /\b(?:ultralytics|yolo ?v?(?:5|7|8|9|10|11|12|26)[nsmlx]?)\b/i.exec(words)?.[0] ?? null;
}

// Merge HF models, GitHub repos and papers into unified deduplicated candidate records.
export function unifyRawSample(sample) {
  const byKey = new Map();
  const usedGh = new Set();
  const usedPapers = new Set();

  const addRecord = (key, rec) => {
    if (!byKey.has(key)) byKey.set(key, rec);
  };

  // Start with HF models (strongest metadata for exact revisions and byte counts).
  for (const hf of sample.hfModels ?? []) {
    const papers = (sample.papers ?? []).filter(p => p.hfModel
      ? p.hfModel.toLowerCase() === hf.id.toLowerCase()
      : hf.arxivId && p.arxivId === hf.arxivId);
    const repositories = (sample.githubRepos ?? []).filter(r =>
      (r.linkedHfModels ?? []).some(id => id.toLowerCase() === hf.id.toLowerCase()) ||
      papers.some(p => r.fullName.toLowerCase() === p.githubRepo?.toLowerCase()));
    for (const p of papers) usedPapers.add(p.arxivId);
    for (const r of repositories) usedGh.add(r.fullName.toLowerCase());
    const matchingPaper = papers[0], matchingGh = repositories[0];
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
      repositories,
      paperIds: strings(hf.arxivId, papers.map(p => p.arxivId)),
      paper: matchingPaper ?? (hf.arxivId ? { arxivId: hf.arxivId, paperUrl: `https://arxiv.org/abs/${hf.arxivId}`, title: null, summary: "" } : null),
      discoveredBy: strings(hf.discoveredBy, ...repositories.map(r => r.discoveredBy), ...papers.map(p => p.discoveredBy)),
    });
  }

  // Remaining GitHub repos not already linked to an HF model.
  for (const gh of sample.githubRepos ?? []) {
    if (usedGh.has(gh.fullName.toLowerCase())) continue;
    const papers = (sample.papers ?? []).filter(p =>
      (p.githubRepo && p.githubRepo.toLowerCase() === gh.fullName.toLowerCase()) ||
      (gh.linkedArxivIds ?? []).includes(p.arxivId)
    );
    for (const p of papers) usedPapers.add(p.arxivId);
    const matchingPaper = papers[0];
    addRecord(`gh:${gh.fullName.toLowerCase()}`, {
      key: `gh:${gh.fullName.toLowerCase()}`,
      primarySource: "github",
      sources: ["github", ...(matchingPaper ? ["papers"] : [])],
      id: gh.fullName,
      hfId: null,
      title: gh.fullName,
      task: null,
      summary: [gh.description, matchingPaper?.title].filter(Boolean).join(" — "),
      tags: [],
      topics: gh.topics ?? [],
      hf: null,
      github: gh,
      paper: matchingPaper,
      paperIds: papers.map(p => p.arxivId),
      discoveredBy: strings(gh.discoveredBy, ...papers.map(p => p.discoveredBy)),
    });
  }

  // Remaining papers not already attached to an HF model or GitHub repo.
  for (const paper of sample.papers ?? []) {
    if (usedPapers.has(paper.arxivId)) continue;
    addRecord(`paper:${paper.arxivId}`, {
      key: `paper:${paper.arxivId}`,
      primarySource: "papers",
      sources: ["papers"],
      id: `arxiv:${paper.arxivId}`,
      hfId: null,
      title: paper.title,
      task: null,
      summary: paper.summary?.slice(0, 400) ?? "",
      tags: paper.categories ?? [],
      topics: [],
      hf: null,
      github: null,
      paper,
      discoveredBy: paper.discoveredBy ?? ["papers"],
    });
  }

  return [...byKey.values()];
}

// Plausible task families only. A tag cannot establish file formats or preprocessing.
const PIPELINES = {
  "document-moire": ["image-classification"],
  "image-edges": ["image-to-image", "image-segmentation"],
  "line-segments": ["image-feature-extraction", "object-detection"],
  "photo-dehaze": ["image-to-image"],
  "beat-markers": ["audio-classification"],
  "audio-dereverb": ["audio-to-audio"],
  "audio-events": ["audio-classification"],
  "pitch-midi": ["audio-to-audio", "audio-classification"],
  "audio-spoof-check": ["audio-classification"],
  "voice-activity-segments": ["audio-classification", "voice-activity-detection"],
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

  const domain = inputDomain(record);
  const direct = record.hf && findJob([record.id, record.task, ...(record.tags ?? [])].join(" "), domain);
  const { job: jobMatch, conflict, matchedTerms } = direct?.job ? direct : findJob(fullText, domain);
  const license = screenLicense({ hf: record.hf, github: record.github, repositories: record.repositories });
  const bytes = inspectBytes({ hf: record.hf, github: record.github });
  const feasibility = classifyFeasibility({ bytes, license, hf: record.hf, github: record.github });
  const overlap = detectOverlap({ ...record, inferredJob: jobMatch?.job ?? "" }, inventory);

  const rejectReasons = [];
  for (const c of COMMODITY_PATTERNS) {
    if (c.re.test(fullText)) rejectReasons.push(c.reason);
  }
  if (license.status === "blocked") rejectReasons.push(...license.blocked);
  // new-tool holds these for a person, and nothing in a trial can clear the hold. Offering
  // one would only stop the build hours later.
  else if (license.status === "copyleft-review" || (license.label !== "unspecified" && isUnsettledLabel(license.label))) {
    rejectReasons.push(`License "${license.label}" needs a person's decision before a build can start.`);
  }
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
  if (record.hf && jobMatch && !direct.job) holds.push("The proposed job comes only from a linked source. Check the model card.");
  if (license.status !== "clean" && !license.review.length) holds.push("Verify weight license terms.");
  const revision = /^[a-f0-9]{40}$/.test(record.hf?.sha) ? record.hf.sha : null;
  if (!/^[\w-][\w.-]*\/[\w-][\w.-]*$/.test(record.hfId ?? "")) holds.push("Confirm the weight repository identity.");
  if (!revision) holds.push("Pin the weight repository to an immutable revision.");
  if (!pipeline) holds.push("Confirm input modality from the model card.");
  else if (jobMatch && !PIPELINES[jobMatch.id]?.includes(pipeline)) {
    holds.push(`Confirm that ${pipeline} produces the proposed result, including any missing stages.`);
  }
  if (feasibility.tier === "bundle-review" && !bytes.gaps?.length) holds.push(feasibility.reason);
  if (bytes.format !== "onnx") holds.push("Locate a portable ONNX export, or make one with convert-model, and measure its full bundle.");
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
    cpu: "untested",
    operators: "unverified",
    peakMemoryBytes: null,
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
    paperIds: record.paperIds ?? strings(record.paper?.arxivId),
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
  const byKey = (a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  const shortlist = evaluated
    .filter(c => c.verdict !== "rejected")
    .sort((a, b) => b.score - a.score || (a.bytes.totalBytes ?? Infinity) - (b.bytes.totalBytes ?? Infinity) || byKey(a, b));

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
    .sort((a, b) => b.sources.length - a.sources.length || b.score - a.score || byKey(a, b));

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
