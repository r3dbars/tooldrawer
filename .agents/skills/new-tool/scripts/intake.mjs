// Inspect public metadata only. node intake.mjs <URL|owner/model> [--fixture metadata.json]
import { readFileSync, existsSync } from "node:fs";
import { parseArgs } from "node:util";

const { positionals, values } = parseArgs({ allowPositionals: true, options: {
  fixture: { type: "string" }, help: { type: "boolean" },
} });
if (values.help) {
  console.log("node intake.mjs <https://huggingface.co/owner/model[/tree/revision] | owner/model> [--fixture metadata.json]");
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
if (data.id !== model || !/^[a-f0-9]{40}$/.test(revision) || (ref?.length === 40 && ref !== revision)) blocked.push("Identity or revision mismatch");
if (data.private !== false || data.gated !== false || data.disabled) blocked.push("Public ungated access unconfirmed");
const labels = [license].flat().filter(Boolean).map(x => String(x).trim().toLowerCase());
const {license_name, license_link, base_model, datasets} = cardData ?? {};
const terms = {license_name, license_link, base_model, datasets};
if ([...labels, license_name, license_link].some(x => /(?:^|[^a-z])nc(?:[^a-z]|$)|non[\s_-]?commercial/i.test(x ?? "")))
  blocked.push("Noncommercial restriction needs separate clearance");
const standard = ["mit", "apache-2.0", "bsd-3-clause", "bsd-2-clause", "cc0-1.0"];
if (labels.length !== 1 || !standard.includes(labels[0])) review.push("Missing, multiple or nonstandard licenses");
for (const label of labels) {
  if (/openmdw|rail|llama|gpl|cc-by-sa|geo-restricted/.test(label)) review.push("Inspect terms and obligations for " + label);
}
for (const [field,value] of Object.entries(terms)) if (value != null) review.push("Review " + field + " from the pinned card");
const notices = siblings.map(f => f.rfilename).filter(f => /(?:^|\/)(?:licen[cs]e|notice|copying|readme)(?:$|[._-])/i.test(f));
const asset = f => ({ file:f.rfilename, bytes:f.size ?? f.lfs?.size ?? null, ...(f.lfs?.sha256 && {sha256:f.lfs.sha256}) });
const external = siblings.filter(f => /(?:\.onnx[_.-]data|\.data)(?:[_.-]\d+)?$/i.test(f.rfilename)).map(asset);
const graphs = siblings.filter(f => /\.onnx$/i.test(f.rfilename)).map(f => {
  const graph = asset(f);
  const tensors = external.filter(t => t.file.startsWith(graph.file) && /^[_.-]data(?:[_.-]\d+)?$/i.test(t.file.slice(graph.file.length)));
  const sizes = [graph,...tensors].map(t => t.bytes);
  const graphBytes = sizes.every(n => Number.isSafeInteger(n) && n > 0) ? sizes.reduce((a,b) => a+b,0) : null;
  if (/(?:^|[_.-])(?:arm64|aarch64|avx\w*|x86_64|neon)(?:[_.-]|$)/i.test(graph.file))
    review.push("Check target architecture and WASM parity for " + graph.file);
  return {...graph, tensors, graphBytes};
});
const support = siblings.filter(f => /(?:^|\/)(?:tokenizer(?:_config)?|vocab|(?:preprocessor_|processor_|generation_)?config|merges|special_tokens_map|added_tokens|sentencepiece(?:[.]bpe)?|spiece)[.]/i.test(f.rfilename)).map(asset);
if (graphs.some(g => g.graphBytes > 25*1024*1024)) review.push("Check asset hosting limit and measure device memory before choosing a graph");
if (external.length) review.push("Inspect external tensor dependencies before estimating transfer");
if (graphs.some(g => !Number.isSafeInteger(g.bytes) || g.bytes <= 0)) review.push("Verify missing graph sizes");
if (siblings.some(f => /\.(pkl|pt|pth|ckpt|bin)$/i.test(f.rfilename))) review.push("Possible pickle weights, use safe alternatives only");
if (!graphs.length) review.push("No ONNX graph, check conversion");
if (siblings.some(f => /\.py$/i.test(f.rfilename)) || data.config?.auto_map) review.push("Inspect custom code requirements");
if (!task) review.push("Infer task from model card");
const shrink = { model, revision, task: task ?? null, devices: ["desktop CPU", "phone CPU"], fixtures: [],
  status: existsSync(new URL("../../shrink-model/SKILL.md", import.meta.url)) ? "not run" : "pending" };
console.log(JSON.stringify({ model, revision, source: values.fixture ? "fixture" : url,
  card: "https://huggingface.co/" + model + "/tree/" + revision, license, terms, notices, graphs, external, support, blocked, review,
  status: blocked.length ? "blocked" : review.length ? "review" : "candidate", shrink }, null, 2));
if (blocked.length) process.exitCode = 2;
