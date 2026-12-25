// Offline review guards that prevent stub inference and scripted corrections
// from being credited as real model proof in new-tool final review.
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { inflateSync } from "node:zlib";

export const normalizeText = (s) =>
  String(s ?? "").trim().toLowerCase().replace(/[.?!]+$/, "").replace(/\s+/g, " ");

export const STUB_INFERENCE_TEXT_RE =
  /\b(?:(?:stub(?:bed)?|mock(?:ed)?|fake|dummy|placeholder|synthetic)\s+(?:inference|adapter|model|worker|engine|runner|weights|execution|outputs?|results?)|simulated\s+(?:inference|adapter|panel\s+adapter|model|cpu|worker|engine|runner|weights|execution|outputs?)|without\s+(?:loading|running)\s+(?:the\s+)?(?:real\s+)?(?:model|weights|inference)|no\s+(?:real\s+)?model\s+(?:was\s+)?(?:loaded|executed|run|invoked)|hardcoded\s+(?:outputs?|results?|inference|predictions?|labels?|responses?|bytes)|rule[- ]based\s+(?:stub|adapter|inference|fallback))\b/i;

export const SCRIPTED_CORRECTION_TEXT_RE =
  /\b(?:scripted\s+(?:correction|edit|fix|override|patch|replacement|rewrite|save)|programmatic(?:ally)?\s+(?:correct(?:ed|ion)?|edit(?:ed)?|patch(?:ed)?|overwr(?:ite|ote)|replac(?:ed|ement)|mutat(?:ed|ion)|modif(?:ied|y))|automated\s+(?:correction|edit|fix|patch|override)|auto[- ]?correct(?:ed|ion)\s+(?:by|via|with)\s+(?:a\s+)?(?:script|playwright|puppeteer|test|harness)|(?:playwright|puppeteer)\s+(?:edit|correction|fix|fill|evaluate|script|patch(?:ed)?|replac(?:ed)?|overwr(?:ote|ite))|page\.evaluate\s*\(|headless\s+(?:edit|correction|script)|dom\s+(?:mutation|injection|override|patch)\b|(?:corrected|edited|patched|fixed|replaced|overwritten)\s+(?:by|via|in|with)\s+(?:a\s+)?(?:test\s+)?script\b|copied\s+(?:expected|reference|corrected|target)\s+(?:bytes|files?|outputs?|fixtures?)|overwr(?:ote|ite)\s+(?:the\s+)?(?:saved|exported|output)\s+file|canned\s+(?:correction|edit|output)|pre[- ]?written\s+(?:correction|edit))\b/i;

export const CORRECTION_AS_MODEL_PROOF_RE =
  /\b(?:(?:planted\s+(?:mistake|error|typo|edit)|corrected\s+(?:file|output|export)|edited\s+(?:file|output|export)|manual(?:ly)?\s+(?:corrected|edited))[\s\S]{0,40}\b(?:proves?|confirms?|shows?|demonstrates?|establishes?|passes?|satisfies?|counts?\s+toward)\s+(?:real\s+)?(?:model|inference|accuracy|quality)|(?:after|using|with)\s+(?:a\s+)?(?:manual|scripted|planted)\s+(?:correction|edit|fix)[\s\S]{0,40}\b(?:matches?|passed?|proves?)\s+(?:the\s+)?(?:expected|reference|model))\b/i;

const PROVENANCE_BAD_VALUE_RE =
  /\b(?:script(?:ed)?|automat(?:ed|ion)|programmatic(?:ally)?|playwright|puppeteer|headless|simulat(?:ed|ion)|mock(?:ed)?|stub(?:bed)?|fake|dummy|placeholder|synthetic|hardcoded|eval(?:uate)?|dom[-_ ]?inject(?:ed|ion)?|file[-_ ]?copy|canned|noop|no[-_ ]?op|rule[-_ ]?based|lookup)\b/i;

const AUDIT_BAD_VALUE_RE =
  /\b(?:stub(?:bed)?|mock(?:ed)?|fake|dummy|fabricated|script(?:ed)?|canned|placeholder)\b/i;

const STUB_CODE_RE =
  /\b(?:Model\s+adapter\s+pending|Placeholder\s+result\s+for|Simulated\s+(?:panel\s+)?adapter|(?:stub|mock|fake|dummy|simulated|placeholder)\s+(?:inference|adapter|model|worker|engine|runner))\b/i;

const TRIAL_ENV_LEAK_RE = /\bTD_TRIAL_(?:EXPECTED|EXPORT|INPUT|MODEL_OFF)\b/;

const LOCAL_MODEL_LOAD_RE =
  /\b(?:fetchOriginModel|loadAssets|fetchAsset|readOriginPins|expandOriginModels|prepareOriginModels|PREPARE_TARGETS|loadChrome|browserIndex|bundledRnnoise|loadDenoiser|from_pretrained|fromPretrained)\b|origins\.json|model-files\.json/;

const LOCAL_RUNTIME_RE =
  /onnxruntime-(?:node|web)|\b(?:InferenceSession|WebAssembly|loadDenoiser|loadChrome|browserIndex|Rnnoise|pipeline)\b|@huggingface\/transformers|\bort\.(?:Tensor|env|InferenceSession)\b/;

const BROWSER_MODEL_RE =
  /\b(?:fetchAsset|fetchOriginAsset|fetchModel|fetch[A-Z]\w*Asset|videoWorker|workerLoad|enlargePhoto|cutoutOnGpu|from_pretrained|fromPretrained|InferenceSession|WebAssembly)\b|new\s+Worker\s*\(|origins\.json|model-files\.json|from\s+["']\.\/inference\.js["']|onnxruntime-web/;

const WORKER_RUNTIME_RE =
  /\b(?:InferenceSession|WebAssembly|pipeline|fetchAsset|fetchOriginAsset|fetch[A-Z]\w*Asset)\b|\bort\.(?:Tensor|env|InferenceSession)\b|ort\.wasm|onnxruntime-web|@huggingface\/transformers/;

const SPEC_DIRECT_COPY_RE =
  /\b(?:copyFile(?:Sync)?|cpSync|rename(?:Sync)?|link(?:Sync)?)\s*\([^)]*TD_TRIAL_EXPECTED|\bwriteFile(?:Sync)?\s*\([^,]*TD_TRIAL_EXPORT[^,]*,\s*(?:expected\b|(?:await\s+)?readFile(?:Sync)?\s*\([^)]*TD_TRIAL_EXPECTED|["'`]|Buffer\.from\s*\(\s*["'`])/s;

const SPEC_EXPORT_RE = /\bTD_TRIAL_EXPORT\b/;

const SPEC_DOWNLOAD_RE = /\bdownload\s*\(|waitForEvent\s*\(\s*["']download["']\s*\)/;

const SPEC_MOCK_INFERENCE_RE =
  /\baddInitScript\s*\([\s\S]{0,400}\b(?:Worker|InferenceSession|ort|WebAssembly)\b|\b(?:page|context)\.route\s*\([\s\S]{0,200}(?:worker|onnx|model|ort|wasm)[\s\S]{0,200}\bfulfill\s*\(|\b(?:page|locator)\.evaluate\s*\([\s\S]{0,300}\b(?:TD_TRIAL_EXPECTED|expected)\b/i;

export function stripJsComments(source) {
  let out = "";
  let i = 0;
  const n = source.length;
  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === "'" || ch === '"' || ch === "`") {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < n) {
        const c = source[i];
        out += c;
        i += 1;
        if (c === "\\" && i < n) {
          out += source[i];
          i += 1;
          continue;
        }
        if (c === quote) break;
      }
      continue;
    }
    if (ch === "/" && next === "/" && source[i - 1] !== "\\") {
      i += 2;
      while (i < n && source[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*" && source[i - 1] !== "\\") {
      i += 2;
      while (i < n && !(source[i] === "*" && source[i + 1] === "/")) i += 1;
      i += 2;
      out += " ";
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

export function checkWorkflowProvenance(flow) {
  const badFlags = [
    "scripted", "automated", "simulated", "synthetic", "mock", "stub", "fake",
    "programmatic", "headless", "headlessEdit",
  ];
  for (const flag of badFlags) {
    if (flow[flag]) return `Workflow ${flag} correction cannot pass final review`;
  }
  const creditFlags = ["countsTowardModelQuality", "modelProof", "modelQualityProof", "provesModel"];
  for (const flag of creditFlags) {
    if (flow[flag]) return "Planted or corrected workflow example cannot count toward model quality";
  }
  const fields = [
    "source", "origin", "method", "mode", "correctionMode", "correctionSource",
    "driver", "runner", "actor", "editMode", "editSource", "captureMode",
  ];
  for (const field of fields) {
    if (typeof flow[field] === "string" && PROVENANCE_BAD_VALUE_RE.test(flow[field])) {
      return `Scripted or simulated workflow ${field} (${flow[field]}) cannot pass final review`;
    }
  }
  for (const field of ["mistakeSource", "imperfectSource"]) {
    if (typeof flow[field] === "string" && !/^(?:real(?:[-_ ]?miss)?|planted)$/i.test(flow[field].trim())) {
      if (PROVENANCE_BAD_VALUE_RE.test(flow[field])) {
        return `Scripted or simulated ${field} (${flow[field]}) cannot pass final review`;
      }
    }
  }
  for (const key of ["comparison", "correction", "reopened", "retryHint"]) {
    const text = flow[key];
    if (typeof text !== "string") continue;
    if (SCRIPTED_CORRECTION_TEXT_RE.test(text)) {
      return `Scripted correction in workflow.${key} cannot pass final review`;
    }
    if (STUB_INFERENCE_TEXT_RE.test(text)) {
      return `Stub or simulated inference in workflow.${key} cannot pass final review`;
    }
    if (CORRECTION_AS_MODEL_PROOF_RE.test(text)) {
      return `Corrected or planted workflow.${key} cannot be credited as model proof`;
    }
  }
  return null;
}

export function isPlantedWorkflow(flow) {
  if (!flow || typeof flow !== "object") return false;
  if (flow.planted === true) return true;
  const text = [flow.mistakeSource, flow.imperfectSource, flow.comparison, flow.correction]
    .filter((v) => typeof v === "string")
    .join(" ");
  return /\bplanted\b/i.test(text);
}

export function checkAuditProvenance(capture) {
  for (const [label, target] of [["audit", capture], ["audit.web", capture?.web], ["audit.panel", capture?.panel]]) {
    if (!target || typeof target !== "object") continue;
    for (const flag of ["stub", "mock", "fake", "fabricated", "scripted", "synthetic"]) {
      if (target[flag]) return `Fabricated or ${flag} ${label} capture cannot pass final review`;
    }
    for (const field of ["source", "origin", "mode", "method", "driver"]) {
      if (typeof target[field] === "string" && AUDIT_BAD_VALUE_RE.test(target[field])) {
        return `Fabricated or scripted ${label}.${field} (${target[field]}) cannot pass final review`;
      }
    }
  }
  return null;
}

function readVarint(fd, fileSize, pos) {
  let value = 0n;
  let shift = 0n;
  const buf = Buffer.allocUnsafe(1);
  for (let i = 0; i < 10; i++) {
    if (pos >= fileSize) return null;
    if (readSync(fd, buf, 0, 1, pos) !== 1) return null;
    const b = buf[0];
    pos += 1;
    value |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) return { value, pos };
    shift += 7n;
  }
  return null;
}

function validateOnnxFile(filePath, fileSize) {
  if (fileSize < 8) return "ONNX weight file is too small to be a valid ModelProto";
  const fd = openSync(filePath, "r");
  try {
    let pos = 0;
    let hasIrVersion = false;
    let hasGraph = false;
    let fields = 0;
    while (pos < fileSize) {
      if (++fields > 10_000) return "ONNX weight file has too many top-level protobuf fields";
      const tag = readVarint(fd, fileSize, pos);
      if (!tag) return "ONNX weight file is not valid protobuf (stub or corrupt weights)";
      pos = tag.pos;
      const fieldNum = Number(tag.value >> 3n);
      const wireType = Number(tag.value & 7n);
      if (fieldNum < 1 || fieldNum > 64) {
        return "ONNX weight file contains invalid ModelProto field tag (stub or corrupt weights)";
      }
      if (wireType === 0) {
        const val = readVarint(fd, fileSize, pos);
        if (!val) return "ONNX weight file has truncated varint";
        pos = val.pos;
        if (fieldNum === 1 && val.value >= 1n && val.value <= 30n) hasIrVersion = true;
      } else if (wireType === 1) {
        if (pos + 8 > fileSize) return "ONNX weight file has truncated 64-bit field";
        pos += 8;
      } else if (wireType === 2) {
        const len = readVarint(fd, fileSize, pos);
        if (!len || len.value < 0n || len.value > BigInt(fileSize - len.pos)) {
          return "ONNX weight file has truncated length-delimited field";
        }
        pos = len.pos + Number(len.value);
        if (fieldNum === 7 && len.value > 0n) hasGraph = true;
      } else if (wireType === 5) {
        if (pos + 4 > fileSize) return "ONNX weight file has truncated 32-bit field";
        pos += 4;
      } else {
        return "ONNX weight file is not valid protobuf wire format (stub or corrupt weights)";
      }
    }
    if (!hasIrVersion || !hasGraph) {
      return "ONNX weight file lacks ModelProto ir_version or graph (stub or corrupt weights)";
    }
    return null;
  } finally {
    closeSync(fd);
  }
}

export function verifyModelWeightFile(filePath, expectedBytes = null) {
  if (!filePath || !existsSync(filePath)) return "Missing model weight file";
  const stat = statSync(filePath);
  if (!stat.isFile() || stat.size <= 0) return "Model weight file is empty";
  if (Number.isSafeInteger(expectedBytes) && expectedBytes > 0 && stat.size !== expectedBytes) {
    return `Model weight file size (${stat.size}) does not match pinned intake size (${expectedBytes})`;
  }
  const ext = extname(filePath).toLowerCase();
  if (ext === ".onnx") return validateOnnxFile(filePath, stat.size);

  const headLen = Math.min(stat.size, 4096);
  const head = Buffer.allocUnsafe(headLen);
  const fd = openSync(filePath, "r");
  try {
    readSync(fd, head, 0, headLen, 0);
  } finally {
    closeSync(fd);
  }

  if (ext === ".wasm") {
    if (headLen < 8 || !head.subarray(0, 8).equals(Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]))) {
      return "WASM model file lacks valid WebAssembly magic header (stub or corrupt weights)";
    }
    return null;
  }
  if (ext === ".gguf") {
    if (headLen < 8 || head.subarray(0, 4).toString("ascii") !== "GGUF") {
      return "GGUF model file lacks valid GGUF magic header (stub or corrupt weights)";
    }
    return null;
  }
  if (ext === ".safetensors") {
    if (stat.size < 10) return "Safetensors file is too small";
    const headerLen = head.readBigUInt64LE(0);
    if (headerLen < 2n || headerLen > BigInt(stat.size - 8) || headerLen > 100_000_000n) {
      return "Safetensors file has invalid header length (stub or corrupt weights)";
    }
    const headerBuf = Buffer.allocUnsafe(Number(headerLen));
    const hfd = openSync(filePath, "r");
    try {
      readSync(hfd, headerBuf, 0, headerBuf.length, 8);
    } finally {
      closeSync(hfd);
    }
    try {
      const parsed = JSON.parse(headerBuf.toString("utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !Object.keys(parsed).length) {
        return "Safetensors header is empty or invalid";
      }
    } catch {
      return "Safetensors header is not valid JSON (stub or corrupt weights)";
    }
    return null;
  }
  if (headLen >= 16 && head.every((b) => b === head[0])) {
    return "Model weight file contains constant fill bytes (stub weights)";
  }
  if (stat.size <= 4096 && /\b(?:stub|mock|fake|dummy|placeholder|synthetic)\b/i.test(head.toString("utf8"))) {
    return "Model weight file contains stub/placeholder text instead of model weights";
  }
  return null;
}

function listJsFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => /\.(?:m?js)$/.test(name))
    .map((name) => join(dir, name));
}

export function inspectCandidateCode(cwd, id) {
  const reasons = [];
  const panelPath = join(cwd, "src/tools", id + ".js");
  const panelDir = join(cwd, "src/tools", id);
  const workerPath = join(panelDir, "worker.js");
  const adapterPath = join(cwd, "packages/tooldrawer/src/tools", id + ".mjs");
  const specPath = join(cwd, "tests/qa", id + ".spec.mjs");

  const browserFiles = [
    ...(existsSync(panelPath) ? [panelPath] : []),
    ...listJsFiles(panelDir),
  ];
  const localToolsDir = join(cwd, "packages/tooldrawer/src/tools");
  const siblingAdapters = existsSync(localToolsDir)
    ? readdirSync(localToolsDir)
        .filter((name) => name.startsWith(id + "-") && name.endsWith(".mjs"))
        .map((name) => join(localToolsDir, name))
    : [];
  const localFiles = [
    ...(existsSync(adapterPath) ? [adapterPath] : []),
    ...siblingAdapters,
    ...listJsFiles(join(cwd, "packages/tooldrawer/src/shared", id)),
  ];

  if (!existsSync(panelPath)) reasons.push(`Missing browser panel src/tools/${id}.js`);
  if (!existsSync(adapterPath)) reasons.push(`Missing local adapter packages/tooldrawer/src/tools/${id}.mjs`);

  const readStripped = (filePath) => stripJsComments(readFileSync(filePath, "utf8"));

  let browserCode = "";
  let panelCode = "";
  for (const filePath of browserFiles) {
    const code = readStripped(filePath);
    if (filePath === panelPath) panelCode = code;
    browserCode += "\n" + code;
    if (STUB_CODE_RE.test(code)) reasons.push(`Stub or pending inference marker in ${filePath}`);
    if (TRIAL_ENV_LEAK_RE.test(code)) reasons.push(`Trial fixture env var referenced in implementation ${filePath}`);
  }

  let localCode = "";
  let adapterCode = "";
  for (const filePath of localFiles) {
    const code = readStripped(filePath);
    if (filePath === adapterPath) adapterCode = code;
    localCode += "\n" + code;
    if (STUB_CODE_RE.test(code)) reasons.push(`Stub or pending inference marker in ${filePath}`);
    if (TRIAL_ENV_LEAK_RE.test(code)) reasons.push(`Trial fixture env var referenced in implementation ${filePath}`);
  }

  const panelImportsOwnDir = new RegExp(`["']\\.\\/${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\/`).test(panelCode);
  if (panelCode && !BROWSER_MODEL_RE.test(panelCode) && !(panelImportsOwnDir && BROWSER_MODEL_RE.test(browserCode))) {
    reasons.push(`Browser tool src/tools/${id}.js does not load pinned model weights or invoke a worker/inference runtime`);
  }
  if (existsSync(workerPath)) {
    const workerCode = readStripped(workerPath);
    if (!WORKER_RUNTIME_RE.test(workerCode)) {
      reasons.push(`Browser worker src/tools/${id}/worker.js does not load model weights or invoke an inference runtime`);
    }
  }
  if (adapterCode) {
    const escapedId = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const adapterImportsHelper = new RegExp(`["'](?:\\.\\/${escapedId}-|\\.\\.\\/shared\\/${escapedId}\\/)`).test(adapterCode);
    const localScope = adapterImportsHelper ? localCode : adapterCode;
    if (!LOCAL_MODEL_LOAD_RE.test(localScope) || !LOCAL_RUNTIME_RE.test(localScope)) {
      reasons.push(`Local adapter packages/tooldrawer/src/tools/${id}.mjs does not load pinned model weights and invoke an inference runtime`);
    }
  }

  if (!existsSync(specPath)) {
    reasons.push(`Missing browser QA spec tests/qa/${id}.spec.mjs`);
  } else {
    const specCode = readStripped(specPath);
    if (STUB_CODE_RE.test(specCode)) reasons.push(`Stub or placeholder assertion in tests/qa/${id}.spec.mjs`);
    if (SPEC_DIRECT_COPY_RE.test(specCode)) reasons.push(`Browser QA spec tests/qa/${id}.spec.mjs writes expected or hardcoded bytes directly to TD_TRIAL_EXPORT`);
    if (!SPEC_EXPORT_RE.test(specCode)) reasons.push(`Browser QA spec tests/qa/${id}.spec.mjs does not write downloaded output to TD_TRIAL_EXPORT`);
    if (!SPEC_DOWNLOAD_RE.test(specCode)) reasons.push(`Browser QA spec tests/qa/${id}.spec.mjs does not capture a real browser download`);
    if (SPEC_MOCK_INFERENCE_RE.test(specCode)) reasons.push(`Browser QA spec tests/qa/${id}.spec.mjs mocks or scripts inference/output`);
  }

  return [...new Set(reasons)];
}

export function inspectCpuEvidence({ intake, rights, checks, run }) {
  const reasons = [];
  if (!run || typeof run !== "object") return ["Missing CPU qualification receipt"];

  for (const flag of ["stub", "mock", "simulated", "fake", "placeholder", "scripted", "syntheticInference", "bypassed", "dryRun"]) {
    if (run[flag]) reasons.push(`CPU receipt flags ${flag} inference`);
  }
  for (const flag of ["modelLoaded", "usedModel", "realInference"]) {
    if (run[flag] === false) reasons.push(`CPU receipt reports ${flag}: false`);
  }
  for (const field of ["runtime", "provider", "executionProvider", "engine", "adapter", "mode", "runner", "command", "notes"]) {
    if (typeof run[field] === "string" && PROVENANCE_BAD_VALUE_RE.test(run[field])) {
      reasons.push(`CPU receipt ${field} (${run[field]}) indicates stub or simulated inference`);
    }
  }

  const upstreamByName = new Map(
    [...(intake?.graphs ?? []), ...(intake?.external ?? []), ...(intake?.support ?? [])]
      .filter((entry) => entry && typeof entry.file === "string")
      .map((entry) => [entry.file, entry]),
  );

  let checkedModelFile = false;
  for (const pin of rights?.pins ?? []) {
    const upstream = pin?.name ? upstreamByName.get(pin.name) : null;
    const expectedBytes = Number.isSafeInteger(upstream?.bytes) && upstream.bytes > 0 ? upstream.bytes : null;
    const isGraph = (intake?.graphs ?? []).some((g) => g.file === pin?.name) || pin?.file === run.modelFile;
    if (isGraph || expectedBytes !== null) {
      const err = verifyModelWeightFile(pin.file, expectedBytes);
      if (err) reasons.push(`${pin.name || pin.file}: ${err}`);
      if (pin.file === run.modelFile) checkedModelFile = true;
    }
  }
  if (!checkedModelFile && run.modelFile) {
    const err = verifyModelWeightFile(run.modelFile, null);
    if (err) reasons.push(`CPU modelFile: ${err}`);
  }

  if (checks?.qualityEvidence && existsSync(checks.qualityEvidence)) {
    const notes = readFileSync(checks.qualityEvidence, "utf8");
    if (STUB_INFERENCE_TEXT_RE.test(notes)) {
      reasons.push("Quality notes report stub or simulated inference");
    }
    if (SCRIPTED_CORRECTION_TEXT_RE.test(notes)) {
      reasons.push("Quality notes report scripted correction");
    }
  }
  if (typeof checks?.gaps === "string") {
    if (STUB_INFERENCE_TEXT_RE.test(checks.gaps)) {
      reasons.push("checks.json gaps report stub or simulated inference");
    }
    if (SCRIPTED_CORRECTION_TEXT_RE.test(checks.gaps)) {
      reasons.push("checks.json gaps report scripted correction");
    }
  }
  return [...new Set(reasons)];
}

export function verifyModelProof({ id, cwd = process.cwd(), intake, rights, checks, run }) {
  const reasons = [
    ...inspectCandidateCode(cwd, id),
    ...inspectCpuEvidence({ intake, rights, checks, run }),
  ];
  return reasons.length ? { pass: false, reasons } : { pass: true };
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_CHANNELS = { 0: 1, 2: 3, 4: 2, 6: 4 };

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

export function decodePngRgba(filePath) {
  const buf = readFileSync(filePath);
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error("Require single 8-bit PNG");
  }
  let pos = 8;
  let ihdr = null;
  let trns = null;
  const idats = [];
  while (pos + 12 <= buf.length) {
    const length = buf.readUInt32BE(pos);
    const type = buf.toString("ascii", pos + 4, pos + 8);
    const dataStart = pos + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) throw new Error("Truncated PNG chunk");
    const data = buf.subarray(dataStart, dataEnd);
    pos = dataEnd + 4;
    if (type === "IHDR") {
      if (ihdr || length !== 13) throw new Error("Invalid PNG IHDR");
      const width = data.readUInt32BE(0);
      const height = data.readUInt32BE(4);
      const bitDepth = data[8];
      const colorType = data[9];
      const compression = data[10];
      const filter = data[11];
      const interlace = data[12];
      if (
        width < 1 ||
        height < 1 ||
        width * height > 16_777_216 ||
        bitDepth !== 8 ||
        !(colorType in PNG_CHANNELS) ||
        compression !== 0 ||
        filter !== 0 ||
        interlace !== 0
      ) {
        throw new Error("Require single 8-bit non-palette non-interlaced PNG");
      }
      ihdr = { width, height, colorType };
    } else if (type === "acTL") {
      throw new Error("Require single 8-bit PNG");
    } else if (type === "tRNS") {
      trns = data;
    } else if (type === "IDAT") {
      idats.push(data);
    } else if (type === "IEND") {
      break;
    }
  }
  if (!ihdr || !idats.length) throw new Error("Incomplete PNG image");
  const { width, height, colorType } = ihdr;
  const bpp = PNG_CHANNELS[colorType];
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idats));
  if (raw.length !== height * (1 + stride)) throw new Error("Corrupt PNG scanlines");

  const recon = Buffer.allocUnsafe(height * stride);
  for (let y = 0; y < height; y++) {
    const rowIn = y * (1 + stride);
    const rowOut = y * stride;
    const filterType = raw[rowIn];
    for (let x = 0; x < stride; x++) {
      const byte = raw[rowIn + 1 + x];
      const a = x >= bpp ? recon[rowOut + x - bpp] : 0;
      const b = y > 0 ? recon[rowOut - stride + x] : 0;
      const c = x >= bpp && y > 0 ? recon[rowOut - stride + x - bpp] : 0;
      let val;
      if (filterType === 0) val = byte;
      else if (filterType === 1) val = (byte + a) & 0xff;
      else if (filterType === 2) val = (byte + b) & 0xff;
      else if (filterType === 3) val = (byte + ((a + b) >> 1)) & 0xff;
      else if (filterType === 4) val = (byte + paethPredictor(a, b, c)) & 0xff;
      else throw new Error("Invalid PNG scanline filter");
      recon[rowOut + x] = val;
    }
  }

  if (colorType === 6) return { width, height, rgba: recon };
  const rgba = Buffer.allocUnsafe(width * height * 4);
  if (colorType === 2) {
    const hasTrns = trns && trns.length === 6;
    const tr = hasTrns ? trns.readUInt16BE(0) : -1;
    const tg = hasTrns ? trns.readUInt16BE(2) : -1;
    const tb = hasTrns ? trns.readUInt16BE(4) : -1;
    for (let i = 0, j = 0; i < recon.length; i += 3, j += 4) {
      const r = recon[i];
      const g = recon[i + 1];
      const b = recon[i + 2];
      rgba[j] = r;
      rgba[j + 1] = g;
      rgba[j + 2] = b;
      rgba[j + 3] = hasTrns && r === tr && g === tg && b === tb ? 0 : 255;
    }
  } else if (colorType === 0) {
    const hasTrns = trns && trns.length === 2;
    const tv = hasTrns ? trns.readUInt16BE(0) : -1;
    for (let i = 0, j = 0; i < recon.length; i += 1, j += 4) {
      const v = recon[i];
      rgba[j] = v;
      rgba[j + 1] = v;
      rgba[j + 2] = v;
      rgba[j + 3] = hasTrns && v === tv ? 0 : 255;
    }
  } else {
    for (let i = 0, j = 0; i < recon.length; i += 2, j += 4) {
      const v = recon[i];
      rgba[j] = v;
      rgba[j + 1] = v;
      rgba[j + 2] = v;
      rgba[j + 3] = recon[i + 1];
    }
  }
  return { width, height, rgba };
}

export function comparePngPixels(pathA, pathB) {
  const a = decodePngRgba(pathA);
  const b = decodePngRgba(pathB);
  if (a.width !== b.width || a.height !== b.height) {
    return { match: false, maxDiff: Infinity, meanDiff: Infinity, reason: "PNG dimension mismatch" };
  }
  let maxDiff = 0;
  let sumDiff = 0;
  for (let i = 0; i < a.rgba.length; i++) {
    const diff = Math.abs(a.rgba[i] - b.rgba[i]);
    if (diff > maxDiff) maxDiff = diff;
    sumDiff += diff;
  }
  const meanDiff = sumDiff / a.rgba.length;
  return { match: maxDiff <= 1 && meanDiff <= 0.25, maxDiff, meanDiff };
}
