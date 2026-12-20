// Inventory the browser app's shipped models. A shared model is measured once.
import { readFileSync } from "node:fs";
import { kittenRuntime } from "../../src/tools/kitten.js";
import { sources, sourceFiles } from "../../src/tools/visual-model.js";
import models from "../../src/tools/model-files.json" with { type: "json" };

const source = (name) => readFileSync(new URL("../../src/tools/" + name + ".js", import.meta.url), "utf8");
export function inventory() {
  const assets = [];
  const add = (group, url, sha, name = url.split("/").at(-1)) => assets.push({ group, name, url, sha });
  for (const [id, model] of Object.entries(models)) {
    for (const [name, file] of Object.entries(model.files)) {
      const group = id.startsWith("Kokoro")
        ? name === "onnx/model.onnx"
          ? "Kokoro FP32"
          : name.endsWith(".onnx")
            ? "Kokoro Q8"
            : "Kokoro voices and config"
        : { "trocr-small-handwritten": "handwriting", "opus-mt-es-en": "translate-subtitles",
            "pyannote-segmentation-3.0": "speaker-turns" }[id] ?? id;
      const path = file.sha256 + (name.endsWith(".gz") ? "/" + name : ".bin");
      add(group, "https://models.tooldrawer.app/v1/" + path, file.sha256, name);
    }
  }
  for (const newer of [false, true]) {
    for (const [url, sha] of kittenRuntime().kittenAssets(newer))
      add(newer ? "Kitten 0.8" : "Kitten 0.2", url, sha);
  }
  for (const id of Object.keys(sources)) for (const [url, sha] of sourceFiles(id)) add(id, url, sha);

  // Read the pinned model declarations without running a worker.
  const compact = source("compact-worker");
  const entries = compact.matchAll(/([\w-]+)"?:\s*\[\s*"([^"]+)",\s*"([0-9a-f]{40})",\s*"([^"]+)"/g);
  const mirrored = new Set(Object.values(models).map((m) => m.repo));
  for (const [, key, repo, revision, path] of entries) {
    if (mirrored.has(repo)) continue;
    // Upscale's fallback model is listed as "quick".
    const id = key === "quick" ? "upscale" : key;
    const root = "https://huggingface.co/" + repo + "/resolve/" + revision + "/";
    add(id, root + path);
    if (id === "fit-thread") add(id, root + path + "_data");
    if (!["upscale", "trace", "erase"].includes(id)) {
      add(id, root + "tokenizer.json");
      add(id, root + (id === "client-check" ? "config.json" : "tokenizer_config.json"));
    }
  }
  const workflows = source("workflow-models");
  const workflowKeys = { handwriting: "trocr-small-handwritten", "translate-subtitles": "opus-mt-es-en",
    "speaker-turns": "pyannote-segmentation-3.0" };
  for (const [id, repo] of [
    ["handwriting", "Xenova/trocr-small-handwritten"],
    ["translate-subtitles", "Xenova/opus-mt-es-en"],
    ["speaker-turns", "onnx-community/pyannote-segmentation-3.0"],
  ]) {
    const revision = workflows.split('"' + repo + '"')[1].match(/[a-f0-9]{40}/)[0];
    const files =
      id === "speaker-turns"
        ? ["onnx/model_quantized.onnx"]
        : [
            "onnx/encoder_model_quantized.onnx",
            "onnx/decoder_model_merged_quantized.onnx",
            "tokenizer.json",
            "tokenizer_config.json",
            "generation_config.json",
          ];
    if (id !== "translate-subtitles") files.push("preprocessor_config.json");
    for (const file of [...files, "config.json"]) {
      // Files on the mirror are already listed above.
      if (models[workflowKeys[id]]?.files[file]) continue;
      add(id, "https://huggingface.co/" + repo + "/resolve/" + revision + "/" + file);
    }
  }
  for (const [id, module] of [
    ["sticker", "sticker-face"],
    ["blur-faces", "workflow-images"],
    ["find-sound", "sound-labels"],
  ])
    add(
      id,
      source(module)
        .match(/https:\/\/[^"]+?\.(?:tflite|task)"/)[0]
        .slice(0, -1),
    );
  add("RNNoise bundle", source("sound").match(/https:\/\/[^"]+\/rnnoise\.js/)[0]);
  const runtime = source("kokoro-js/runtime");
  const path = runtime.match(/const LEXICON_PATH = "([^"]+)"/)[1];
  const digest = runtime.match(/integrity: "sha256-([^"]+)"/)[1];
  add("Kokoro dictionary", "https://cdn.jsdelivr.net" + path, Buffer.from(digest, "base64").toString("hex"));
  return assets;
}

// Conservative incremental estimate. Ignore files with unknown delivery,
// already encoded responses and changes that would increase transfer size.
export function savings(file) {
  if (file.encoding !== "identity" || file.name.endsWith(".gz")) return 0;
  return Math.max(0, file.bytes - file.gzip);
}
