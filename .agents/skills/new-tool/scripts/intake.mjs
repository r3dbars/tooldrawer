// Inspect public metadata only. node intake.mjs <URL|owner/model> [--fixture metadata.json] [--readme README.md] [--license LICENSE]
import { readFileSync, existsSync } from "node:fs";
import { parseArgs } from "node:util";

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
const { sha: revision, pipeline_tag: task, siblings = [], cardData } = data;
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

const labels = [license].flat().filter(Boolean).map(x => String(x).trim().toLowerCase());
const { license_name, license_link, base_model, datasets } = cardData ?? {};
const terms = { license_name, license_link, base_model, datasets };
const NC_LICENSE_RE = /(?:^|[^a-z])nc(?:[^a-z]|$)|non[\s_-]?commercial/i;
const NC_TEXT_RE = /\bcc[\s_-]?by[\s_-]?nc(?:[\s_-]?(?:sa|nd))?\b|\bnon[\s_-]?commercial\s+(?:only|use\s+only|purposes?\s+only|research|licen[cs]e)\b|\b(?:for|strictly|restricted\s+to)\s+non[\s_-]?commercial\b|\bnot\s+(?:for|permitted\s+for)\s+commercial\b/i;
const NC_DATASET_RE = /\bcubicasa(?:5k)?\b/i;
const UNKNOWN_DATASET_RE = /\bunknown\s+dataset\b|\bfine[\s-]?tuned\s+on\s+(?:an?\s+)?unknown\b|\btraining\s+(?:and\s+evaluation\s+)?data\b[\s\S]{0,80}\b(?:more\s+information\s+needed|tbd|todo|unknown|n\/a)\b/i;
const USE_RESTRICTION_PATTERNS = [
  {
    label: "anti-compete clause",
    re: /\b(?:may\s+not|shall\s+not|not\s+permitted\s+to)\s+(?:deploy|use|distribute|sublicense|reproduce|make\s+available)\b[\s\S]{0,140}\bcompet(?:e|es|ing|ition)\b/i,
  },
  {
    label: "third-party enablement restriction",
    re: /\b(?:may\s+not|shall\s+not|without\s+limitation)\b[\s\S]{0,120}\benabling\s+any\s+third\s+party\s+to\s+(?:develop|deploy|build|use)\b/i,
  },
  {
    label: "restricted deployment scope",
    re: /\bmay\s+(?:deploy|use)\b[\s\S]{0,140}\bsolely\s+(?:for|to)\b[\s\S]{0,140}\b(?:direct\s+end\s+users|internal\s+(?:use|evaluation|research)|personal\s+use)\b/i,
  },
  {
    label: "additional conditions beyond permissive license",
    re: /\b(?:apache|mit|bsd)\b[\s\S]{0,120}\bwith\s+(?:the\s+)?following\s+additional\s+(?:conditions|restrictions|terms)\b/i,
  },
  {
    label: "research/evaluation-only or no-redistribution restriction",
    re: /\b(?:research|academic|evaluation|educational|personal)\s+(?:use\s+)?only\b|\bnot\s+(?:for|permitted\s+for)\s+(?:production|redistribution|commercial)\b|\bno\s+redistribution\b|\bgeo[\s-]?restricted\b/i,
  },
];
const TEXT_TASKS = new Set([
  "token-classification", "text-classification", "sentence-similarity", "feature-extraction",
  "question-answering", "fill-mask", "text-generation", "text2text-generation",
  "summarization", "translation", "zero-shot-classification",
]);
const TOKENIZER_FILE_RE = /(?:^|\/)(?:tokenizer(?:_config)?|vocab|merges|sentencepiece(?:[.]bpe)?|spiece|bpe|tiktoken)[._-]|(?:^|\/)(?:tokenizer\.model|vocab\.txt|vocab\.json|merges\.txt)$/i;

if ([...labels, license_name, license_link].some(x => NC_LICENSE_RE.test(x ?? "")))
  record("explicitUseRestrictions", "blocked", "noncommercial_license", "Noncommercial restriction needs separate clearance", { source: "metadata" });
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
  const category = field === "datasets" || field === "base_model" ? "unclearTrainingTerms" : "unresolvedEvidence";
  const evidence = Array.isArray(value)
    ? `${value.length} ${value.length === 1 ? "entry" : "entries"} (${value.slice(0, 5).join(", ")}${value.length > 5 ? ", ..." : ""})`
    : String(value);
  record(category, "review", "card_" + field, "Review " + field + " from the pinned card", { source: "metadata", evidence });
}

const allTags = [...(Array.isArray(data.tags) ? data.tags : []), ...(Array.isArray(cardData?.tags) ? cardData.tags : [])]
  .filter(x => typeof x === "string").map(x => x.trim());
const cardDatasetList = [datasets].flat().filter(Boolean).map(x => String(x).trim());
const detectedSet = new Set(cardDatasetList);
for (const tag of allTags) {
  if (/^dataset:/i.test(tag)) detectedSet.add(tag.slice("dataset:".length).trim());
  if (/^license:/i.test(tag) && NC_LICENSE_RE.test(tag.slice("license:".length)))
    record("explicitUseRestrictions", "blocked", "noncommercial_license_tag", "Noncommercial restriction in card tags needs separate clearance", {
      source: "metadata", evidence: tag,
    });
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
const notices = siblingNames.filter(f => /(?:^|\/)(?:licen[cs]e|notice|copying|readme)(?:$|[._-])/i.test(f));
const licenseFiles = siblingNames.filter(f => /(?:^|\/)(?:licen[cs]e|copying)(?:$|[._-])/i.test(f));
if (!licenseFiles.length)
  record("missingFiles", "review", "missing_license_file",
    "Missing standalone LICENSE file in repository; verify and pin upstream license text", { source: "siblings" });

const readmeFile = siblingNames.find(f => /^readme(?:\.[^/]+)?$/i.test(f))
  ?? siblingNames.find(f => /(?:^|\/)readme(?:\.[^/]+)?$/i.test(f))
  ?? null;
const linkedLicense = typeof license_link === "string"
  ? siblingNames.find(f => f.toLowerCase() === license_link.trim().replace(/^\.\//, "").toLowerCase()) ?? null
  : null;
const primaryLicenseFile = linkedLicense
  ?? licenseFiles.find(f => /^(?:licen[cs]e|copying)(?:\.[^/]+)?$/i.test(f))
  ?? licenseFiles[0]
  ?? null;

async function fetchPinnedText(filePath) {
  if (!filePath || !/^[a-f0-9]{40}$/.test(revision)) return { text: null, checked: false };
  const rawUrl = `https://huggingface.co/${model}/raw/${revision}/${filePath.split("/").map(encodeURIComponent).join("/")}`;
  try {
    const response = await fetch(rawUrl, { redirect: "follow", signal: AbortSignal.timeout(15000) });
    const finalHost = new URL(response.url).hostname;
    if (!response.ok || !(finalHost === "huggingface.co" || finalHost.endsWith(".hf.co") || finalHost === "hf.co")) {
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

function parseMarkdownTables(text) {
  const lines = text.split(/\r?\n/);
  const tables = [];
  const tableLineIndices = new Set();
  for (let i = 0; i < lines.length - 1; i++) {
    const header = lines[i].trim();
    const sep = lines[i + 1].trim();
    if (!header.includes("|") || !/^\|?\s*:?-{1,}:?\s*(?:\|\s*:?-{1,}:?\s*)+\|?$/.test(sep)) continue;
    const rows = [];
    tableLineIndices.add(i);
    tableLineIndices.add(i + 1);
    let j = i + 2;
    while (j < lines.length && lines[j].trim().includes("|") && !/^\s*$/.test(lines[j])) {
      tableLineIndices.add(j);
      rows.push({ lineIndex: j, text: lines[j] });
      j++;
    }
    tables.push({ header, rows });
    i = j - 1;
  }
  const proseLines = lines.filter((_, idx) => !tableLineIndices.has(idx));
  return { tables, proseText: proseLines.join("\n") };
}

function rowMentionsModel(rowText, modelId) {
  const lower = rowText.toLowerCase();
  const full = modelId.toLowerCase();
  if (lower.includes(full)) return true;
  const short = full.split("/")[1];
  if (!short) return false;
  return new RegExp(`(?<![a-z0-9._-])${escRe(short)}(?![a-z0-9._-])`, "i").test(rowText);
}

function analyzeReadmeRestrictions(readmeText, modelId) {
  const { tables, proseText } = parseMarkdownTables(readmeText);
  const proseHasNc = NC_TEXT_RE.test(proseText);
  let tableConfirmedNc = false;
  const otherVariantNcRows = [];

  for (const table of tables) {
    const ncRows = table.rows.filter(r => NC_TEXT_RE.test(r.text));
    if (!ncRows.length) continue;
    const myRows = table.rows.filter(r => rowMentionsModel(r.text, modelId));
    if (myRows.length && myRows.every(r => !NC_TEXT_RE.test(r.text))) {
      for (const r of ncRows) {
        const firstCell = r.text.trim().replace(/^\|/, "").split("|")[0]?.trim() || r.text.trim().slice(0, 60);
        otherVariantNcRows.push(firstCell);
      }
    } else {
      tableConfirmedNc = true;
    }
  }

  const confirmedNc = proseHasNc || tableConfirmedNc;
  const otherVariantOnlyNc = !confirmedNc && otherVariantNcRows.length > 0;
  const nonOtherText = proseText + "\n" + tables.flatMap(t => t.rows.filter(r => rowMentionsModel(r.text, modelId)).map(r => r.text)).join("\n");
  const restrictionLabels = USE_RESTRICTION_PATTERNS.filter(p => p.re.test(nonOtherText)).map(p => p.label);
  return { confirmedNc, otherVariantOnlyNc, otherVariantNcRows, restrictionLabels };
}

function extractUnlistedReadmeDatasets(readmeText, knownDatasets) {
  const { tables } = parseMarkdownTables(readmeText);
  const norm = s => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
  const knownNorms = knownDatasets.map(d => norm(d.split("/").pop() ?? d)).filter(Boolean);
  const knownFullNorms = knownDatasets.map(norm).filter(Boolean);
  const matchesKnown = (label, rawCell) => {
    const hfLinks = [...rawCell.matchAll(/huggingface\.co\/datasets\/([^\s)"'#]+)/gi)].map(m => norm(m[1]));
    if (hfLinks.some(link => knownFullNorms.some(kf => kf === link || link.includes(kf) || kf.includes(link)))) return true;
    const clean = label.replace(/\([^)]*\)/g, " ");
    const n = norm(clean);
    const nFull = norm(label);
    if (!n) return true;
    return knownNorms.some((k, i) => {
      const kf = knownFullNorms[i];
      return n.includes(k) || k.includes(n) || nFull.includes(k) || kf.includes(n) || n.includes(kf);
    });
  };
  const unlisted = [];
  for (const table of tables) {
    const headers = table.header.trim().replace(/^\||\|$/g, "").split("|").map(c => c.trim());
    const dsIdx = headers.findIndex(h => /^datasets?\b/i.test(h));
    if (dsIdx < 0) continue;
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

const [{ text: readmeText, checked: readmeChecked }, { text: licenseText, file: checkedLicenseFile, checked: licenseChecked }] = await Promise.all([
  loadReadme(),
  loadLicense(),
]);

const needsLicenseInspection = labels.length !== 1 || !standard.includes(labels[0]) || license_name != null || license_link != null;
if (primaryLicenseFile && !licenseChecked && needsLicenseInspection) {
  record("unresolvedEvidence", "review", "license_file_unchecked",
    `Inspect pinned ${primaryLicenseFile} for custom license terms and use restrictions`, { source: primaryLicenseFile });
}
if (licenseChecked && licenseText) {
  if (NC_TEXT_RE.test(licenseText)) {
    record("explicitUseRestrictions", "blocked", "license_noncommercial_restriction",
      "Pinned license text imposes a noncommercial restriction", { source: checkedLicenseFile });
  }
  const licenseRestrictions = USE_RESTRICTION_PATTERNS.filter(p => p.re.test(licenseText)).map(p => p.label);
  if (licenseRestrictions.length) {
    record("explicitUseRestrictions", "blocked", "license_use_restriction",
      `Pinned license text imposes explicit use or deployment restrictions (${licenseRestrictions.join(", ")})`,
      { source: checkedLicenseFile, evidence: licenseRestrictions.join(", ") });
  }
  const noticeRef = /(?:refer\s+to|see)\s+(?:the\s+)?["'`]?(NOTICES?(?:\.(?:txt|md))?)["'`]?\s+file/i.exec(licenseText);
  const hasNoticeFile = siblingNames.some(f => /(?:^|\/)notices?(?:$|[._-])/i.test(f));
  if (noticeRef && !hasNoticeFile) {
    record("missingFiles", "review", "missing_referenced_notice",
      `Pinned license references ${noticeRef[1]} file, but no NOTICE/NOTICES file exists in repository`,
      { source: checkedLicenseFile, evidence: noticeRef[0].replace(/\s+/g, " ") });
  }
}

if (readmeFile && !readmeChecked) {
  record("unresolvedEvidence", "review", "readme_unchecked",
    "Inspect pinned README.md for training data and license restrictions", { source: readmeFile });
}
const metadataSignals = [...allTags, ...detectedDatasets].join(" ");
if (NC_DATASET_RE.test(metadataSignals) || (readmeText && NC_DATASET_RE.test(readmeText))) {
  record("explicitUseRestrictions", "blocked", "noncommercial_dataset",
    "Training dataset carries noncommercial restriction (CubiCasa5K / CC BY-NC 4.0)", { source: readmeText && NC_DATASET_RE.test(readmeText) ? "README.md" : "metadata" });
}
if (readmeText) {
  const readmeRestrictions = analyzeReadmeRestrictions(readmeText, model);
  if (readmeRestrictions.confirmedNc) {
    record("explicitUseRestrictions", "blocked", "readme_noncommercial_restriction",
      "Card or README cites noncommercial restriction (CC BY-NC / non-commercial)", { source: "README.md" });
  } else if (readmeRestrictions.otherVariantOnlyNc) {
    record("unresolvedEvidence", "blocked", "readme_other_variant_nc_mention",
      `README comparison table cites noncommercial terms for other model variants (not confirmed for ${model}); verify pinned license scope before continuing`,
      { source: "README.md", evidence: `Other table rows: ${[...new Set(readmeRestrictions.otherVariantNcRows)].join(", ")}` });
  }
  if (readmeRestrictions.restrictionLabels.length) {
    record("explicitUseRestrictions", "blocked", "readme_use_restriction",
      `Card or README states explicit use or deployment restrictions (${readmeRestrictions.restrictionLabels.join(", ")})`,
      { source: "README.md", evidence: readmeRestrictions.restrictionLabels.join(", ") });
  }
  if (UNKNOWN_DATASET_RE.test(readmeText)) {
    record("unclearTrainingTerms", "review", "unknown_training_dataset",
      "Training dataset is unknown or undocumented in README; verify dataset provenance and rights", { source: "README.md" });
  } else if (!detectedDatasets.length) {
    record("unclearTrainingTerms", "review", "undisclosed_training_data",
      "No training dataset disclosed in card metadata; verify training data provenance and rights", { source: "README.md" });
  }
  const unlistedDatasets = extractUnlistedReadmeDatasets(readmeText, detectedDatasets);
  if (unlistedDatasets.length) {
    record("unclearTrainingTerms", "review", "readme_unlisted_training_datasets",
      "README training data table names datasets absent from card metadata: " + unlistedDatasets.join(", "),
      { source: "README.md", evidence: unlistedDatasets.join(", ") });
  }
}

const asset = f => ({ file: f.rfilename, bytes: f.size ?? f.lfs?.size ?? null, ...(f.lfs?.sha256 && { sha256: f.lfs.sha256 }) });
const external = siblings.filter(f => /(?:\.onnx[_.-]data|\.data)(?:[_.-]\d+)?$/i.test(f.rfilename)).map(asset);
const graphs = siblings.filter(f => /\.onnx$/i.test(f.rfilename)).map(f => {
  const graph = asset(f);
  const tensors = external.filter(t => t.file.startsWith(graph.file) && /^[_.-]data(?:[_.-]\d+)?$/i.test(t.file.slice(graph.file.length)));
  const sizes = [graph, ...tensors].map(t => t.bytes);
  const graphBytes = sizes.every(n => Number.isSafeInteger(n) && n > 0) ? sizes.reduce((a, b) => a + b, 0) : null;
  if (/(?:^|[_.-])(?:arm64|aarch64|avx\w*|x86_64|neon)(?:[_.-]|$)/i.test(graph.file))
    record("unresolvedEvidence", "review", "arch_specific_graph", "Check target architecture and WASM parity for " + graph.file, { source: "siblings", evidence: graph.file });
  return { ...graph, tensors, graphBytes };
});
const support = siblings.filter(f => /(?:^|\/)(?:tokenizer(?:_config)?|vocab|(?:preprocessor_|processor_|generation_)?config|merges|special_tokens_map|added_tokens|sentencepiece(?:[.]bpe)?|spiece)[.]/i.test(f.rfilename)).map(asset);
const hasSafeWeights = graphs.length > 0 || siblingNames.some(f => /\.safetensors$/i.test(f));
const hasPickleWeights = siblingNames.some(f => /\.(pkl|pt|pth|ckpt|bin)$/i.test(f));
const hasRuntimeConfig = Boolean(data.library_name || cardData?.library || data.config?.model_type || data.config?.architectures?.length
  || siblingNames.some(f => /(?:^|\/)(?:[\w-]*_)?config\.json$/i.test(f)));
const hasTokenizerAsset = siblingNames.some(f => TOKENIZER_FILE_RE.test(f));

if (graphs.some(g => g.graphBytes > 25 * 1024 * 1024))
  record("unresolvedEvidence", "review", "large_graph_artifact", "Check asset hosting limit and measure device memory before choosing a graph", { source: "siblings" });
const largeSafeWeight = !graphs.length
  ? siblings.find(f => /\.safetensors$/i.test(f.rfilename) && (f.size ?? f.lfs?.size ?? 0) > 25 * 1024 * 1024)
  : null;
if (largeSafeWeight) {
  const bytes = largeSafeWeight.size ?? largeSafeWeight.lfs?.size;
  record("unresolvedEvidence", "review", "large_preconversion_weights",
    "Pre-conversion safetensors weights exceed 25 MB; check conversion target size and device memory",
    { source: "siblings", evidence: `${largeSafeWeight.rfilename} (${bytes} bytes)` });
}
if (external.length)
  record("unresolvedEvidence", "review", "external_tensors", "Inspect external tensor dependencies before estimating transfer", { source: "siblings" });
if (graphs.some(g => !Number.isSafeInteger(g.bytes) || g.bytes <= 0))
  record("unresolvedEvidence", "review", "missing_graph_sizes", "Verify missing graph sizes", { source: "siblings" });
if (hasPickleWeights)
  record("unresolvedEvidence", "review", "pickle_weights_present", "Possible pickle weights, use safe alternatives only", { source: "siblings" });
if (hasPickleWeights && !hasSafeWeights)
  record("missingFiles", "review", "missing_safe_weights", "No safe portable weight artifact (.onnx or .safetensors); repository provides pickle weights only", { source: "siblings" });
if (!graphs.length)
  record("missingFiles", "review", "missing_onnx_graph", "No ONNX graph, check conversion", { source: "siblings" });
if (TEXT_TASKS.has(task) && hasRuntimeConfig && !hasTokenizerAsset)
  record("missingFiles", "review", "missing_tokenizer_files", `Missing tokenizer or vocabulary files in repository for ${task} model`, { source: "siblings" });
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
