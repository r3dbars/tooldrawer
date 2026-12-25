// Inspect public metadata only. node intake.mjs <URL|owner/model> [--fixture metadata.json] [--readme README.md] [--license LICENSE]
import { readFileSync, existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { restrictedDataReintroduced, COMPARATIVE_DATASET_RE, DECLARED_NC_DATASET_PATTERNS, findCopyleft, hasNcText, matchNcDatasets, matchUseRestrictions } from "./rights-text.mjs";

const { positionals, values } = parseArgs({ allowPositionals: true, options: {
  fixture: { type: "string" }, readme: { type: "string" }, license: { type: "string" }, help: { type: "boolean" },
} });
if (values.help) {
  console.log("node intake.mjs <https://huggingface.co/owner/model[/tree/revision] | owner/model> [--fixture metadata.json] [--readme README.md] [--license LICENSE]");
  process.exit(0);
}
const match = /^(?:https:\/\/huggingface\.co\/)?([\w-][\w.-]*\/[\w-][\w.-]*)(?:\/tree\/([\w-][\w.-]*))?\/?$/.exec(positionals[0]?.split(/[?#]/)[0]);
if (!match || positionals.length !== 1 || /^(datasets|spaces|api|models)\//.test(match[1])) throw Error("Expected a Hugging Face model root or tree URL");
const [, requested, ref] = match;
const url = "https://huggingface.co/api/models/" + requested + (ref ? "/revision/" + ref : "") + "?blobs=true";
const data = values.fixture ? JSON.parse(readFileSync(values.fixture, "utf8")) : await (async () => {
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw Error("Public metadata unavailable: HTTP " + response.status);
  return response.json();
})();
if (!data || typeof data !== "object" || Array.isArray(data)) throw Error("Expected JSON object in metadata");
const { sha: revision, pipeline_tag: task, cardData } = data;
const siblings = Array.isArray(data.siblings) ? data.siblings.filter(f => f && typeof f.rfilename === "string") : [];
const model = typeof data.id === "string" && data.id.toLowerCase() === requested.toLowerCase() ? data.id : requested;
const license = cardData?.license ?? null;
const blocked = [], review = [];
const findings = {
  unresolvedEvidence: [],
  missingFiles: [],
  unclearTrainingTerms: [],
  explicitUseRestrictions: [],
};
const addUnique = (list, msg) => { if (!list.includes(msg)) list.push(msg); };
const record = (category, severity, code, message, extra = {}) => {
  addUnique(severity === "blocked" ? blocked : review, message);
  if (!findings[category].some(item => item.code === code && item.message === message)) {
    findings[category].push({ severity, code, message, ...extra });
  }
};
const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

if (data.id !== model || !/^[a-f0-9]{40}$/.test(revision) || (ref?.length === 40 && ref !== revision))
  record("unresolvedEvidence", "blocked", "identity_mismatch", "Identity or revision mismatch", { source: "metadata" });
if (data.private !== false || data.gated !== false || data.disabled)
  record("unresolvedEvidence", "blocked", "public_access_unconfirmed", "Public ungated access unconfirmed", {
    source: "metadata",
    evidence: [data.private !== false && "private", data.gated !== false && "gated", data.disabled && "disabled"].filter(Boolean).join(", "),
  });

const labels = [license].flat().map(x => String(x ?? "").trim().toLowerCase()).filter(Boolean);
const { license_name, license_link, base_model, datasets } = cardData ?? {};
const terms = { license_name, license_link, base_model, datasets };
const NC_LICENSE_RE = /(?:^|[^a-z])nc(?:[^a-z]|$)|non[\s_-]?commercial/i;
const NC_URL_RE = /\bcc[\s_-]?by[\s_-]?nc\b|\bby[\s_-]?nc\b|non[\s_-]?commercial|(?:^|\/)[^/]*[_-]nc(?:[._/-]|$)/i;
const NC_DATASET_TAG_RE = /\bcc[\s_-]?by[\s_-]?nc\b|\bby[\s_-]?nc\b|non[\s_-]?commercial/i;
const PROPRIETARY_META_RE = /\bproprietary\b|\ball[\s_-]+rights[\s_-]+reserved\b|\b(?:commercial|enterprise|research|academic)[\s_-]+only\b|\bno[\s_-]+redistribution\b/i;
const UNKNOWN_DATASET_RE = /\bunknown\s+dataset\b|\bfine[\s-]?tuned\s+on\s+(?:an?\s+)?unknown\b|\btraining\s+(?:and\s+evaluation\s+)?data(?:sets?)?\b[^.?!]{0,80}\b(?:more\s+information\s+needed|tbd|todo|unknown|n\/a|undisclosed|not\s+disclosed|(?<!\bno\s+)(?<!\bwithout\s+)(?:private|internal\s+only|proprietary))\b/i;
const DISCLOSED_PERMISSIVE_TRAINING_RE = /\b(?:(?<!\bnot\s+)(?<!\bnever\s+)(?:trained|fine[\s-]?tuned|built)\s+(?:entirely\s+|solely\s+)?on\s+(?:our\s+|a\s+|an\s+|the\s+|purely\s+)?(?:synthetic|public[\s-]?domain|cc0)\b|(?:weights\s+and\s+|all\s+)?(?:synthetic|public[\s-]?domain|cc0)\s+training\s+data\b|(?:all\s+)?training\s+data\s+is\s+(?!not\b)(?:entirely\s+|solely\s+)?(?:synthetic|public[\s-]?domain|cc0)\b)/i;
const UNSPECIFIED_TRAINING_MENTION_RE = /\b(?<!\bnot\s+)(?<!\bnever\s+)(?:trained|fine[\s-]?tuned|pre[\s-]?trained)\s+(?:partially\s+)?on\s+(?!(?:entirely\s+|solely\s+)?(?:our\s+|a\s+|an\s+|the\s+|purely\s+)?(?:synthetic|public[\s-]?domain|cc0)\b)|\b(?:synthetic|public[\s-]?domain|cc0)\b[^.?!\n]{0,40}\b(?:and|plus|\+|along\s+with)\s+(?!(?:public[\s-]?domain|cc0|synthetic|mit|apache|bsd|permissive|open[\s-]?source|weights|code|labels?|eval(?:uation)?|test|non[\s_-]?commercial)\b)/i;
const PERMISSIVE_GRANT_RE = /\b(?:permission\s+is\s+hereby\s+granted,\s+free\s+of\s+charge|redistribution\s+and\s+use\s+in\s+source\s+and\s+binary\s+forms|apache\s+license,?\s+version\s+2\.0|cc0\s+1\.0\s+universal|public\s+domain\s+dedication)\b/i;
const TEXT_TASKS = new Set([
  "token-classification", "text-classification", "sentence-similarity", "feature-extraction",
  "question-answering", "fill-mask", "text-generation", "text2text-generation",
  "summarization", "translation", "zero-shot-classification",
]);
const TOKENIZER_DATA_RE = /(?:^|\/)(?:tokenizer\.(?:json|model|spm|vocab)|vocab(?:\.[a-z0-9]+|[_-][a-z0-9._-]+)|merges\.txt|sentencepiece(?:\.bpe)?\.model|spiece\.model|spm\.model|(?:source|target)\.spm|bpe\.codes|tekken\.json|unigram\.json|wordpiece\.txt|dict\.txt)$|\.tiktoken$/i;
const TOKENIZER_CONFIG_RE = /(?:^|\/)(?:tokenizer_config|special_tokens_map|added_tokens)\.[a-z0-9]+$/i;
const LICENSE_FILE_RE = /(?:^|\/)(?:(?:model|weights|data|dataset|code|third[_-]?party|custom|open)[._-])?(?:licen[cs]e|copying)(?:$|[._-])/i;
const NON_TEXT_FILE_RE = /\.(?:onnx|safetensors|bin|pt|pth|ckpt|pkl|py|js|mjs|cjs|ts|json|ya?ml|png|jpe?g|webp|gif|wav|mp3|mp4|pdf|zip|tar|gz|ort|tflite|gguf)$/i;
const COMPONENT_SUBJECT_RE = /\b(?:weights?|checkpoints?|source\s+code|code\s+wrapper|wrapper\s+code|training\s+data(?:sets?)?|datasets?|corpora|corpus|tokenizer|vocab(?:ulary)?|backbone|encoder|decoder|adapter|lora|artifacts?|commercial\s+use|restrictions?)\b|^(?:code|data|licen[cs]e|terms)\b/i;


const licenseLinkCheck = value => {
  if (typeof value !== "string" || !value.trim()) return { nc: false, proprietary: false };
  const raw = value.trim();
  if (/^https?:\/\//i.test(raw)) {
    try {
      const pathPart = new URL(raw).pathname;
      const segments = pathPart.split("/").filter(Boolean);
      const lastSeg = segments[segments.length - 1] ?? "";
      return {
        nc: NC_URL_RE.test(pathPart) || NC_LICENSE_RE.test(lastSeg),
        proprietary: PROPRIETARY_META_RE.test(pathPart),
      };
    } catch {
      return { nc: NC_URL_RE.test(raw), proprietary: PROPRIETARY_META_RE.test(raw) };
    }
  }
  const segments = raw.split("/").filter(Boolean);
  const lastSeg = segments[segments.length - 1] ?? raw;
  return {
    nc: NC_URL_RE.test(raw) || NC_LICENSE_RE.test(lastSeg),
    proprietary: PROPRIETARY_META_RE.test(raw),
  };
};

const linkSignals = licenseLinkCheck(license_link);
if ([...labels, license_name].some(x => NC_LICENSE_RE.test(x ?? "")) || linkSignals.nc)
  record("explicitUseRestrictions", "blocked", "noncommercial_license", "Noncommercial restriction needs separate clearance", { source: "metadata" });
if ([...labels, license_name].some(x => PROPRIETARY_META_RE.test(x ?? "")) || linkSignals.proprietary)
  record("explicitUseRestrictions", "blocked", "restricted_license_metadata", "Proprietary or restricted-use license metadata needs separate clearance", {
    source: "metadata",
    evidence: [...labels, license_name, license_link].filter(Boolean).join(", "),
  });

const standard = ["mit", "apache-2.0", "bsd-3-clause", "bsd-2-clause", "cc0-1.0"];
if (labels.length !== 1 || !standard.includes(labels[0]))
  record("unresolvedEvidence", "review", "nonstandard_license_label", "Missing, multiple or nonstandard licenses", {
    source: "metadata",
    evidence: labels.length ? labels.join(", ") : "none",
  });
for (const label of labels) {
  if (/openmdw|rail|llama|gpl|cc-by-sa|geo-restricted/.test(label)) {
    const category = /geo-restricted/.test(label) ? "explicitUseRestrictions" : "unresolvedEvidence";
    record(category, "review", "restricted_license_family", "Inspect terms and obligations for " + label, { source: "metadata", evidence: label });
  }
}
for (const [field, value] of Object.entries(terms)) {
  if (value == null) continue;
  if (typeof value === "string" && !value.trim()) continue;
  if (Array.isArray(value) && value.map(x => String(x ?? "").trim()).filter(Boolean).length === 0) continue;
  const category = field === "datasets" || field === "base_model" ? "unclearTrainingTerms" : "unresolvedEvidence";
  const evidence = Array.isArray(value)
    ? `${value.length} ${value.length === 1 ? "entry" : "entries"} (${value.slice(0, 5).join(", ")}${value.length > 5 ? ", ..." : ""})`
    : String(value);
  record(category, "review", "card_" + field, "Review " + field + " from the pinned card", { source: "metadata", evidence });
}

// Keep independent declarations even when cardData.license looks permissive.
const allTags = [data.tags, cardData?.tags].flat()
  .filter(x => typeof x === "string").map(x => x.trim()).filter(Boolean);
const cardDatasetList = [datasets].flat().map(x => String(x ?? "").trim()).filter(Boolean);
const detectedSet = new Set(cardDatasetList);
const extraLicenses = [...new Set([data.license, ...allTags.filter(tag => /^license:/i.test(tag)).map(tag => tag.slice(8))]
  .flat().filter(value => typeof value === "string").map(value => value.trim().toLowerCase()).filter(Boolean))];
if (extraLicenses.length) terms.license_labels = extraLicenses;
for (const tag of allTags) {
  if (/^dataset:/i.test(tag)) detectedSet.add(tag.slice("dataset:".length).trim());
}
for (const tagLic of extraLicenses) {
  const tag = "license:" + tagLic;
  if (NC_LICENSE_RE.test(tagLic)) {
    record("explicitUseRestrictions", "blocked", "noncommercial_license_tag", "Noncommercial license declaration needs separate clearance", {
      source: "metadata", evidence: tag,
    });
  } else if (PROPRIETARY_META_RE.test(tagLic)) {
    record("explicitUseRestrictions", "blocked", "restricted_license_tag", "Proprietary or restricted-use license declaration needs separate clearance", {
      source: "metadata", evidence: tag,
    });
  } else if (!labels.includes(tagLic)) {
    record("unresolvedEvidence", "review", "conflicting_license_tag", `Metadata declares a different license (${tagLic}) than the card (${labels.join(", ") || "none"})`, {
      source: "metadata", evidence: tag,
    });
  }
}
if (Array.isArray(cardData?.["model-index"])) {
  for (const entry of cardData["model-index"]) {
    for (const res of Array.isArray(entry?.results) ? entry.results : []) {
      const ds = res?.dataset;
      if (typeof ds?.name === "string" && ds.name.trim()) detectedSet.add(ds.name.trim());
      if (typeof ds?.type === "string" && ds.type.trim()) detectedSet.add(ds.type.trim());
    }
  }
}
const detectedDatasets = [...detectedSet].filter(Boolean);
const extraDatasets = detectedDatasets.filter(d => !cardDatasetList.includes(d));
if (extraDatasets.length)
  record("unclearTrainingTerms", "review", "extra_metadata_datasets",
    "Review training dataset rights from card metadata: " + extraDatasets.join(", "), { source: "metadata", evidence: extraDatasets.join(", ") });

const siblingNames = siblings.map(f => f.rfilename);
const siblingSizeMap = new Map(siblings.map(f => [f.rfilename, f.size ?? f.lfs?.size ?? null]));
const notices = siblingNames.filter(f => /(?:^|\/)(?:licen[cs]e|notice|copying|readme)(?:$|[._-])/i.test(f) && !NON_TEXT_FILE_RE.test(f));
const licenseFiles = siblingNames.filter(f => LICENSE_FILE_RE.test(f) && !NON_TEXT_FILE_RE.test(f));
const rootLicenseFiles = licenseFiles.filter(f => !f.includes("/"));
const nestedLicenseFiles = licenseFiles.filter(f => f.includes("/"));

const normalizedLicenseLink = typeof license_link === "string" && license_link.trim() && !/^https?:\/\//i.test(license_link.trim())
  ? license_link.trim().replace(/^(?:\.\/|\/)+/, "")
  : null;
const linkedLicense = normalizedLicenseLink
  ? siblingNames.find(f => f.toLowerCase() === normalizedLicenseLink.toLowerCase()) ?? null
  : null;

if (normalizedLicenseLink && !linkedLicense) {
  record("missingFiles", "review", "missing_linked_license",
    `Card license_link (${normalizedLicenseLink}) was not found in repository files`, { source: "siblings", evidence: normalizedLicenseLink });
}
if (!licenseFiles.length && !linkedLicense) {
  record("missingFiles", "review", "missing_license_file",
    "Missing standalone LICENSE file in repository; verify and pin upstream license text", { source: "siblings" });
} else if (!rootLicenseFiles.length && !linkedLicense) {
  record("missingFiles", "review", "missing_root_license_file",
    "Missing root LICENSE file in repository (only nested/vendored license files found); verify and pin upstream license text",
    { source: "siblings", evidence: nestedLicenseFiles.join(", ") });
}
const vendoredLicenseFiles = nestedLicenseFiles.filter(f => f !== linkedLicense);
if (vendoredLicenseFiles.length) {
  record("unresolvedEvidence", "review", "vendored_license_files",
    "Inspect nested/vendored license notices: " + vendoredLicenseFiles.join(", "),
    { source: "siblings", evidence: vendoredLicenseFiles.join(", ") });
}

const readmeFile = siblingNames.find(f => /^readme(?:\.[^/]+)?$/i.test(f))
  ?? siblingNames.find(f => /(?:^|\/)readme(?:\.[^/]+)?$/i.test(f))
  ?? null;
const primaryLicenseFile = linkedLicense
  ?? rootLicenseFiles.find(f => /^(?:licen[cs]e|copying)(?:\.[^/]+)?$/i.test(f))
  ?? rootLicenseFiles[0]
  ?? null;
const additionalRootLicenses = rootLicenseFiles.filter(f => f !== primaryLicenseFile);

async function fetchPinnedText(filePath) {
  if (!filePath || !/^[a-f0-9]{40}$/.test(revision)) return { text: null, checked: false };
  const rawUrl = `https://huggingface.co/${model}/raw/${revision}/${filePath.split("/").map(encodeURIComponent).join("/")}`;
  try {
    const response = await fetch(rawUrl, { redirect: "follow", signal: AbortSignal.timeout(15000) });
    const finalUrl = new URL(response.url);
    const finalHost = finalUrl.hostname;
    if (!response.ok || finalUrl.protocol !== "https:" || !(finalHost === "huggingface.co" || finalHost.endsWith(".hf.co") || finalHost === "hf.co")) {
      return { text: null, checked: false };
    }
    const text = (await response.text()).slice(0, 262_144);
    return { text, checked: true };
  } catch {
    return { text: null, checked: false };
  }
}

async function loadReadme() {
  if (values.readme) return { text: readFileSync(values.readme, "utf8"), checked: true };
  if (typeof data.readme === "string") return { text: data.readme, checked: true };
  if (typeof data.cardText === "string") return { text: data.cardText, checked: true };
  if (values.fixture) return { text: null, checked: false };
  return fetchPinnedText(readmeFile);
}

async function loadLicense() {
  if (values.license) return { text: readFileSync(values.license, "utf8"), file: primaryLicenseFile ?? "LICENSE", checked: true };
  if (typeof data.licenseText === "string") return { text: data.licenseText, file: primaryLicenseFile ?? "LICENSE", checked: true };
  if (values.fixture) return { text: null, file: primaryLicenseFile, checked: false };
  const fetched = await fetchPinnedText(primaryLicenseFile);
  return { ...fetched, file: primaryLicenseFile };
}

async function loadAdditionalLicenses() {
  if (values.fixture || !additionalRootLicenses.length) return [];
  return Promise.all(additionalRootLicenses.slice(0, 3).map(async file => ({ file, ...(await fetchPinnedText(file)) })));
}

function parseMarkdownTables(text) {
  const lines = text.split(/\r?\n/);
  const tables = [];
  const tableLineIndices = new Set();
  let startLine = 0;
  if (lines[0]?.trim() === "---") {
    const closeIdx = lines.indexOf("---", 1);
    if (closeIdx > 0) startLine = closeIdx + 1;
  }
  let currentHeading = "";
  for (let i = startLine; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (/^#{1,6}\s+/.test(trimmed)) {
      currentHeading = trimmed.replace(/^#{1,6}\s+/, "").trim();
      continue;
    }
    if (i >= lines.length - 1) continue;
    const header = trimmed;
    const sep = lines[i + 1].trim();
    if (!header.includes("|") || !/^\|?\s*:?-{1,}:?\s*(?:\|\s*:?-{1,}:?\s*)+\|?$/.test(sep)) continue;
    const headers = header.replace(/^\||\|$/g, "").split("|").map(c => c.trim());
    const rows = [];
    tableLineIndices.add(i);
    tableLineIndices.add(i + 1);
    let j = i + 2;
    while (j < lines.length && lines[j].trim().includes("|") && !/^\s*$/.test(lines[j])) {
      tableLineIndices.add(j);
      rows.push({ lineIndex: j, text: lines[j] });
      j++;
    }
    tables.push({ header, headers, heading: currentHeading, rows });
    i = j - 1;
  }
  const proseLines = lines.filter((_, idx) => !tableLineIndices.has(idx));
  return { tables, proseText: proseLines.join("\n") };
}

function modelIdentifyingText(rowText, headers = []) {
  const cells = rowText.trim().replace(/^\||\|$/g, "").split("|").map(c => c.trim());
  const modelIndices = headers
    .map((h, i) => (/^(?:model(?:\s+name)?|variant|version|release|system|method|checkpoint|architecture|baseline|name)s?\b/i.test(h) ? i : -1))
    .filter(i => i >= 0);
  const chosen = modelIndices.length ? modelIndices.map(i => cells[i] ?? "") : [cells[0] ?? ""];
  return chosen.join(" ");
}

function rowMentionsModel(rowText, modelId, headers = []) {
  const scopeText = modelIdentifyingText(rowText, headers);
  const full = modelId.toLowerCase();
  const fullRe = new RegExp(`(?:(?<=huggingface\\.co/)|(?<![a-z0-9._/-]))${escRe(full)}(?![a-z0-9._/-])`, "i");
  if (fullRe.test(scopeText)) return true;
  const short = full.split("/")[1];
  if (short) {
    const shortTokens = short.split(/[\s_-]+/).filter(Boolean).map(escRe).join("[\\s_-]+");
    if (shortTokens && new RegExp(`(?<![a-z0-9._-])${shortTokens}(?![a-z0-9._-])`, "i").test(scopeText)) return true;
  }
  const subject = rowSubjectText(rowText, headers);
  if (/\(\s*(?:this\s+(?:repo(?:sitory)?|model|release)|ours?)\s*\)|\bthis\s+(?:repo(?:sitory)?|model|release)\b/i.test(subject)) {
    const hfRefs = [...scopeText.matchAll(/huggingface\.co\/([\w.-]+\/[\w.-]+)/gi)].map(m => m[1].toLowerCase());
    if (!hfRefs.length || hfRefs.includes(full)) return true;
  }
  return false;
}

function extractRowLabel(rowText) {
  const firstCell = rowText.trim().replace(/^\||\|$/g, "").split("|")[0]?.trim() || rowText.trim();
  const clean = firstCell.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/[*_`]/g, "").replace(/\s+/g, " ").trim();
  return (clean || rowText.trim()).slice(0, 60);
}

function rowSubjectText(rowText, headers) {
  const cells = rowText.trim().replace(/^\||\|$/g, "").split("|").map(c => c.trim());
  const subjIdx = headers.findIndex(h => /^(?:component|part|artifact|asset|module|file|dataset|training\s*data|corpus|model(?:\s+name)?|variant|system|name)s?\b/i.test(h));
  const raw = cells[subjIdx >= 0 ? subjIdx : 0] ?? "";
  return raw.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/[*_`]/g, "").replace(/\s+/g, " ").trim();
}

function isModelComparisonTable(headers) {
  const hasComponentOrKvHeader = headers.some(h =>
    /^(?:component|part|artifact|asset|file|module|dataset|training\s*data|corpus|field|attribute|property|key|item|spec(?:ification)?)s?\b/i.test(h)
    || /\b(?:component|artifact|asset|dataset|training\s*data|corpus)s?\b/i.test(h)
  );
  const hasModelHeader = headers.some(h => /^(?:model(?:\s+name)?|variant|version|release|system|method|checkpoint|architecture|baseline)s?\b/i.test(h));
  return hasModelHeader && !hasComponentOrKvHeader;
}

// The one owner/name a cell consists of, as plain text, code or a link to it. Null for
// anything more, such as "owner/name (our encoder)".
function soleModelId(cell) {
  const text = cell.replace(/[*_`]{1,3}(?=\S)|(?<=\S)[*_`]{1,3}(?=\s|\]|$)/g, "").trim();
  const link = /^\[([^\]]+)\]\(https:\/\/huggingface\.co\/([\w-][\w.-]*\/[\w-][\w.-]*)\/?\)$/i.exec(text);
  const id = link ? link[2] : text.replace(/^https:\/\/huggingface\.co\//i, "");
  if (link && ![link[2], link[2].split("/")[1]].some(name => name.toLowerCase() === link[1].trim().toLowerCase())) return null;
  return /^[\w-][\w.-]*\/[\w-][\w.-]*$/.test(id) ? id.toLowerCase() : null;
}

// Words that make one model out of another. One of these anywhere outside the tables could
// be about the listed model, so the row is not excused.
const DERIVED_RE = /\b(?:fine-?\s?tun\w*|quanti[sz]\w*|convert\w*|conversion|adapt\w*|distil\w*|compress\w*|slimm\w*|shr[aiu]nk\w*|retrain\w*|continu\w*|transfer\w*|redistribut\w*|re-?packag\w*|re-?upload\w*|mirror\w*|modif\w*|lora|teacher|students?(?!\s+(?:can|may|and|who)\b)|same\s+(?:\w+\s+)?(?:weights|network|checkpoint)|(?:same\s+model\s+as|identical\s+(?:weights|to))|weights\s+(?:(?:are|were)\s+)?(?:the\s+)?(?:same|identical|shared|equal|match)|init\w*|bootstrap\w*|upstream|origin\w*|extend\w*|deriv\w*|port(?:ed|s)?|fork\w*|prun\w*|merg\w*|pseudo\w*|parent|backbone|warm-?start\w*|start(?:s|ed|ing)?\s+(?:from|with|point)|(?:based|built|building|on\s+top)\s+(?:up)?(?:on|of)|base[\s_-]models?|(?:export\w*|trained|labell?ed|generated)\s+(?:\w+\s+){0,3}?(?:from|by|with|using)|(?:build|version|copy|export)\s+of|(?:weights?|labels?|checkpoints?)\s+(?:\w+\s+){0,2}?(?:from|by)|(?:uses?|includes?|bundles?|embeds?|reuses?|contains?|ships?|wraps?)\s+(?:\w+\s+){0,3}?(?:baselines?|weights|checkpoints?|encoders?|decoders?))\b/i;
// Statements about how this model was made that name no other model.
const OWN_WORK_RE = /^\s*(?:converted|exported|quanti[sz]ed)\s+to\s+(?:onnx|int\d+|fp\d+)(?:\s+and\s+(?:converted|exported|quanti[sz]ed)\s+to\s+(?:onnx|int\d+|fp\d+))?(?:\s+(?:with|using)\s+onnx\s+runtime)?(?:\s+for\s+(?:the\s+)?(?:browsers?|web|phones?|mobile))?\s*\.?\s*$|^\s*see\s+the\s+table\s+(?:below|above)\s*\.?\s*$|\btrained\s+from\s+scratch\b|\btrained\s+(?:with|using)\s+(?:pytorch|tensorflow|jax|keras)\b|\bexported\s+to\s+onnx\s+(?:using|with)\s+opset\s+\d+\b|\bthe\s+backbone\s+is\s+an?\s+(?:\w+\s+){1,3}trained\s+from\s+scratch\b|^\s*you\s+(?:can|may)\s+fine-?tune\s+this\s+model\b.*$/gi;
const POINTS_AT_TABLE_RE = /\b(?:baselines?|below|above|tables?|listed)\b/i;
const COMPARES_RE = /\b(?:compar\w+|versus|vs|benchmark\w*|outperform\w*|evaluat\w+|scores?|scored|results?|faster|slower|accuracy|leaderboard)\b/i;
const SIZE_OR_FORMAT_RE = /^(?:v?\d[\d.]*[a-z]?|base|large|small|tiny|mini|medium|nano|big|xl|onnx|int\d+|fp\d+|q\d\w*|gguf|safetensors|quantized|model|en|ai|lab|labs|hf|the)$/;
const nameParts = name => name.toLowerCase().split(/[^a-z0-9.]+/).filter(part => part && !SIZE_OR_FORMAT_RE.test(part)).map(part => part.replace(/[-.]?v?\d[\d.]*$/, "") || part);
const plainName = text => String(text).toLowerCase().replace(/[^a-z0-9]+/g, "");
const cellsOf = row => row.trim().replace(/^\||\|$/g, "").split("|").map(c => c.trim());
const isBaselineHeader = h => /^(?:baselines?|competitors?|other\s+models?|compared\s+(?:models?|with|to))$/i.test(h);
const modelColumn = headers => headers.findIndex(h => isBaselineHeader(h) || /^(?:models?(?:\s+name)?|systems?|methods?)$/i.test(h));

// A license cell or a measurement. "starting point" is neither, and needs a person.
const referencesCurrent = /\b(?:our|this|current|pinned)\s+(?:release|repo(?:sitory)?|model|weights?|encoder|decoder|backbone|adapter)|\b(?:used|bundled|shipped)\s+(?:here|with|in)\b/i;
const isPlainCell = (cell, header) => /^(?:[-\u2013\u2014]|[<>~\u2248]?\s*[-+]?\d[\d.,]*(?:\s*\u00b1\s*\d[\d.]*)?\s*(?:%|[a-z]{1,3}|[a-z]+\/s)?)?$/i.test(cell.replace(/[*_`]/g, ""))
  || (/^licen[cs]e\b/i.test(header) && cell.length <= 60 && !referencesCurrent.test(cell));

// A restricted row is somebody else's model only when the table compares models, the row
// names one published model of another owner with nothing but measurements and a license,
// and nothing on the card, in its metadata or in its file names connects that model to
// this one. Anything less stays with this candidate and blocks.
function isUnrelatedBaseline(row, table, tables, proseText, modelId) {
  const cells = cellsOf(row);
  const modelIdx = modelColumn(table.headers);
  if (modelIdx < 0 || !isModelComparisonTable(table.headers.map(h => isBaselineHeader(h) ? "Baseline" : h))) return false;
  const compares = isBaselineHeader(table.headers[modelIdx])
    || /\b(?:benchmarks?|baselines?|comparisons?|compared|evaluation|leaderboard|results?)\b/i.test(table.heading);
  const other = soleModelId(cells[modelIdx] ?? "");
  if (!compares || !other || !cells.every((cell, i) => i === modelIdx || isPlainCell(cell, table.headers[i] ?? ""))) return false;
  const [owner, name] = other.split("/");
  const [ownOwner, ownName] = modelId.toLowerCase().split("/");
  const parts = nameParts(name), ownParts = nameParts(ownName);
  const core = parts.join("").replace(/[^a-z0-9]/g, "") || plainName(name), ownCore = ownParts.join("").replace(/[^a-z0-9]/g, "") || plainName(ownName);
  const covers = (some, all) => some.length > 0 && some.every(part => all.includes(part));
  if (owner === ownOwner || core.includes(ownCore) || ownCore.includes(core) || covers(parts, ownParts) || covers(ownParts, parts)) return false;

  const ownerCore = nameParts(owner).join("");
  const sentences = proseText.split(/(?<=[.;!?])\s+|\n+/).map(text => /\b(?:not|never)\b|n't\b/i.test(text) ? text : text.replace(OWN_WORK_RE, ""));
  for (const text of sentences) {
    if (DERIVED_RE.test(text) || /\b(?:not|never)\s+trained\b|n't\s+trained\b/i.test(text)) return false;
    const named = plainName(text).includes(core) || (ownerCore.length >= 4 && plainName(text).includes(ownerCore));
    if ((named || POINTS_AT_TABLE_RE.test(text)) && !COMPARES_RE.test(text) && (named || !/^\s*#/.test(text))) return false;
  }
  // Every other table row naming it must be a plain comparison as well.
  let listed = 0;
  for (const t of tables) for (const r of t.rows) {
    if (!plainName(r.text).includes(core)) continue;
    const rowCells = cellsOf(r.text), idx = modelColumn(t.headers);
    if (idx < 0 || soleModelId(rowCells[idx] ?? "") !== other || !rowCells.every((cell, i) => i === idx || isPlainCell(cell, t.headers[i] ?? ""))) return false;
    if (t === table && ++listed > 1) return false;
  }
  const metadata = { ...data, readme: undefined };
  return !plainName(JSON.stringify(metadata)).includes(core);
}

// A clean row for this release cannot clear another row that supplied its weights.
const upstreamIds = [base_model, ...allTags.filter(tag => /^base_model:/i.test(tag)).map(tag => tag.split(":").at(-1))]
  .flat().filter(id => typeof id === "string" && id.includes("/"));
function isRelatedRow(row, headers) {
  return COMPONENT_SUBJECT_RE.test(rowSubjectText(row, headers)) || referencesCurrent.test(row)
    || upstreamIds.some(id => rowMentionsModel(row, id, headers));
}

function analyzeReadmeRestrictions(readmeText, modelId) {
  const { tables, proseText } = parseMarkdownTables(readmeText);
  const proseHasNc = hasNcText(proseText);
  const proseRestrictions = matchUseRestrictions(proseText);
  const proseNcDatasets = matchNcDatasets(proseText, { allowComparativeStrip: true });
  let tableConfirmedNc = false;
  const tableConfirmedRestrictions = new Set();
  const tableConfirmedNcDatasets = new Set();
  const otherVariantRestrictedRows = [];
  const reciprocal = findCopyleft(proseText);

  for (const table of tables) {
    const ownRow = isModelComparisonTable(table.headers) && table.rows.some(r => rowMentionsModel(r.text, modelId, table.headers));
    for (const r of table.rows) {
      const hits = findCopyleft(cellsOf(r.text).join(": "));
      if (!hits.length || isUnrelatedBaseline(r.text, table, tables, proseText, modelId)) continue;
      // Beside this model's own row, a row for another variant describes that variant.
      if (ownRow && !rowMentionsModel(r.text, modelId, table.headers) && !isRelatedRow(r.text, table.headers)) continue;
      reciprocal.push(...hits);
    }
    const rowAnalyses = table.rows.map(row => {
      // A one-word label in a license column has no surrounding prose to supply its scope.
      const labels = cellsOf(row.text).filter((_, i) => /^licen[cs]e\b/i.test(table.headers[i] ?? ""))
        .map(cell => cell.replace(/[*'_\x60]/g, "").trim());
      const restrictions = matchUseRestrictions(row.text);
      if (labels.some(label => /^proprietary$/i.test(label))) restrictions.push("proprietary terms");
      return {
        row, nc: hasNcText(row.text) || labels.some(label => /^(?:nc|non[\s-]?commercial)$/i.test(label)),
        restrictions, ncDatasets: matchNcDatasets(row.text, { allowComparativeStrip: true }),
      };
    });
    const restrictedRows = rowAnalyses.filter(a => a.nc || a.restrictions.length || a.ncDatasets.length);
    if (!restrictedRows.length) continue;

    const myRows = rowAnalyses.filter(a => rowMentionsModel(a.row.text, modelId, table.headers));
    const myRowsClean = myRows.length > 0 && myRows.every(a => !a.nc && !a.restrictions.length && !a.ncDatasets.length);
    const hasComponentRestrictedRow = restrictedRows.some(a => isRelatedRow(a.row.text, table.headers));

    if (isModelComparisonTable(table.headers) && myRowsClean && !hasComponentRestrictedRow) {
      for (const a of restrictedRows) otherVariantRestrictedRows.push(extractRowLabel(a.row.text));
    } else {
      for (const a of restrictedRows) {
        if (!myRows.length && isUnrelatedBaseline(a.row.text, table, tables, proseText, modelId)) {
          otherVariantRestrictedRows.push(extractRowLabel(a.row.text));
          continue;
        }
        if (a.nc) tableConfirmedNc = true;
        for (const label of a.restrictions) tableConfirmedRestrictions.add(label);
        for (const ds of a.ncDatasets) tableConfirmedNcDatasets.add(ds);
      }
    }
  }

  return {
    confirmedNc: proseHasNc || tableConfirmedNc,
    restrictionLabels: [...new Set([...proseRestrictions, ...tableConfirmedRestrictions])],
    ncDatasets: [...new Set([...proseNcDatasets, ...tableConfirmedNcDatasets])],
    otherVariantRestrictedRows: [...new Set(otherVariantRestrictedRows)],
    reciprocal,
  };
}

function isEvaluationTable(table) {
  const evalHeading = /\b(?:eval(?:uation)?|benchmark|results?|metrics?|performance|scores?|zero[\s-]?shot|ablation)\b/i.test(table.heading)
    && !/\b(?:train(?:ing)?|pre[\s-]?train(?:ing)?|fine[\s-]?tun(?:ing|ed)|corpora|corpus)\b/i.test(table.heading);
  const otherHeaders = table.headers.filter(h => !/^(?:training\s+)?datasets?\b/i.test(h));
  const hasMetricHeader = otherHeaders.some(h => /\b(?:acc(?:uracy)?|f1|precision|recall|map|bleu|rouge|wer|cer|score|latency|fps|rmse|psnr|ssim|perplexity|ppl|loss|top-?[15]|auc|exact[\s-]?match|em)\b/i.test(h));
  const hasTrainingHeader = otherHeaders.some(h => /\b(?:pairs?|tuples?|samples?|examples?|tokens?|hours?|licen[cs]e|source|paper|weight|proportion|train(?:ing)?|size)\b/i.test(h));
  return (evalHeading && !hasTrainingHeader) || (hasMetricHeader && !hasTrainingHeader);
}

const GENERIC_DATASET_WORDS = new Set([
  "data", "dataset", "datasets", "text", "open", "wiki", "corpus", "corpora", "images", "audio",
  "speech", "pairs", "train", "training", "eval", "test", "sample", "samples", "base", "model",
]);

function extractUnlistedReadmeDatasets(readmeText, knownDatasets) {
  const { tables } = parseMarkdownTables(readmeText);
  const norm = s => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
  const tokensOf = s => s.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const knownNorms = knownDatasets.map(d => norm(d.split("/").pop() ?? d)).filter(Boolean);
  const knownFullNorms = knownDatasets.map(norm).filter(Boolean);
  const knownTokenSets = knownDatasets.map(d => tokensOf(d.split("/").pop() ?? d));
  const matchesPair = (a, b, aToks, bToks) => {
    if (!a || !b) return false;
    if (a === b) return true;
    const shorter = a.length <= b.length ? a : b;
    if (GENERIC_DATASET_WORDS.has(shorter)) return false;
    if (aToks?.length && bToks?.length) {
      const [small, big] = aToks.length <= bToks.length ? [aToks, bToks] : [bToks, aToks];
      const meaningful = small.filter(t => !GENERIC_DATASET_WORDS.has(t));
      if (meaningful.length && meaningful.every(t => big.includes(t))) return true;
    }
    return shorter.length >= 6 && (a.includes(b) || b.includes(a));
  };
  const matchesKnown = (label, rawCell) => {
    const hfLinks = [...rawCell.matchAll(/huggingface\.co\/datasets\/([^\s)"'#]+)/gi)].map(m => norm(m[1]));
    if (hfLinks.some(link => knownFullNorms.some(kf => link === kf))) return true;
    const clean = label.replace(/\([^)]*\)/g, " ");
    const n = norm(clean);
    const nFull = norm(label);
    const toks = tokensOf(clean);
    const toksFull = tokensOf(label);
    if (!n) return true;
    return knownNorms.some((k, i) => {
      const kf = knownFullNorms[i];
      const kt = knownTokenSets[i];
      return matchesPair(n, k, toks, kt) || matchesPair(nFull, k, toksFull, kt) || matchesPair(n, kf, toks, kt) || matchesPair(nFull, kf, toksFull, kt);
    });
  };
  const unlisted = [];
  for (const table of tables) {
    const dsIdx = table.headers.findIndex(h => /^(?:training\s+)?datasets?\b/i.test(h));
    if (dsIdx < 0 || isEvaluationTable(table)) continue;
    for (const row of table.rows) {
      const cells = row.text.trim().replace(/^\||\|$/g, "").split("|").map(c => c.trim());
      const raw = cells[dsIdx] ?? "";
      const text = raw
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .replace(/[*_`]/g, "")
        .replace(/\s+/g, " ")
        .trim();
      if (!text || /^(?:total|all|sum|summary|-+)$/i.test(text)) continue;
      if (!matchesKnown(text, raw) && !unlisted.includes(text)) unlisted.push(text);
    }
  }
  return unlisted;
}

function inspectLicenseContent(text, fileLabel) {
  if (!text || !text.trim()) {
    record("missingFiles", "review", "empty_license_file",
      `Pinned ${fileLabel} file is empty; verify and pin upstream license text`, { source: fileLabel });
    return;
  }
  for (const { license, text: evidence } of findCopyleft(text)) {
    record("unresolvedEvidence", "review", "pinned_reciprocal_license",
      `Inspect terms and obligations for ${license} in ${fileLabel}`, { source: fileLabel, evidence });
  }
  if (hasNcText(text)) {
    record("explicitUseRestrictions", "blocked", "license_noncommercial_restriction",
      "Pinned license text imposes a noncommercial restriction", { source: fileLabel });
  }
  const licenseRestrictions = matchUseRestrictions(text);
  if (licenseRestrictions.length) {
    record("explicitUseRestrictions", "blocked", "license_use_restriction",
      `Pinned license text imposes explicit use or deployment restrictions (${licenseRestrictions.join(", ")})`,
      { source: fileLabel, evidence: licenseRestrictions.join(", ") });
  }
  if (/\ball\s+rights\s+reserved\b/i.test(text) && !PERMISSIVE_GRANT_RE.test(text)) {
    record("explicitUseRestrictions", "blocked", "all_rights_reserved_license",
      "Pinned license text asserts all rights reserved without a permissive redistribution grant", { source: fileLabel });
  }
  const noticeRefRe = /(?:refer\s+to|see|listed\s+in|detailed\s+in)\s+(?:the\s+)?["'`]?(?:(NOTICES?\.(?:txt|md))["'`]?(?:\s+file)?|(NOTICES?)["'`]?\s+file)(?:\s+in\s+the\s+root\s+directory)?/gi;
  for (const noticeRef of text.matchAll(noticeRefRe)) {
    const noticeName = noticeRef[1] ?? noticeRef[2];
    const needsRoot = /\bin\s+the\s+root\s+directory\b/i.test(noticeRef[0]);
    const hasNoticeFile = siblingNames.some(f => (needsRoot ? /^notices?(?:$|[._-])/i : /(?:^|\/)notices?(?:$|[._-])/i).test(f) && !NON_TEXT_FILE_RE.test(f));
    if (!hasNoticeFile) {
      record("missingFiles", "review", "missing_referenced_notice",
        `Pinned license references ${noticeName} file, but no ${needsRoot ? "root " : ""}NOTICE/NOTICES file exists in repository`,
        { source: fileLabel, evidence: noticeRef[0].replace(/\s+/g, " ") });
    }
  }
}

const [{ text: readmeText, checked: readmeChecked }, { text: licenseText, file: checkedLicenseFile, checked: licenseChecked }, extraLicenseChecks] = await Promise.all([
  loadReadme(),
  loadLicense(),
  loadAdditionalLicenses(),
]);

for (const licFile of [...new Set([primaryLicenseFile, ...additionalRootLicenses].filter(Boolean))]) {
  if (siblingSizeMap.get(licFile) === 0) {
    record("missingFiles", "review", "empty_license_file",
      `Pinned ${licFile} file is empty; verify and pin upstream license text`, { source: licFile });
  }
}
const needsLicenseInspection = labels.length !== 1 || !standard.includes(labels[0]) || license_name != null || license_link != null;
if (primaryLicenseFile && !licenseChecked && (!values.fixture || needsLicenseInspection)) {
  record("unresolvedEvidence", "review", "license_file_unchecked",
    `Inspect pinned ${primaryLicenseFile} for custom license terms and use restrictions`, { source: primaryLicenseFile });
}
if (licenseChecked) {
  inspectLicenseContent(licenseText, checkedLicenseFile ?? "LICENSE");
}
if (additionalRootLicenses.length) {
  const checkedMap = new Map(extraLicenseChecks.map(item => [item.file, item]));
  const uncheckedExtra = [];
  for (const extraFile of additionalRootLicenses) {
    const res = checkedMap.get(extraFile);
    if (res?.checked) inspectLicenseContent(res.text, extraFile);
    else uncheckedExtra.push(extraFile);
  }
  if (uncheckedExtra.length) {
    record("unresolvedEvidence", "review", "additional_license_files_unchecked",
      "Inspect additional license files in repository: " + uncheckedExtra.join(", "),
      { source: "siblings", evidence: uncheckedExtra.join(", ") });
  }
}

if (readmeFile && !readmeChecked) {
  record("unresolvedEvidence", "review", "readme_unchecked",
    "Inspect pinned README.md for training data and license restrictions", { source: readmeFile });
}

const declaredTrainingDatasets = [
  ...cardDatasetList,
  ...allTags.filter(t => /^dataset:/i.test(t)).map(t => t.slice("dataset:".length).trim()),
].filter(Boolean);
const metadataDatasetSignals = [...allTags, ...detectedDatasets].join(" ");
const metaNcDatasets = matchNcDatasets(metadataDatasetSignals);
for (const label of metaNcDatasets) {
  record("explicitUseRestrictions", "blocked", "noncommercial_dataset",
    `Training dataset carries noncommercial restriction (${label})`, { source: "metadata", evidence: label });
}
const declaredTrainingText = declaredTrainingDatasets.join(" ");
for (const pattern of DECLARED_NC_DATASET_PATTERNS) {
  if (pattern.re.test(declaredTrainingText)) {
    record("explicitUseRestrictions", "blocked", "noncommercial_dataset",
      `Training dataset carries noncommercial restriction (${pattern.label})`, { source: "metadata", evidence: pattern.label });
  }
}
const ncDatasetEntries = detectedDatasets.filter(d => NC_DATASET_TAG_RE.test(d));
if (ncDatasetEntries.length) {
  record("explicitUseRestrictions", "blocked", "noncommercial_dataset",
    `Training dataset metadata cites noncommercial restriction (${ncDatasetEntries.join(", ")})`,
    { source: "metadata", evidence: ncDatasetEntries.join(", ") });
}

if (readmeChecked && (!readmeText || !readmeText.trim())) {
  record("unresolvedEvidence", "review", "empty_readme_file",
    `Pinned ${readmeFile ?? "README.md"} file is empty; verify training data provenance and license scope`,
    { source: readmeFile ?? "README.md" });
} else if (readmeText) {
  const readmeRestrictions = analyzeReadmeRestrictions(readmeText, model);
  // The card label can say MIT while the README names another license for a part.
  for (const { license, text } of readmeRestrictions.reciprocal) {
    record("unresolvedEvidence", "review", "readme_reciprocal_license",
      `Inspect terms and obligations for ${license}, named in README.md: "${text}"`, { source: readmeFile ?? "README.md", evidence: text });
  }
  for (const label of readmeRestrictions.ncDatasets) {
    record("explicitUseRestrictions", "blocked", "noncommercial_dataset",
      `Training dataset carries noncommercial restriction (${label})`, { source: "README.md", evidence: label });
  }
  if (readmeRestrictions.confirmedNc) {
    record("explicitUseRestrictions", "blocked", "readme_noncommercial_restriction",
      "Card or README cites noncommercial restriction (CC BY-NC / non-commercial)", { source: "README.md" });
  }
  if (readmeRestrictions.restrictionLabels.length) {
    record("explicitUseRestrictions", "blocked", "readme_use_restriction",
      `Card or README states explicit use or deployment restrictions (${readmeRestrictions.restrictionLabels.join(", ")})`,
      { source: "README.md", evidence: readmeRestrictions.restrictionLabels.join(", ") });
  }
  if (readmeRestrictions.otherVariantRestrictedRows.length) {
    const hasSinglePermissiveCard = labels.length === 1 && standard.includes(labels[0]);
    const hasRootLicenseEvidence = rootLicenseFiles.length > 0
      && siblingSizeMap.get(primaryLicenseFile) !== 0
      && (values.fixture ? (!licenseChecked || Boolean(licenseText?.trim())) : (licenseChecked && Boolean(licenseText?.trim())));
    if (hasSinglePermissiveCard && hasRootLicenseEvidence) {
      record("unresolvedEvidence", "review", "readme_comparison_table_restriction",
        `README comparison table mentions noncommercial or restricted terms for other model variants or baselines (not confirmed for ${model}); verify pinned license scope before continuing`,
        { source: "README.md", evidence: `Other table rows: ${readmeRestrictions.otherVariantRestrictedRows.join(", ")}` });
    } else {
      record("unresolvedEvidence", "blocked", "readme_other_variant_nc_mention",
        `README comparison table cites noncommercial or restricted terms for other model variants (not confirmed for ${model}) without pinned root LICENSE evidence; verify pinned license scope before continuing`,
        { source: "README.md", evidence: `Other table rows: ${readmeRestrictions.otherVariantRestrictedRows.join(", ")}` });
    }
  }
  if (restrictedDataReintroduced(readmeText)) {
    record("unclearTrainingTerms", "review", "restricted_data_reintroduced",
      "Check whether restricted data excluded at one stage was used in later training", { source: "README.md" });
  }
  if (UNKNOWN_DATASET_RE.test(readmeText)) {
    record("unclearTrainingTerms", "review", "unknown_training_dataset",
      "Training dataset is unknown or undocumented in README; verify dataset provenance and rights", { source: "README.md" });
  } else if (!detectedDatasets.length) {
    const trainingScanText = readmeText.replace(COMPARATIVE_DATASET_RE, " ");
    if (!DISCLOSED_PERMISSIVE_TRAINING_RE.test(trainingScanText) || UNSPECIFIED_TRAINING_MENTION_RE.test(trainingScanText)) {
      record("unclearTrainingTerms", "review", "undisclosed_training_data",
        "No training dataset disclosed in card metadata; verify training data provenance and rights", { source: "README.md" });
    }
  }
  const unlistedDatasets = extractUnlistedReadmeDatasets(readmeText, detectedDatasets);
  if (unlistedDatasets.length) {
    record("unclearTrainingTerms", "review", "readme_unlisted_training_datasets",
      "README training data table names datasets absent from card metadata: " + unlistedDatasets.join(", "),
      { source: "README.md", evidence: unlistedDatasets.join(", ") });
  }
}

// Metadata can identify conventional sidecars, but cannot prove which files the graph opens.
const SIDECAR = /(?:\.onnx[_.-]data|\.data)(?:[_.-](\d+)(?:-of-(\d+))?)?$/i;
const tensorGraph = name => name.replace(SIDECAR, ".onnx");
const duplicateNames = new Set();
const seenNames = new Set();
for (const name of siblingNames) {
  if (seenNames.has(name)) duplicateNames.add(name);
  seenNames.add(name);
}
const asset = f => {
  const file = f.rfilename;
  const conflict = f.size != null && f.lfs?.size != null && f.size !== f.lfs.size;
  if (conflict || duplicateNames.has(file)) {
    record("unresolvedEvidence", "review", "conflicting_file_metadata",
      "Verify duplicate entries or conflicting sizes for " + file, { source: "siblings", evidence: file });
  }
  return { file, bytes: conflict || duplicateNames.has(file) ? null : f.size ?? f.lfs?.size ?? null,
    ...(f.lfs?.sha256 && { sha256: f.lfs.sha256 }) };
};
const attachedExternal = new Set();
// A bare sidecar name is relative to its graph. If several graphs have the same
// name, use a path in the same sentence or leave all plausible matches for review.
const graphDir = graph => graph.slice(0, graph.lastIndexOf("/") + 1);
// Only a direct requirement can override the filename convention. A comparison
// or a nearby graph name does not establish that it loads the other file.
const requiredBy = new Map();
function recordTensorRequirement(sentence) {
  const line = sentence.trim().replace(/[\x60*]/g, "").replace(/\.$/, "");
  const match = /^for\s+(\S+\.onnx),?\s+the required external tensor file is\s+(\S+)$/i.exec(line)
    ?? /^(\S+\.onnx)\s+requires (?:the )?external tensor file\s+(\S+)$/i.exec(line);
  if (!match) return false;
  const named = match[1].replace(/^\.\//, "");
  const name = match[2].replace(/^\.\//, "");
  const targets = seenNames.has(named) ? [named] : named.includes("/") ? [] : siblingNames.filter(file => file.endsWith("/" + named));
  if (!targets.length) return true; // A declaration for an absent graph cannot name a dependency of this one.
  if (targets.length > 1) return false; // Keep the usual ambiguous-basename review.
  const [graph] = targets;
  if (!/^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.[\w-]+$/.test(name) || /\.onnx$/i.test(name)) return false;
  const file = name.includes("/") ? name : graphDir(graph) + name;
  if (!requiredBy.has(file)) requiredBy.set(file, new Set());
  requiredBy.get(file).add(graph);
  return true;
}
const mentioned = new Set();
const unscoped = new Set();
for (const sentence of (readmeText ?? "").split(/(?<=[.!?;])\s+|\n+/)) {
  if (recordTensorRequirement(sentence)) continue;
  const paths = (sentence.match(/[\w./-]+/g) ?? []).map(name => name.replace(/^\.\//, "").replace(/\.+$/, ""));
  const graphs = paths.filter(name => /\.onnx$/i.test(name) && seenNames.has(name));
  for (const name of paths.filter(name => SIDECAR.test(name))) {
    if (name.includes("/")) {
      mentioned.add(name);
      continue;
    }
    const matches = graphs.filter(graph => graph.split("/").at(-1).replace(/\.onnx$/i, ".onnx") === tensorGraph(name));
    if (!matches.length) unscoped.add(name);
    for (const graph of matches) mentioned.add(graphDir(graph) + name);
  }
}
const external = siblings.filter(f => SIDECAR.test(f.rfilename) || requiredBy.has(f.rfilename)).map(asset);
function incompleteShards(tensors) {
  const sets = new Map();
  for (const { file } of tensors) {
    const [, index, count] = SIDECAR.exec(file) ?? [];
    if (!count) continue;
    const prefix = file.replace(/\d+-of-\d+$/i, "");
    if (!sets.has(prefix)) sets.set(prefix, { count: Number(count), indexes: new Set() });
    const set = sets.get(prefix);
    if (set.count !== Number(count) || Number(index) < 1 || Number(index) > set.count) return true;
    set.indexes.add(Number(index));
  }
  return [...sets.values()].some(set => set.indexes.size !== set.count);
}
const graphs = siblings.filter(f => /\.onnx$/i.test(f.rfilename)).map(f => {
  const graph = asset(f);
  const graphName = graph.file.replace(/\.onnx$/i, ".onnx");
  const matchesGraph = name => requiredBy.get(name)?.has(graph.file) ?? (tensorGraph(name) === graphName);
  const tensors = external.filter(t => matchesGraph(t.file));
  for (const t of tensors) attachedExternal.add(t.file);
  const references = new Set([...requiredBy.keys(), ...mentioned, ...[...unscoped].map(name => graphDir(graph.file) + name)]);
  const missing = [...references].filter(name => matchesGraph(name) && !seenNames.has(name));
  if (missing.length) record("missingFiles", "review", "missing_referenced_tensor",
    "Verify external files named in the README but absent from the inventory: " + missing.join(", "), { source: "README.md" });
  const incomplete = incompleteShards(tensors);
  if (incomplete) record("missingFiles", "review", "incomplete_external_tensors",
    "Verify the incomplete external tensor shard set for " + graph.file, { source: "siblings" });
  const sizes = [graph, ...tensors].map(t => t.bytes);
  const graphBytes = !missing.length && !incomplete && sizes.every(n => Number.isSafeInteger(n) && n > 0)
    ? sizes.reduce((a, b) => a + b, 0) : null;
  if (/(?:^|[_.-])(?:arm64|aarch64|avx\w*|x86_64|neon)(?:[_.-]|$)/i.test(graph.file))
    record("unresolvedEvidence", "review", "arch_specific_graph", "Check target architecture and WASM parity for " + graph.file, { source: "siblings", evidence: graph.file });
  return { ...graph, tensors, graphBytes };
});
const orphanExternal = external.filter(t => !attachedExternal.has(t.file));
const support = siblings.filter(f => /(?:^|\/)(?:tokenizer(?:_config)?|vocab|(?:[\w-]*_)?config|merges|special_tokens_map|added_tokens|sentencepiece(?:[.]bpe)?|spiece)[.]/i.test(f.rfilename)).map(asset);
const safetensorFiles = siblings.filter(f => /\.safetensors$/i.test(f.rfilename)).map(asset);
const hasSafeWeights = graphs.length > 0 || safetensorFiles.length > 0;
const hasPickleWeights = siblingNames.some(f => /\.(pkl|pt|pth|ckpt|bin)$/i.test(f));
const hasOtherWeights = siblingNames.some(f => /\.(?:ort|tflite|gguf|mlmodel|mlpackage|pb|h5|msgpack|npz|weights)$/i.test(f));
const hasRuntimeConfig = Boolean(data.library_name || cardData?.library || data.config?.model_type || data.config?.architectures?.length
  || siblingNames.some(f => /(?:^|\/)(?:[\w-]*_)?config\.json$/i.test(f)));
const hasTokenizerData = siblings.some(f => TOKENIZER_DATA_RE.test(f.rfilename)
  && !/(?:^|\/)(?:merges\.txt|bpe\.codes)$/i.test(f.rfilename) && (f.size ?? f.lfs?.size) !== 0);
const hasTokenizerConfigOnly = !hasTokenizerData && siblingNames.some(f => TOKENIZER_CONFIG_RE.test(f));
const isNonTextFeatureExtractor = task === "feature-extraction" && (
  siblingNames.some(f => /(?:^|\/)(?:preprocessor|image_processor|feature_extractor)_config\.json$/i.test(f))
  || allTags.some(t => /^(?:vision|image|audio|speech|timm|image-feature-extraction|audio-feature-extraction)$/i.test(t))
);

if (graphs.some(g => g.graphBytes > 25 * 1024 * 1024))
  record("unresolvedEvidence", "review", "large_graph_artifact", "Check asset hosting limit and measure device memory before choosing a graph", { source: "siblings" });
if (!graphs.length && safetensorFiles.length) {
  const safeTotal = safetensorFiles.reduce((sum, f) => sum + (Number.isSafeInteger(f.bytes) && f.bytes > 0 ? f.bytes : 0), 0);
  if (safeTotal > 25 * 1024 * 1024) {
    const evidence = safetensorFiles.length === 1
      ? `${safetensorFiles[0].file} (${safeTotal} bytes)`
      : `${safetensorFiles.length} shards (${safeTotal} bytes total)`;
    record("unresolvedEvidence", "review", "large_preconversion_weights",
      "Pre-conversion safetensors weights exceed 25 MB; check conversion target size and device memory",
      { source: "siblings", evidence });
  }
}
if (external.length)
  record("unresolvedEvidence", "review", "external_tensors", "Inspect external tensor dependencies before estimating transfer", { source: "siblings" });
if (orphanExternal.length)
  record("missingFiles", "review", "orphan_external_tensors",
    "External tensor sidecars have no matching ONNX graph in repository: " + orphanExternal.map(t => t.file).join(", "),
    { source: "siblings", evidence: orphanExternal.map(t => t.file).join(", ") });
if (graphs.some(g => !Number.isSafeInteger(g.graphBytes) || g.graphBytes <= 0))
  record("unresolvedEvidence", "review", "missing_graph_sizes", "Verify missing graph sizes", { source: "siblings" });
if (hasPickleWeights)
  record("unresolvedEvidence", "review", "pickle_weights_present", "Possible pickle weights, use safe alternatives only", { source: "siblings" });
if (hasPickleWeights && !hasSafeWeights)
  record("missingFiles", "review", "missing_safe_weights", "No safe portable weight artifact (.onnx or .safetensors); repository provides pickle weights only", { source: "siblings" });
if (siblings.length > 0 && !hasSafeWeights && !hasPickleWeights && !hasOtherWeights)
  record("missingFiles", "review", "missing_weight_files", "No model weight files found in repository", { source: "siblings" });
if (!graphs.length)
  record("missingFiles", "review", "missing_onnx_graph", "No ONNX graph, check conversion", { source: "siblings" });
if (TEXT_TASKS.has(task) && !isNonTextFeatureExtractor && hasRuntimeConfig && !hasTokenizerData) {
  record("missingFiles", "review", "missing_tokenizer_files",
    `Missing tokenizer or vocabulary files in repository for ${task} model`,
    hasTokenizerConfigOnly ? { source: "siblings", evidence: "tokenizer config present without vocabulary/tokenizer data file" } : { source: "siblings" });
}
if (siblingNames.some(f => /\.py$/i.test(f)) || data.config?.auto_map)
  record("unresolvedEvidence", "review", "custom_code", "Inspect custom code requirements", { source: "siblings" });
if (!task)
  record("unresolvedEvidence", "review", "missing_task", "Infer task from model card", { source: "metadata" });

const shrink = { model, revision, task: task ?? null, devices: ["desktop CPU", "phone CPU"], fixtures: [],
  status: existsSync(new URL("../../shrink-model/SKILL.md", import.meta.url)) ? "not run" : "pending" };
console.log(JSON.stringify({ model, revision, source: values.fixture ? "fixture" : url,
  card: "https://huggingface.co/" + model + "/tree/" + revision, license, terms, detectedDatasets, notices, licenseFiles,
  readmeChecked, licenseChecked, graphs, external, support, findings, blocked, review,
  status: blocked.length ? "blocked" : review.length ? "review" : "candidate", shrink }, null, 2));
if (blocked.length) process.exitCode = 2;
