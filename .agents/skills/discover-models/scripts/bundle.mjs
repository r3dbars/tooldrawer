// Estimate a local runtime bundle from public file listings. No artifact reads.
const MIB = 1024 * 1024;
// Keep the filename convention in sync with the new-tool metadata intake.
export const TENSOR_SUFFIX = /(?:\.onnx[_.-]data|\.data)(?:[_.-]\d+(?:-of-\d+)?)?$/i;

// The stage a graph plays in a multi-graph model, or null for a graph that may stand alone.
function graphRole(file) {
  const path = file.toLowerCase().replace(/\.onnx$/, "");
  if (/(?:^|\/)log[_-]?mel(?:[_.-]|$)/.test(path)) return "logmel";
  if (/(?:^|\/)(?:down)?beat[_-]/.test(path)) return "beat-tracker";
  if (/encoder/.test(path) && /decoder/.test(path) && !/vae|text|vision|audio/.test(path)) return null;
  const coder = /(?:(vision|audio|text|image|prompt|vae|speech|mask)[_-]?)?(encoder|decoder)/.exec(path);
  if (coder) return [coder[1], coder[2]].filter(Boolean).join("-");
  return /(?:^|[^a-z])(embed_tokens|audio_model|text_model|vision_model|unet|backbone|neck|head|vocoder|denoiser|joiner)(?:[^a-z]|$)/.exec(path)?.[1] ?? null;
}

// Name without folder or precision, so q4 and fp16 copies of one graph compare equal.
function graphStem(file) {
  return file.toLowerCase().split("/").pop().replace(/\.onnx$/, "")
    .split(/[_.-]+/).filter(x => !/^(?:fp?\d+s?|u?q?int\d+|q\d+\w*|w\d+\w*|bnb\d+|quantized|op(?:set)?\d+|\d+k|best)$/.test(x)).join("-");
}

function sumBytes(files) {
  let sum = 0;
  for (const f of files) {
    if (!Number.isSafeInteger(f.bytes) || f.bytes <= 0) return null;
    sum += f.bytes;
    if (!Number.isSafeInteger(sum)) return null;
  }
  return sum;
}

function incompleteShards(files) {
  const groups = new Map();
  for (const { file } of files) {
    const split = /^(.*)[_.-](\d+)-of-(\d+)(?:\.safetensors)?$/i.exec(file);
    if (!split) continue;
    const [, prefix, index, count] = split;
    const group = groups.get(prefix) ?? { count: Number(count), parts: new Set() };
    if (group.count !== Number(count) || Number(index) < 1 || Number(index) > group.count) return true;
    group.parts.add(Number(index));
    groups.set(prefix, group);
  }
  return [...groups.values()].some(g => g.parts.size !== g.count);
}

// Compute selected asset bytes. Incomplete listings never get an exact total.
export function inspectBytes({ hf = null, github = null }) {
  const notes = [];
  if (hf && Array.isArray(hf.siblings) && hf.siblings.length) {
    const asset = f => ({
      file: f.rfilename,
      bytes: f.size != null && f.lfs?.size != null && f.size !== f.lfs.size ? null : f.size ?? f.lfs?.size ?? null,
      sha256: f.sha256 ?? f.lfs?.sha256 ?? null,
    });
    const unique = new Map();
    const gaps = [];
    for (const f of hf.siblings) {
      const previous = unique.get(f.rfilename);
      if (previous && (asset(previous).bytes !== asset(f).bytes || asset(previous).sha256 !== asset(f).sha256)) {
        gaps.push("Resolve conflicting file metadata.");
      }
      unique.set(f.rfilename, f);
    }
    const listing = [...unique.values()];
    const active = listing.filter(f => !/^(?:experiments|legacy|archive|training|runs)\//i.test(f.rfilename));
    const files = active.some(f => /\.(?:onnx|safetensors|gguf|wasm|tflite|pt|pth|ckpt|bin)$/i.test(f.rfilename)) ? active : listing;
    if (files === listing && active.length !== listing.length) gaps.push("Verify that an archived artifact is still supported.");
    const external = files.filter(f => TENSOR_SUFFIX.test(f.rfilename)).map(asset);
    const onnxGraphs = files.filter(f => /\.onnx$/i.test(f.rfilename)).map(f => {
      const graph = asset(f);
      const name = graph.file.replace(/\.onnx$/i, ".onnx");
      const tensors = external.filter(t => t.file.replace(TENSOR_SUFFIX, ".onnx") === name);
      const graphBytes = incompleteShards(tensors) ? null : sumBytes([graph, ...tensors]);
      const archSpecific = /(?:^|[\/_.-])(?:arm64|aarch64|avx\w*|x86[_-]64|neon|cuda|tensorrt|qnn|coreml|directml|openvino|android|ios|windows|rtx|npu)(?:[\/_.-]|$)/i.test(graph.file);
      return { ...graph, tensors, graphBytes, archSpecific };
    });
    const support = files.filter(f =>
      /(?:^|\/)(?:tokenizer|vocab|(?:[\w-]+_)?config|merges|special_tokens_map|added_tokens|sentencepiece(?:[.]bpe)?|spiece|spm|inference|labels?|id2label|dict|source|target|vad)\.(?:json|txt|ya?ml|vocab|model|spm|csv)$/i.test(f.rfilename)
      || /\.mvn$|(?:^|\/)mel[_-]?filter(?:bank)?[\w.-]*\.bin$/i.test(f.rfilename)
    );
    if (files.some(f => /(?:^|\/)(?:adapter[_-](?:config|model)|lora)(?:[._-]|$)/i.test(f.rfilename))) {
      gaps.push("Check adapter dependencies and include the base model and its terms.");
    }
    function bundle(format, models, variantCount, { incomplete = false } = {}) {
      const sidecars = models.filter(m => /\.onnx$/i.test(m.file))
        .map(m => unique.get(m.file.replace(/\.onnx$/i, ".json"))).filter(Boolean);
      // A repository may ship several exports, each with its own config.
      // For repeated names prefer the nearest parent of each selected stage.
      const included = new Set(sidecars);
      for (const group of Map.groupBy(support, f => f.rfilename.split("/").at(-1)).values()) {
        if (group.length === 1) { included.add(group[0]); continue; }
        group.sort((a, b) => b.rfilename.length - a.rfilename.length);
        const matches = models.map(m => group.find(f => m.file.startsWith(f.rfilename.slice(0, f.rfilename.lastIndexOf("/") + 1))));
        if (matches.some(Boolean)) {
          for (const file of matches) if (file) included.add(file);
        } else {
          gaps.push("Identify which support files belong to this export.");
          for (const file of group) included.add(file);
        }
      }
      const metadata = [...included].map(asset);
      const supportBytes = sumBytes(metadata);
      if (supportBytes == null) gaps.push("Resolve missing or invalid support file sizes.");
      const selectedFiles = [...models, ...metadata];
      const modelBytes = incomplete ? null : sumBytes(models);
      const totalBytes = incomplete ? null : sumBytes(selectedFiles);
      if (totalBytes == null) gaps.push("Resolve missing or invalid bundle sizes.");
      const needsMirror = selectedFiles.some(f => f.bytes > 25 * MIB);
      if (needsMirror) {
        notes.push("Exceeds Cloudflare 25 MiB single-asset cap. Check mirrored delivery before trial.");
      }
      return {
        format, known: totalBytes != null, totalBytes, modelBytes, supportBytes, selectedFiles,
        gaps, variantCount, needsMirror, hasPickleOnly: format === "pickle-checkpoint", notes,
      };
    }

    // Group ONNX graphs by stem role (e.g., encoder + decoder vs single model variants).
    const portableGraphs = onnxGraphs.filter(g => !g.archSpecific && Number.isSafeInteger(g.graphBytes) && g.graphBytes > 0);
    const validGraphs = portableGraphs.length ? portableGraphs : onnxGraphs.filter(g => Number.isSafeInteger(g.graphBytes) && g.graphBytes > 0);

    if (validGraphs.length) {
      // Every stage of a multi-graph model has to load, so count the smallest copy of each one.
      const stages = new Map();
      for (const g of validGraphs) {
        const role = graphRole(g.file);
        if (role && !(stages.get(role)?.graphBytes <= g.graphBytes)) stages.set(role, g);
      }
      let selected = [];
      if (stages.size > 1) {
        selected = [...stages.values()];
        if (validGraphs.some(g => !graphRole(g.file))) gaps.push("Verify which graphs run together.");
        if (validGraphs.some(g => {
          const pick = stages.get(graphRole(g.file));
          return pick && graphStem(pick.file) !== graphStem(g.file);
        })) gaps.push("Check that the selected stage variants work together.");
        notes.push(`Multi-graph ONNX (${[...stages.keys()].join(" + ")}): counted the smallest portable copy of each stage.`);
      } else {
        // Select the smallest measured variant. Gaps below still block a brief.
        const sorted = [...validGraphs].sort((a, b) => a.graphBytes - b.graphBytes);
        selected = [sorted[0]];
        if (validGraphs.length > 1) notes.push(`Found ${validGraphs.length} ONNX graphs. Counted the smallest (${sorted[0].file}).`);
        const names = new Set(validGraphs.map(g => graphStem(g.file)));
        if (names.size > 1) {
          gaps.push("Verify which graphs run together.");
          notes.push(`Graph names differ beyond precision (${[...names].slice(0, 4).join(", ")}). If they are separate stages, the real download is larger. Check the card.`);
        }
      }
      if (selected.some(g => g.archSpecific) || onnxGraphs.some(g => graphRole(g.file) && !stages.has(graphRole(g.file)))) {
        gaps.push("Find a portable graph for every runtime stage.");
      }
      if (selected.some(g => /decoder[_.-](?:model[_.-])?with[_.-]past/i.test(g.file))) {
        gaps.push("Check whether the cached decoder also needs an initial decoder graph.");
      }
      if (onnxGraphs.some(g => g.graphBytes == null)) gaps.push("Resolve missing graph or tensor sizes.");
      if (external.some(t => !onnxGraphs.some(g => g.tensors.includes(t)))) gaps.push("Identify unassigned external tensors.");
      if (selected.some(g => g.tensors.length > 0)) {
        notes.push("Uses external tensor sidecar (.onnx_data); must pin graph and data together.");
      }
      return bundle("onnx", selected.flatMap(g => [{ file: g.file, bytes: g.bytes, sha256: g.sha256 }, ...g.tensors]), onnxGraphs.length);
    }

    if (onnxGraphs.length) {
      gaps.push("Resolve missing ONNX graph or tensor sizes.");
      return bundle("onnx", [], onnxGraphs.length, { incomplete: true });
    }
    // No ONNX graph: inspect safetensors / tflite / gguf / wasm / pickle weights.
    const safetensors = files.filter(f => /\.safetensors$/i.test(f.rfilename)).map(asset);
    const altRuntime = files.filter(f => /\.(?:tflite|wasm|gguf)$/i.test(f.rfilename)).map(asset);
    const pickle = files.filter(f => !support.includes(f) && /\.(?:pkl|pt|pth|ckpt|bin)$/i.test(f.rfilename)).map(asset);
    if (safetensors.length) {
      notes.push("No ONNX graph yet; counted safetensors weights + support files (conversion to ONNX required).");
      const incomplete = incompleteShards(safetensors);
      if (incomplete) gaps.push("Verify the missing safetensors shards.");
      return bundle("safetensors", safetensors, safetensors.length, { incomplete });
    }
    if (altRuntime.length) {
      const smallest = altRuntime.filter(f => sumBytes([f]) != null).sort((a, b) => a.bytes - b.bytes)[0] ?? altRuntime[0];
      notes.push(`Alternative edge format detected (${smallest.file}); check browser WASM/ONNX compatibility.`);
      return bundle(smallest.file.split(".").pop().toLowerCase(), [smallest], altRuntime.length);
    }
    if (pickle.length) {
      notes.push("Only pickle/PyTorch checkpoint files (.pt/.pth/.bin/.ckpt); unsafe to deserialize directly without safe export review.");
      return bundle("pickle-checkpoint", pickle, pickle.length);
    }
  }

  // Fallback: inspect GitHub release assets for ONNX/weights.
  if (github?.releaseAssets?.length) {
    const onnxAssets = github.releaseAssets.filter(a => /\.onnx(?:\.gz|\.zip)?$/i.test(a.name) && Number.isSafeInteger(a.bytes) && a.bytes > 0);
    if (onnxAssets.length) {
      const smallest = [...onnxAssets].sort((a, b) => a.bytes - b.bytes)[0];
      notes.push(`Measured from GitHub release asset ${smallest.name} (needs HF/content-addressed pin before shipping).`);
      return {
        format: "onnx-github-release",
        known: true,
        totalBytes: smallest.bytes,
        modelBytes: smallest.bytes,
        supportBytes: 0,
        selectedFiles: [{ file: smallest.name, bytes: smallest.bytes, sha256: null }],
        variantCount: onnxAssets.length,
        hasPickleOnly: false,
        notes,
      };
    }
  }

  notes.push("No weight files found in public API metadata (paper-only, code-only or weights hosted externally).");
  return {
    format: "none",
    known: false,
    totalBytes: null,
    modelBytes: null,
    supportBytes: 0,
    selectedFiles: [],
    variantCount: 0,
    hasPickleOnly: false,
    notes,
  };
}

export function classifyFeasibility({ bytes, license, hf = null, github = null }) {
  if (license.status === "blocked") {
    return { tier: "blocked", localViable: false, phoneRisk: "blocked", reason: license.blocked.join(" ") };
  }
  if (bytes.hasPickleOnly) {
    return { tier: "blocked-pickle", localViable: false, phoneRisk: "unknown",
      reason: "Possible pickle checkpoints without a safe export. Do not deserialize." };
  }
  if (!bytes.known && bytes.format !== "none") {
    return { tier: "bundle-review", localViable: true, phoneRisk: "unknown", reason: bytes.gaps?.join(" ") || "Resolve missing ONNX graph or tensor sizes." };
  }
  if (!bytes.known || bytes.format === "none") {
    const reason = hf
      ? "HF repo contains no ONNX, safetensors, tflite or wasm weights in public file metadata (custom or unsupported archive format)."
      : github
        ? "Code repo with no measurable ONNX/safetensors weights in metadata or latest release."
        : "Paper-only entry with no released weights linked.";
    return { tier: "unverified-no-weights", localViable: false, phoneRisk: "unknown", reason };
  }
  if (bytes.gaps?.length || bytes.format === "onnx-github-release") {
    return { tier: "bundle-review", localViable: true, phoneRisk: "unknown",
      reason: bytes.gaps?.join(" ") || "Release asset size alone cannot establish a complete portable bundle." };
  }
  const mb = bytes.totalBytes / MIB;
  const customCode = Boolean(hf?.config?.auto_map || (hf?.siblings ?? []).some(f => /\.py$/i.test(f.rfilename)));
  if (mb > 900) {
    return {
      tier: "pro-or-too-large",
      localViable: false,
      phoneRisk: "exceeds-jetsam",
      reason: `Estimated weights (${mb.toFixed(1)} MiB) exceed Free Local browser/device budget; candidate for Pro or major distillation only.`,
    };
  }
  if (bytes.format === "onnx" || bytes.format === "onnx-github-release") {
    if (mb <= 80) {
      return {
        tier: "size-fit-phone",
        localViable: true,
        phoneRisk: customCode ? "review-custom-code" : "low",
        reason: `ONNX artifact is ${mb.toFixed(1)} MiB (estimate from download size only; working memory is unmeasured and a physical phone test is still required).`,
      };
    }
    if (mb <= 350) {
      return {
        tier: "size-fit-desktop",
        localViable: true,
        phoneRisk: "medium-shrink-recommended",
        reason: `ONNX artifact is ${mb.toFixed(1)} MiB (test desktop CPU/WASM and CLI first, then measure on a physical phone).`,
      };
    }
    return {
      tier: "cli-or-shrink-first",
      localViable: true,
      phoneRisk: "high-jetsam-risk",
      reason: `ONNX artifact is ${mb.toFixed(1)} MiB (likely heavy for mobile Safari; check desktop CLI or lossless delivery first).`,
    };
  }
  if (bytes.format === "safetensors" || bytes.format === "tflite" || bytes.format === "wasm") {
    if (mb <= 350) {
      return {
        tier: "conversion-needed",
        localViable: true,
        phoneRisk: mb <= 80 ? "low-after-onnx" : "medium-after-onnx",
        reason: `${bytes.format} weights are ${mb.toFixed(1)} MiB; fits local size envelope once exported and verified in ONNX Runtime CPU/WASM.`,
      };
    }
    return {
      tier: "cli-or-shrink-first",
      localViable: false,
      phoneRisk: "high-jetsam-risk",
      reason: `${bytes.format} weights are ${mb.toFixed(1)} MiB and lack ONNX export; needs conversion and quantization before browser trial.`,
    };
  }
  return {
    tier: "conversion-needed",
    localViable: mb <= 350,
    phoneRisk: "unknown",
    reason: `Format ${bytes.format} (${mb.toFixed(1)} MiB) requires runtime/ONNX compatibility check.`,
  };
}
