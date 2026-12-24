import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { checkManifest } from "../../../../scripts/add-model.mjs";

export function registerOrigins({ file, graphs = [], id, camel, title, model, revision, insert, updates, todo, run }) {
  const text = readFileSync(file, "utf8");
  const pins = JSON.parse(text);
  assert.deepEqual(checkManifest(pins, { text }), []);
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
  const mb = Math.max(1, Math.round(assets.reduce((n,a) => n+a.bytes, 0) / 1e6));
  const src = "src/tools/" + id;
  const shared = "packages/tooldrawer/src/shared/" + id;
  const origins = camel + "Origins";
  const bucket = camel + "Bucket";
  const folder = id.toUpperCase().replaceAll("-", "_") + "_FOLDER";
  const create = (name, body) => {
    if (existsSync(name)) throw Error("Refusing to replace " + name);
    updates.set(name, body);
  };
  create(src + "/origins.json", text);
  create(src + "/core.js", `// ${todo}: share preprocessing and decoding between the CPU worker and CLI.\nexport {};\n`);
  create(src + "/worker.js", `// ${todo}: implement the CPU worker using assets.js and core.js.\nthrow Error("Model adapter pending.");\n`);
  create(src + "/assets.js", `import { fetchOriginAsset, listOriginAssets } from "../origin-assets.js";
import origins from "./origins.json" with { type: "json" };

export const assets = listOriginAssets(origins);
export const fetchAsset = ({ key, file }, signal, progress, note) =>
  fetchOriginAsset(origins, key, file, "td-${id}-v1", signal, progress, note);
`);
  for (const [from, to] of [["/origins.json", "-origins.json"], ["/core.js", "/core.js"]]) {
    if (existsSync(shared + to)) throw Error("Existing shared file " + shared + to);
    insert("scripts/sync-cli-shared.mjs", "export const SHARED_FILES = Object.freeze([\n",
      `  ["${src + from}", "${shared + to}"],\n`, true);
  }
  insert("scripts/model-labels.mjs", '  "src/tools/remove-music/origins.json",', `  "${src}/origins.json",\n`);
  const runtime = "scripts/edit-video-runtime.mjs";
  insert(runtime, '"music-worker.js",', `"${id}-worker.js", `);
  insert(runtime, "  for (const name of ORT_FILES) files[name]", `  files["${id}-worker.js"] = await bundleWorker(path.join(ROOT, "${src}/worker.js"));\n`);
  const storage = "src/tools/model-storage.js";
  insert(storage, "export const downloadMB = {\n", `  "${id}": ${mb},\n`, true);
  insert(storage, "const onFirstUse = new Set([", `"${id}", `, true);
  insert(storage, "export const ownedBuckets =", `export const ${bucket} = "td-${id}-v1";\n`);
  insert(storage, "export const ownedBuckets = [", `${bucket}, `, true);
  const note = "src/ui/model-note.js";
  insert(note, 'import { automatic,', ` ${bucket},`, true);
  insert(note, '      : bucket === musicBucket', `      : bucket === ${bucket} ? import("../tools/${id}/assets.js").then(m => m.assets)\n`);
  insert(note, '  if (model === models["remove-music"])', `  if (model === models["${id}"]) return storedVideo(${bucket}, remove);\n`);
  for (const module of ["assets", "prepare", "model-identity"])
    insert("core/" + module + ".mjs", "import removeMusicOrigins from", `import ${origins} from "../shared/${id}-origins.json" with { type: "json" };\n`);
  insert("core/model-identity.mjs", "const nativeOriginModels = { ", `...${origins}, `, true);
  insert("core/assets.mjs", "export const REMOVE_MUSIC_FOLDER", `export const ${folder} = "${id}";\n`);
  insert("core/assets.mjs", "const [files, reframe,", ` ${camel}Files,`, true);
  insert("core/assets.mjs", "    filesIn(join(cacheDir, FIND_MOMENTS_FOLDER)", `    filesIn(join(cacheDir, ${folder}), [${origins}], options),\n`);
  insert("core/assets.mjs", "    ...prefix(FIND_MOMENTS_FOLDER,", `    ...prefix(${folder}, ${camel}Files),\n`);
  insert("core/prepare.mjs", "  FIND_MOMENTS_FOLDER,", `  ${folder},\n`);
  insert("core/prepare.mjs", "const ORIGIN_PREPARE_TARGETS = {\n", `  "${id}": [${folder}, "${title}", ${origins}],\n`, true);
  insert("core/prepare.mjs", "const ALL_PREPARE_TOOLS = [\n", `  "${id}",\n`, true);
  return { size: mb + " MB", loader: `import origins from "../shared/${id}-origins.json" with { type: "json" };
import { expandOriginModels, fetchOriginModel } from "../core/origin-assets.mjs";

export async function loadAssets(options) {
  const assets = new Map();
  for (const model of expandOriginModels(origins)) {
    assets.set(model.name, await fetchOriginModel("${id}", "${title}", model, options));
  }
  return assets;
}
` };
}
