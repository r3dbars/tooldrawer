// Inventory the browser app's shipped models. A shared model is measured once.
import { readFileSync } from "node:fs";
import { kittenRuntime } from "../../src/tools/kitten.js";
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
        : id === "rnnoise"
          ? "RNNoise bundle"
          : id;
      const path = file.sha256 + (name.endsWith(".gz") ? "/" + name : ".bin");
      add(group, "https://models.tooldrawer.app/v1/" + path, file.sha256, name);
    }
  }
  for (const newer of [false, true]) {
    for (const [url, sha] of kittenRuntime().kittenAssets(newer))
      add(newer ? "Kitten 0.8" : "Kitten 0.2", url, sha);
  }

  // Read the pinned model declaration without running a worker.
  const compact = source("compact-worker");
  const mirrored = new Set(Object.values(models).map((x) => x.repo));
  // upscale is on the mirror; its fallback model, listed as "quick", is not.
  for (const [, repo, revision, path] of compact.matchAll(/"([^"]+\/[^"]+)",\s*"([0-9a-f]{40})",\s*"([^"]+\.onnx)"/g)) {
    if (!mirrored.has(repo)) add("upscale", "https://huggingface.co/" + repo + "/resolve/" + revision + "/" + path);
  }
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
