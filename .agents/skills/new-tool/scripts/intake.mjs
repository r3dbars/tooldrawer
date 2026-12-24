// Inspect public metadata only. node intake.mjs <URL|owner/model> [--fixture metadata.json] [--readme README.md]
import { readFileSync, existsSync } from "node:fs";
import { parseArgs } from "node:util";

const { positionals, values } = parseArgs({ allowPositionals: true, options: {
  fixture: { type: "string" }, readme: { type: "string" }, help: { type: "boolean" },
} });
if (values.help) {
  console.log("node intake.mjs <https://huggingface.co/owner/model[/tree/revision] | owner/model> [--fixture metadata.json] [--readme README.md]");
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
const addUnique = (list, msg) => { if (!list.includes(msg)) list.push(msg); };

if (data.id !== model || !/^[a-f0-9]{40}$/.test(revision) || (ref?.length === 40 && ref !== revision)) addUnique(blocked, "Identity or revision mismatch");
if (data.private !== false || data.gated !== false || data.disabled) addUnique(blocked, "Public ungated access unconfirmed");

const labels = [license].flat().filter(Boolean).map(x => String(x).trim().toLowerCase());
const { license_name, license_link, base_model, datasets } = cardData ?? {};
const terms = { license_name, license_link, base_model, datasets };
const NC_LICENSE_RE = /(?:^|[^a-z])nc(?:[^a-z]|$)|non[\s_-]?commercial/i;
const NC_TEXT_RE = /\bcc[\s_-]?by[\s_-]?nc(?:[\s_-]?(?:sa|nd))?\b|\bnon[\s_-]?commercial\s+(?:only|use\s+only|purposes?\s+only|research|licen[cs]e)\b|\b(?:for|strictly|restricted\s+to)\s+non[\s_-]?commercial\b|\bnot\s+(?:for|permitted\s+for)\s+commercial\b/i;
const NC_DATASET_RE = /\bcubicasa(?:5k)?\b/i;
const UNKNOWN_DATASET_RE = /\bunknown\s+dataset\b|\bfine[\s-]?tuned\s+on\s+(?:an?\s+)?unknown\b|\btraining\s+(?:and\s+evaluation\s+)?data\b[\s\S]{0,80}\b(?:more\s+information\s+needed|tbd|todo|unknown|n\/a)\b/i;

if ([...labels, license_name, license_link].some(x => NC_LICENSE_RE.test(x ?? "")))
  addUnique(blocked, "Noncommercial restriction needs separate clearance");
const standard = ["mit", "apache-2.0", "bsd-3-clause", "bsd-2-clause", "cc0-1.0"];
if (labels.length !== 1 || !standard.includes(labels[0])) addUnique(review, "Missing, multiple or nonstandard licenses");
for (const label of labels) {
  if (/openmdw|rail|llama|gpl|cc-by-sa|geo-restricted/.test(label)) addUnique(review, "Inspect terms and obligations for " + label);
}
for (const [field, value] of Object.entries(terms)) if (value != null) addUnique(review, "Review " + field + " from the pinned card");

const allTags = [...(Array.isArray(data.tags) ? data.tags : []), ...(Array.isArray(cardData?.tags) ? cardData.tags : [])]
  .filter(x => typeof x === "string").map(x => x.trim());
const cardDatasetList = [datasets].flat().filter(Boolean).map(x => String(x).trim());
const detectedSet = new Set(cardDatasetList);
for (const tag of allTags) {
  if (/^dataset:/i.test(tag)) detectedSet.add(tag.slice("dataset:".length).trim());
  if (/^license:/i.test(tag) && NC_LICENSE_RE.test(tag.slice("license:".length)))
    addUnique(blocked, "Noncommercial restriction in card tags needs separate clearance");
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
if (extraDatasets.length) addUnique(review, "Review training dataset rights from card metadata: " + extraDatasets.join(", "));

const notices = siblings.map(f => f.rfilename).filter(f => /(?:^|\/)(?:licen[cs]e|notice|copying|readme)(?:$|[._-])/i.test(f));
const licenseFiles = siblings.map(f => f.rfilename).filter(f => /(?:^|\/)(?:licen[cs]e|copying)(?:$|[._-])/i.test(f));
if (!licenseFiles.length) addUnique(review, "Missing standalone LICENSE file in repository; verify and pin upstream license text");

const readmeFile = siblings.map(f => f.rfilename).find(f => /^readme(?:\.[^/]+)?$/i.test(f))
  ?? siblings.map(f => f.rfilename).find(f => /(?:^|\/)readme(?:\.[^/]+)?$/i.test(f))
  ?? null;

async function loadReadme() {
  if (values.readme) return { text: readFileSync(values.readme, "utf8"), checked: true };
  if (typeof data.readme === "string") return { text: data.readme, checked: true };
  if (typeof data.cardText === "string") return { text: data.cardText, checked: true };
  if (values.fixture) return { text: null, checked: false };
  if (!readmeFile || !/^[a-f0-9]{40}$/.test(revision)) return { text: null, checked: false };
  const rawUrl = `https://huggingface.co/${model}/raw/${revision}/${readmeFile.split("/").map(encodeURIComponent).join("/")}`;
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

const { text: readmeText, checked: readmeChecked } = await loadReadme();
if (readmeFile && !readmeChecked) {
  addUnique(review, "Inspect pinned README.md for training data and license restrictions");
}
const metadataSignals = [...allTags, ...detectedDatasets].join(" ");
if (NC_DATASET_RE.test(metadataSignals) || (readmeText && NC_DATASET_RE.test(readmeText))) {
  addUnique(blocked, "Training dataset carries noncommercial restriction (CubiCasa5K / CC BY-NC 4.0)");
}
if (readmeText && NC_TEXT_RE.test(readmeText)) {
  addUnique(blocked, "Card or README cites noncommercial restriction (CC BY-NC / non-commercial)");
}
if (readmeText && UNKNOWN_DATASET_RE.test(readmeText)) {
  addUnique(review, "Training dataset is unknown or undocumented in README; verify dataset provenance and rights");
}

const asset = f => ({ file: f.rfilename, bytes: f.size ?? f.lfs?.size ?? null, ...(f.lfs?.sha256 && { sha256: f.lfs.sha256 }) });
const external = siblings.filter(f => /(?:\.onnx[_.-]data|\.data)(?:[_.-]\d+)?$/i.test(f.rfilename)).map(asset);
const graphs = siblings.filter(f => /\.onnx$/i.test(f.rfilename)).map(f => {
  const graph = asset(f);
  const tensors = external.filter(t => t.file.startsWith(graph.file) && /^[_.-]data(?:[_.-]\d+)?$/i.test(t.file.slice(graph.file.length)));
  const sizes = [graph, ...tensors].map(t => t.bytes);
  const graphBytes = sizes.every(n => Number.isSafeInteger(n) && n > 0) ? sizes.reduce((a, b) => a + b, 0) : null;
  if (/(?:^|[_.-])(?:arm64|aarch64|avx\w*|x86_64|neon)(?:[_.-]|$)/i.test(graph.file))
    addUnique(review, "Check target architecture and WASM parity for " + graph.file);
  return { ...graph, tensors, graphBytes };
});
const support = siblings.filter(f => /(?:^|\/)(?:tokenizer(?:_config)?|vocab|(?:preprocessor_|processor_|generation_)?config|merges|special_tokens_map|added_tokens|sentencepiece(?:[.]bpe)?|spiece)[.]/i.test(f.rfilename)).map(asset);
if (graphs.some(g => g.graphBytes > 25 * 1024 * 1024)) addUnique(review, "Check asset hosting limit and measure device memory before choosing a graph");
if (external.length) addUnique(review, "Inspect external tensor dependencies before estimating transfer");
if (graphs.some(g => !Number.isSafeInteger(g.bytes) || g.bytes <= 0)) addUnique(review, "Verify missing graph sizes");
if (siblings.some(f => /\.(pkl|pt|pth|ckpt|bin)$/i.test(f.rfilename))) addUnique(review, "Possible pickle weights, use safe alternatives only");
if (!graphs.length) addUnique(review, "No ONNX graph, check conversion");
if (siblings.some(f => /\.py$/i.test(f.rfilename)) || data.config?.auto_map) addUnique(review, "Inspect custom code requirements");
if (!task) addUnique(review, "Infer task from model card");
const shrink = { model, revision, task: task ?? null, devices: ["desktop CPU", "phone CPU"], fixtures: [],
  status: existsSync(new URL("../../shrink-model/SKILL.md", import.meta.url)) ? "not run" : "pending" };
console.log(JSON.stringify({ model, revision, source: values.fixture ? "fixture" : url,
  card: "https://huggingface.co/" + model + "/tree/" + revision, license, terms, detectedDatasets, notices, licenseFiles, readmeChecked, graphs, external, support, blocked, review,
  status: blocked.length ? "blocked" : review.length ? "review" : "candidate", shrink }, null, 2));
if (blocked.length) process.exitCode = 2;
