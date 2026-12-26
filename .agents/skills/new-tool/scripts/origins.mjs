import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { checkManifest } from "../../../../scripts/add-model.mjs";
import { manifestWireBytes } from "../../../../src/tools/delivery-policy.js";

export function originEdits({ id, camel, title, mb }) {
  const src = "src/tools/" + id;
  const shared = "packages/tooldrawer/src/shared/" + id;
  const origins = camel + "Origins";
  const bucket = camel + "Bucket";
  const folder = id.toUpperCase().replaceAll("-", "_") + "_FOLDER";
  const edits = [];
  const add = (name, anchor, code, after = false) => edits.push({ name, anchor, code, after });
  for (const [from, to] of [["/origins.json", "-origins.json"], ["/core.js", "/core.js"]]) {
    add("scripts/sync-cli-shared.mjs", "export const SHARED_FILES = Object.freeze([\n",
      `  ["${src + from}", "${shared + to}"],\n`, true);
  }
  // The pull request and push filters both list what the package copies.
  edits.push({ name: ".github/workflows/local-package.yml", anchor: '      - "scripts/edit-video-runtime.mjs"\n', times: 2,
    code: `      - "${src}/**"\n      - "${src}/origins.json"\n      - "${src}/core.js"\n` });
  // The tests that say how each tool's files arrive, and that they wait for a chosen file.
  add("tests/loopback-model-delivery.test.mjs", "    };\n    const liveIds = TOOLS_CATALOG", `      "${id}": ["origin-assets.js", "cli/origin-assets.mjs"],\n`);
  add("tests/model-download.test.mjs", "const ON_FIRST_USE = [", `"${id}", `, true);
  add("scripts/model-labels.mjs", '  "src/tools/remove-music/origins.json",', `  "${src}/origins.json",\n`);
  const runtime = "scripts/edit-video-runtime.mjs";
  add(runtime, '"music-worker.js",', `"${id}-worker.js", `);
  add(runtime, "  for (const name of ORT_FILES) files[name]", `  files["${id}-worker.js"] = await bundleWorker(path.join(ROOT, "${src}/worker.js"));\n`);
  const storage = "src/tools/model-storage.js";
  add(storage, "export const downloadMB = {\n", `  "${id}": ${mb},\n`, true);
  add(storage, "const onFirstUse = new Set([", `"${id}", `, true);
  add(storage, "export const ownedBuckets =", `export const ${bucket} = "td-${id}-v1";\n`);
  add(storage, "export const ownedBuckets = [", `${bucket}, `, true);
  const note = "src/ui/model-note.js";
  add(note, 'import { automatic,', ` ${bucket},`, true);
  add(note, '      : bucket === musicBucket', `      : bucket === ${bucket} ? import("../tools/${id}/assets.js").then(m => m.assets)\n`);
  add(note, '  if (model === models["remove-music"])', `  if (model === models["${id}"]) return storedVideo(${bucket}, remove);\n`);
  for (const module of ["assets", "prepare", "model-identity"])
    add("core/" + module + ".mjs", "import removeMusicOrigins from", `import ${origins} from "../shared/${id}-origins.json" with { type: "json" };\n`);
  add("core/model-identity.mjs", "const nativeOriginModels = { ", `...${origins}, `, true);
  add("core/assets.mjs", "export const REMOVE_MUSIC_FOLDER", `export const ${folder} = "${id}";\n`);
  add("core/assets.mjs", "const [files, reframe,", ` ${camel}Files,`, true);
  add("core/assets.mjs", "    filesIn(join(cacheDir, FIND_MOMENTS_FOLDER)", `    filesIn(join(cacheDir, ${folder}), [${origins}], options),\n`);
  add("core/assets.mjs", "    ...prefix(FIND_MOMENTS_FOLDER,", `    ...prefix(${folder}, ${camel}Files),\n`);
  add("core/prepare.mjs", "  FIND_MOMENTS_FOLDER,", `  ${folder},\n`);
  add("core/prepare.mjs", "const ORIGIN_PREPARE_TARGETS = {\n", `  "${id}": [${folder}, "${title}", ${origins}],\n`, true);
  add("core/prepare.mjs", "const ALL_PREPARE_TOOLS = [\n", `  "${id}",\n`, true);
  return edits;
}

export function originFiles({ id, todo, originsText = null }) {
  const src = "src/tools/" + id;
  const shared = "packages/tooldrawer/src/shared/" + id;
  const core = `// ${todo}: share preprocessing and decoding between the CPU worker and CLI.\nexport {};\n`;
  const files = {
    [src + "/core.js"]: core,
    [src + "/worker.js"]: `// ${todo}: implement the CPU worker using assets.js and core.js.
// videoWorker() loads this bundle from a blob wrapper, so resolve sibling runtime files
// against import.meta.url (never self.location.href, which is a blob: URL in Chromium).
const RUNTIME_BASE = new URL("./", import.meta.url).href;
void RUNTIME_BASE;
throw Error("Model adapter pending.");
`,
    [src + "/assets.js"]: `import { fetchOriginAsset, listOriginAssets } from "../origin-assets.js";
import origins from "./origins.json" with { type: "json" };

export const assets = listOriginAssets(origins);
// Pass { allowDownload: true, signal, progress, note } only for an authorized job.
export const fetchAsset = ({ key, file }, options) =>
  fetchOriginAsset(origins, key, file, "td-${id}-v1", options);
`,
    [shared + "/core.js"]: core,
  };
  if (originsText !== null) {
    files[src + "/origins.json"] = originsText;
    files[shared + "-origins.json"] = originsText;
  }
  return files;
}

export function originLoader({ id, title }) {
  return `import origins from "../shared/${id}-origins.json" with { type: "json" };
import { expandOriginModels, fetchOriginModel } from "../core/origin-assets.mjs";

export async function loadAssets(options) {
  const assets = new Map();
  const models = expandOriginModels(origins);
  const counts = new Map();
  for (const model of models) counts.set(model.file, (counts.get(model.file) ?? 0) + 1);
  for (const model of models) {
    const key = counts.get(model.file) === 1 ? model.file : model.name;
    assets.set(key, await fetchOriginModel("${id}", "${title}", model, options));
  }
  return assets;
}
`;
}

// Read and check a pin manifest once, with the download size people will see.
export function readOrigins(file) {
  const text = readFileSync(file, "utf8");
  const pins = JSON.parse(text);
  assert.deepEqual(checkManifest(pins, { text }), []);
  const mb = Math.max(1, Math.round(manifestWireBytes(pins, { mirrored: false }) / 1e6));
  return { text, pins, mb, size: mb + " MB" };
}

export function registerOrigins({ origins: { text, pins, mb, size }, graphs = [], id, camel, title, model, revision, insert, creates, todo, run, cwd = process.cwd() }) {
  const assets = [];
  for (const [key, pin] of Object.entries(pins)) {
    assert(/^[\w.-]+$/.test(key) && !Object.hasOwn(Object.prototype, key));
    assert.equal(pin.repo ?? "onnx-community/" + key, model);
    assert.equal(pin.revision, revision);
    for (const [name, entry] of Object.entries(pin.files)) {
      assert(name.split("/").every(part => /^[\w.-]+$/.test(part) && ![".", ".."].includes(part)));
      assets.push({ name, ...entry });
    }
  }
  assert(assets.length && (!run || assets.some(a => a.sha256 === run.modelSha256)), "Missing CPU pin");
  for (const graph of graphs) {
    if (!assets.some(a => a.name === graph.file)) continue;
    for (const part of [graph, ...(graph.tensors ?? [])]) {
      const asset = assets.find(a => a.name === part.file);
      assert(asset && (!part.sha256 || asset.sha256 === part.sha256), "Missing or mismatched pin: " + part.file);
    }
  }
  const files = originFiles({ id, todo, originsText: text });
  for (const [rel, body] of Object.entries(files)) {
    if (existsSync(join(cwd, rel))) throw Error("Refusing to replace " + rel);
    creates.set(rel, body);
  }
  for (const edit of originEdits({ id, camel, title, mb })) {
    insert(edit);
  }
  return { size, mb, loader: originLoader({ id, title }) };
}
