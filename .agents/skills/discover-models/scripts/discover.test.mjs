// Offline unit tests for the discover-models skill (zero network requests, zero weight downloads).
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadRepoInventory, detectOverlap } from "./inventory.mjs";
import { extractLinksFromText, harvestSources, inspectHfModel, parseArxivAtom } from "./sources.mjs";
import { screenLicense, inspectBytes, classifyFeasibility, evaluateSample, inputDomain, matchObscureJob } from "./evaluate.mjs";
import { renderNewToolBrief, renderDiscoveryReport } from "./brief.mjs";
import { runDiscovery } from "./discover.mjs";

const REPO_ROOT = resolve(fileURLToPath(new URL("../../../..", import.meta.url)));

test("loads live and retired tools directly from repo sources", async () => {
  const inv = await loadRepoInventory(REPO_ROOT);
  const liveIds = new Set(inv.live.map(t => t.id));
  for (const expected of ["voice", "transcribe", "clean-audio", "cutout", "upscale", "edit-video", "add-captions", "reframe-video", "find-moments", "identify-speakers", "remove-music"]) {
    assert.ok(liveIds.has(expected), `missing live tool ${expected}`);
  }
  const retiredIds = new Set(inv.retired.map(t => t.id));
  for (const expected of ["ocr", "handwriting", "blur-faces", "depth-pop", "erase", "whiteboard", "split-song"]) {
    assert.ok(retiredIds.has(expected), `missing retired tool ${expected}`);
  }
  assert.ok(inv.pinnedModels.length >= 3);
});

test("detectOverlap separates existing tools, retired tools and novel jobs", async () => {
  const inv = await loadRepoInventory(REPO_ROOT);

  const liveDup = detectOverlap({ id: "example/whisper-tiny-onnx", title: "Whisper Tiny", task: "automatic-speech-recognition", summary: "Speech to text transcription" }, inv);
  assert.equal(liveDup.status, "existing-overlap");
  assert.ok(liveDup.liveMatches.some(m => m.id === "transcribe"));

  const retiredHit = detectOverlap({ id: "example/depth-anything-v2-small-onnx", title: "Depth Anything V2 Small", summary: "Monocular depth estimation producing a depth map" }, inv);
  assert.equal(retiredHit.status, "retired-overlap");
  assert.ok(retiredHit.retiredMatches.some(m => m.id === "depth-pop"));

  const submodelDup = detectOverlap({ id: "istupakov/silero-vad-onnx", title: "Silero VAD ONNX", summary: "Voice activity detection with Silero VAD" }, inv);
  assert.equal(submodelDup.status, "existing-overlap");
  const subIds = new Set(submodelDup.liveMatches.map(m => m.id));
  assert.ok(subIds.has("edit-video") && subIds.has("reframe-video") && !subIds.has("add-captions"));

  const novel = detectOverlap({ id: "example/wpe-dereverb-onnx", title: "Compact Dereverb", summary: "Remove hollow room echo and reverberation from voice recordings" }, inv);
  assert.equal(novel.status, "none");
  assert.equal(detectOverlap({ id: "example/edges", inferredJob: "Extract an edge map for tracing." }, inv).status, "none");
  const text = detectOverlap({ id: "example/pages", summary: "Extract text from scanned receipts." }, inv);
  assert.ok(text.retiredMatches.some(m => m.id === "extract"));
});

test("extractLinksFromText and parseArxivAtom extract canonical cross-source links", () => {
  const links = extractLinksFromText("Code at https://github.com/example-org/tiny-dewarp.git and weights at https://huggingface.co/example-org/tiny-dewarp-onnx, paper arXiv:2612.01234.");
  assert.deepEqual(links.githubRepos, ["example-org/tiny-dewarp"]);
  assert.deepEqual(links.hfModels, ["example-org/tiny-dewarp-onnx"]);
  assert.deepEqual(links.arxivIds, ["2612.01234"]);

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
    <feed xmlns="http://www.w3.org/2005/Atom">
      <entry>
        <id>http://arxiv.org/abs/2612.04321v1</id>
        <title>TinyDewarp: Real-Time Document Rectification</title>
        <summary>Lightweight model for document dewarp. Code: https://github.com/example-org/tiny-dewarp</summary>
        <published>2026-12-20T00:00:00Z</published>
        <category term="cs.CV"/>
      </entry>
    </feed>`;
  const papers = parseArxivAtom(xml);
  assert.equal(papers.length, 1);
  assert.equal(papers[0].arxivId, "2612.04321");
  assert.equal(papers[0].githubRepo, "example-org/tiny-dewarp");
  assert.equal(papers[0].paperUrl, "https://arxiv.org/abs/2612.04321");
});

test("license screen mirrors intake.mjs blocking and review rules", () => {
  const clean = screenLicense({ hf: { private: false, gated: false, disabled: false, cardData: { license: "mit" }, siblings: [{ rfilename: "LICENSE" }] } });
  assert.equal(clean.status, "clean");
  assert.deepEqual(clean.notices, ["LICENSE"]);

  const nc = screenLicense({ hf: { private: false, gated: false, disabled: false, cardData: { license: "cc-by-nc-4.0" }, siblings: [] } });
  assert.equal(nc.status, "blocked");

  const gated = screenLicense({ hf: { private: false, gated: "auto", disabled: false, cardData: { license: "apache-2.0" }, siblings: [] } });
  assert.equal(gated.status, "blocked");

  const review = screenLicense({ hf: { private: false, gated: false, disabled: false, cardData: { license: "gpl-3.0", base_model: "example/base" }, siblings: [] } });
  assert.equal(review.status, "copyleft-review");
  assert.ok(review.review.some(r => r.includes("gpl-3.0")));
  assert.ok(review.review.some(r => r.includes("base_model")));

  const permReview = screenLicense({ hf: { private: false, gated: false, disabled: false, cardData: { license: "apache-2.0", datasets: ["example/data"] }, siblings: [] } });
  assert.equal(permReview.status, "permissive-review");
});

test("inspectBytes picks smallest portable ONNX variant without double-counting alternates and pairs external tensors", () => {
  const bytes = inspectBytes({
    hf: {
      siblings: [
        { rfilename: "onnx/model.onnx", size: 90_000_000, sha256: "a".repeat(64) },
        { rfilename: "onnx/model_qint8_arm64.onnx", size: 22_000_000, sha256: "b".repeat(64) },
        { rfilename: "onnx/model_q8.onnx", size: 28_000_000, sha256: "c".repeat(64) },
        { rfilename: "onnx/model_q8.onnx_data", size: 4_000_000, sha256: "d".repeat(64) },
        { rfilename: "preprocessor_config.json", size: 512 },
      ],
    },
  });
  assert.equal(bytes.format, "onnx");
  assert.equal(bytes.modelBytes, 32_000_000);
  assert.equal(bytes.supportBytes, 512);
  assert.equal(bytes.totalBytes, 32_000_512);
  assert.equal(bytes.selectedFiles[0].file, "onnx/model_q8.onnx");
  assert.ok(bytes.notes.some(n => n.includes("external tensor")));
  assert.ok(bytes.notes.some(n => n.includes("25 MiB")));

  const pickleOnly = inspectBytes({ hf: { siblings: [{ rfilename: "weights.pth", size: 12_000_000 }] } });
  assert.equal(pickleOnly.hasPickleOnly, true);
  const feas = classifyFeasibility({ bytes: pickleOnly, license: { status: "clean", blocked: [] } });
  assert.equal(feas.tier, "blocked-pickle");
});

const files = (...rows) => ({ hf: { siblings: rows.map(([rfilename, size]) => ({ rfilename, size })) } });
const card = (extra = {}) => ({ private: false, gated: false, disabled: false, cardData: { license: "apache-2.0" }, siblings: [], ...extra });

test("a job needs a model whose input fits it, not only matching words", async () => {
  const inv = await loadRepoInventory(REPO_ROOT);
  const model = (id, pipeline_tag, tags = []) => ({ ...card({ id, pipeline_tag, tags, sha: "7".repeat(40), siblings: [{ rfilename: "model.onnx", size: 2_000_000 }] }) });
  const run = m => {
    const r = evaluateSample({ stats: {}, hfModels: [m] }, inv);
    return { top: r.top[0], why: r.rejected[0]?.rejectReasons.join(" ") };
  };
  assert.match(run(model("example/face-anti-spoofing-onnx", "image-classification", ["liveness"])).why, /not sound/);
  assert.match(run(model("example/driving-vad", "robotics", ["planning"])).why, /not sound/);
  assert.match(run(model("example/manga-colorization-onnx", null)).why, /drawings/);
  assert.equal(run(model("example/voice-anti-spoofing-onnx", "audio-classification")).top.jobCategory, "audio-spoof-check");
  assert.equal(run(model("example/photo-colorization-onnx", "image-to-image")).top.jobCategory, "photo-colorize");
  // With no pipeline tag the words decide, and unclear words leave the job alone.
  assert.equal(inputDomain({ id: "example/face-spoofing" }), "not-audio");
  assert.equal(inputDomain({ id: "example/voice-face-spoofing" }), null);
  assert.equal(matchObscureJob("example/spoofing"), null);
  assert.equal(matchObscureJob("example/voice-spoofing")?.id, "audio-spoof-check");
});

test("a permissive label cannot clear a YOLO family released under AGPL", () => {
  for (const extra of [
    { id: "example/barcodes", siblings: [{ rfilename: "ONNX/yolov8_barcode.onnx" }] },
    { id: "example/checkbox", siblings: [{ rfilename: "checkbox_yolo12n.onnx" }] },
    { id: "example/detector", library_name: "ultralytics" },
  ]) {
    const got = screenLicense({ hf: card(extra) });
    assert.equal(got.status, "copyleft-review", extra.id);
    assert.ok(got.review.some(r => r.includes("AGPL-3.0")));
  }
  assert.equal(screenLicense({ hf: card({ id: "example/yolox-tiny", siblings: [{ rfilename: "yolox_tiny.onnx" }] }) }).status, "clean");
});

test("a license that would stop the build for a person's decision is never offered", async () => {
  const inv = await loadRepoInventory(REPO_ROOT);
  const offer = license => evaluateSample({ stats: {}, hfModels: [card({ id: "example/photo-colorization-onnx", pipeline_tag: "image-to-image", tags: [], sha: "7".repeat(40), cardData: { license }, siblings: [{ rfilename: "model.onnx", size: 2_000_000 }] })] }, inv);
  for (const license of ["gpl-3.0", "openrail"]) {
    assert.equal(offer(license).top.length, 0, license);
    assert.match(offer(license).rejected[0].rejectReasons.join(" "), /needs a person's decision/, license);
  }
  assert.equal(offer("mit").top.length, 1);
});

test("inspectBytes counts every stage of a multi-graph model", () => {
  const two = inspectBytes(files(["tiny_backbone.onnx", 90], ["tiny_head.onnx", 30], ["tiny_head_no_prev.onnx", 20]));
  assert.equal(two.modelBytes, 110);
  const three = inspectBytes(files(["onnx/vision_encoder.onnx", 400], ["onnx/vision_encoder_quantized.onnx", 100], ["onnx/embed_tokens.onnx", 60], ["onnx/decoder_model_merged.onnx", 300], ["onnx/decoder_with_past_model.onnx", 200]));
  assert.equal(three.modelBytes, 360);
  const diffusion = inspectBytes(files(["text_encoder/model.onnx", 10], ["unet/model.onnx", 1000], ["vae_encoder/model.onnx", 20], ["vae_decoder/model.onnx", 30]));
  assert.equal(diffusion.modelBytes, 1060);
  // One graph with its whole encoder and decoder inside is not two stages.
  assert.equal(inspectBytes(files(["encoder_decoder.onnx", 50], ["encoder_decoder_fp16.onnx", 25])).modelBytes, 25);

  const unsure = inspectBytes(files(["onnx/model_base.onnx", 80], ["onnx/model_token.onnx", 20]));
  assert.ok(unsure.notes.some(n => n.includes("real download is larger")));
  const copies = inspectBytes(files(["onnx/model.onnx", 80], ["onnx/model_q4f16.onnx", 20], ["onnx/model_uint8.onnx", 30], ["onnx/model_bnb4.onnx", 25]));
  assert.equal(copies.modelBytes, 20);
  assert.ok(!copies.notes.some(n => n.includes("real download is larger")));
});

test("live requests never name this project to outside services", async () => {
  const sent = [];
  await harvestSources({
    customQuery: "dewarp",
    fetchImpl: async (url, { headers }) => {
      sent.push(`${url} ${JSON.stringify(headers)}`);
      return new Response("[]", { headers: { "content-type": "application/json" } });
    },
  });
  assert.ok(sent.length >= 4);
  for (const request of sent) assert.doesNotMatch(request, /tooldrawer/i);
});

test("metadata requests cannot follow file redirects or drop an independent license declaration", async () => {
  const id = "example/voice-dereverb";
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push(url);
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.Authorization, undefined);
    return Response.json(card({ id, license: "noncommercial", siblings: [{ rfilename: "model.onnx", lfs: { size: 200 } }] }));
  };
  const hf = await inspectHfModel(id, { fetchImpl });
  assert.equal(screenLicense({ hf }).status, "blocked");
  assert.equal(hf.siblings[0].size, 200);
  assert.equal(await inspectHfModel("../other", { fetchImpl }), null);
  await assert.rejects(inspectHfModel("example/another", { fetchImpl }), /identity mismatch/);
  assert.deepEqual(requests, [id, "example/another"].map(name => "https://huggingface.co/api/models/" + name + "?blobs=true"));
});

test("end-to-end fixture replay ranks obscure viable jobs, rejects blocked/overlap/LLM/no-weights and writes external artifacts only", async t => {
  const dir = mkdtempSync(join(tmpdir(), "td-discover-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

  const fixturePath = join(dir, "fixture.json");
  const outDir = join(dir, "out");
  const sample = {
    capturedAt: "2026-12-24T00:00:00Z",
    focus: "all",
    stats: { hfQueries: 3, hfHits: 5, hfInspected: 5, ghQueries: 1, ghHits: 2, ghInspected: 1, papersDaily: 1, papersArxiv: 1 },
    warnings: [],
    hfModels: [
      {
        id: "example/compact-dereverb-onnx",
        sha: "1".repeat(40),
        private: false,
        gated: false,
        disabled: false,
        downloads: 1800,
        likes: 42,
        lastModified: "2026-12-10T00:00:00Z",
        pipeline_tag: "audio-to-audio",
        tags: ["onnx", "dereverb", "arxiv:2612.01111"],
        cardData: { license: "mit" },
        siblings: [
          { rfilename: "LICENSE", size: 1080 },
          { rfilename: "onnx/dereverb_q8.onnx", size: 14_500_000, sha256: "e".repeat(64) },
          { rfilename: "config.json", size: 420 },
        ],
        apiUrl: "https://huggingface.co/api/models/example/compact-dereverb-onnx?blobs=true",
        cardUrl: `https://huggingface.co/example/compact-dereverb-onnx/tree/${"1".repeat(40)}`,
        arxivId: "2612.01111",
        discoveredBy: ["hf-onnx-obscure-audio"],
      },
      {
        id: "example/tiny-formula-latex-onnx",
        sha: "2".repeat(40),
        private: false,
        gated: false,
        disabled: false,
        downloads: 950,
        likes: 27,
        lastModified: "2026-12-12T00:00:00Z",
        pipeline_tag: "image-to-text",
        tags: ["onnx", "latex-ocr", "formula"],
        cardData: { license: "apache-2.0" },
        siblings: [
          { rfilename: "encoder_q8.onnx", size: 18_000_000, sha256: "f".repeat(64) },
          { rfilename: "decoder_q8.onnx", size: 11_000_000, sha256: "0".repeat(64) },
          { rfilename: "tokenizer.json", size: 650_000 },
        ],
        apiUrl: "https://huggingface.co/api/models/example/tiny-formula-latex-onnx?blobs=true",
        cardUrl: `https://huggingface.co/example/tiny-formula-latex-onnx/tree/${"2".repeat(40)}`,
        arxivId: null,
        discoveredBy: ["hf-onnx-table-formula"],
      },
      {
        id: "example/uvdoc-dewarp-onnx",
        sha: "3".repeat(40),
        private: false,
        gated: false,
        disabled: false,
        downloads: 640,
        likes: 19,
        lastModified: "2026-12-15T00:00:00Z",
        pipeline_tag: "image-to-image",
        tags: ["onnx", "dewarp", "document-rectification"],
        cardData: { license: "bsd-3-clause" },
        siblings: [
          { rfilename: "uvdoc.onnx", size: 19_200_000, sha256: "9".repeat(64) },
        ],
        apiUrl: "https://huggingface.co/api/models/example/uvdoc-dewarp-onnx?blobs=true",
        cardUrl: `https://huggingface.co/example/uvdoc-dewarp-onnx/tree/${"3".repeat(40)}`,
        arxivId: null,
        discoveredBy: ["hf-onnx-document-ocr"],
      },
      {
        id: "example/nc-deblur-onnx",
        sha: "4".repeat(40),
        private: false,
        gated: false,
        disabled: false,
        downloads: 500,
        likes: 30,
        tags: ["onnx", "deblur"],
        cardData: { license: "cc-by-nc-4.0" },
        siblings: [{ rfilename: "deblur.onnx", size: 15_000_000 }],
        apiUrl: "https://huggingface.co/api/models/example/nc-deblur-onnx?blobs=true",
        cardUrl: `https://huggingface.co/example/nc-deblur-onnx/tree/${"4".repeat(40)}`,
        discoveredBy: ["hf-onnx-obscure-vision"],
      },
      {
        id: "example/whisper-clone-onnx",
        sha: "5".repeat(40),
        private: false,
        gated: false,
        disabled: false,
        downloads: 4000,
        likes: 100,
        pipeline_tag: "automatic-speech-recognition",
        tags: ["onnx", "whisper", "speech-to-text"],
        cardData: { license: "mit" },
        siblings: [{ rfilename: "model.onnx", size: 40_000_000 }],
        apiUrl: "https://huggingface.co/api/models/example/whisper-clone-onnx?blobs=true",
        cardUrl: `https://huggingface.co/example/whisper-clone-onnx/tree/${"5".repeat(40)}`,
        discoveredBy: ["hf-onnx-audio-utility"],
      },
    ],
    githubRepos: [
      {
        fullName: "example-org/compact-dereverb",
        htmlUrl: "https://github.com/example-org/compact-dereverb",
        description: "Fast ONNX room echo dereverberation https://huggingface.co/example/compact-dereverb-onnx",
        stars: 185,
        topics: ["onnx", "dereverb"],
        licenseSpdx: "MIT",
        archived: false,
        releaseAssets: [],
        linkedHfModels: ["example/compact-dereverb-onnx"],
        linkedArxivIds: ["2612.01111"],
        discoveredBy: ["gh-onnx-audio-niche"],
      },
      {
        fullName: "example-org/qwen3-chat-wrapper",
        htmlUrl: "https://github.com/example-org/qwen3-chat-wrapper",
        description: "General purpose LLM chatbot assistant for Qwen3",
        stars: 410,
        topics: ["llm", "chatbot"],
        licenseSpdx: "MIT",
        archived: false,
        releaseAssets: [],
        linkedHfModels: [],
        linkedArxivIds: [],
        discoveredBy: ["gh-onnx-vision-restore"],
      },
    ],
    papers: [
      {
        arxivId: "2612.01111",
        title: "Compact Room Dereverberation for Edge Devices",
        summary: "Lightweight dereverberation model running on CPU.",
        published: "2026-12-09T00:00:00Z",
        upvotes: 12,
        paperUrl: "https://arxiv.org/abs/2612.01111",
        hfPaperUrl: "https://huggingface.co/papers/2612.01111",
        githubRepo: "example-org/compact-dereverb",
        hfModel: "example/compact-dereverb-onnx",
        discoveredBy: ["hf-daily-papers"],
      },
      {
        arxivId: "2612.09999",
        title: "Theoretical Zero-Shot Glare Removal Without Released Weights",
        summary: "A paper describing glare removal with no code or weights released yet.",
        published: "2026-12-21T00:00:00Z",
        upvotes: 0,
        paperUrl: "https://arxiv.org/abs/2612.09999",
        hfPaperUrl: null,
        githubRepo: null,
        hfModel: null,
        discoveredBy: ["arxiv-compact-vision-doc"],
      },
    ],
  };
  writeFileSync(fixturePath, JSON.stringify(sample, null, 2));

  const res = await runDiscovery({ fixture: fixturePath, out: outDir, top: 3, repoRoot: REPO_ROOT });
  assert.equal(res.evaluated.stats.reviewCount, 1);
  assert.equal(res.evaluated.shortlist.find(c => c.verdict === "review").overlap.status, "retired-overlap");
  assert.equal(res.evaluated.top.length, 2);
  assert.equal(res.evaluated.top[0].id, "example/compact-dereverb-onnx");
  assert.deepEqual(res.evaluated.top[0].sources.sort(), ["github", "huggingface", "papers"]);
  assert.equal(res.evaluated.top[0].feasibility.tier, "size-fit-phone");

  const rejectedIds = new Map(res.evaluated.rejected.map(r => [r.id, r.rejectReasons.join(" ")]));
  assert.match(rejectedIds.get("example/nc-deblur-onnx"), /Non-commercial/i);
  assert.match(rejectedIds.get("example/whisper-clone-onnx"), /Overlaps live tool/i);
  assert.match(rejectedIds.get("example-org/qwen3-chat-wrapper"), /LLM|no measurable/i);
  assert.match(rejectedIds.get("arxiv:2612.09999"), /Paper-only/i);

  assert.ok(existsSync(join(outDir, "raw-sample.json")));
  assert.ok(existsSync(join(outDir, "candidates.json")));
  assert.ok(existsSync(join(outDir, "report.md")));
  assert.equal(res.briefFiles.length, 2);

  const brief = readFileSync(res.briefFiles[0], "utf8");
  assert.match(brief, /Seven Agent-First Product Rules/);
  assert.match(brief, /trial\.mjs" start/);
  assert.match(brief, /Unverified Limits/);

  // Refuse writing inside the repository checkout (both root and nested paths)
  // without creating stray directories inside the working tree.
  await assert.rejects(
    () => runDiscovery({ fixture: fixturePath, out: REPO_ROOT, repoRoot: REPO_ROOT }),
    /outside the Git checkout/i,
  );
  await assert.rejects(
    () => runDiscovery({ fixture: fixturePath, out: import.meta.dirname, repoRoot: REPO_ROOT }),
    /outside the Git checkout/i,
  );

  // Also test pure renderers directly.
  const inv = await loadRepoInventory(REPO_ROOT);
  const ev = evaluateSample(sample, inv, { topN: 3 });
  assert.match(renderNewToolBrief(ev.top[0], { rank: 1 }), /New-Tool Brief #1/);
  assert.match(renderDiscoveryReport(ev), /## Top Candidates/);
});

test("code labels cannot clear missing or restrictive weight evidence", () => {
  const github = { licenseSpdx: "MIT" };
  for (const hf of [null, card({ cardData: {} })]) {
    const result = screenLicense({ hf, github });
    assert.equal(result.label, "unspecified");
    assert.equal(result.codeLabel, "MIT");
    assert.equal(result.status, "review");
  }
  assert.equal(screenLicense({ hf: card(), github: { licenseSpdx: "AGPL-3.0" } }).status, "copyleft-review");
  assert.equal(screenLicense({ hf: card({ cardData: { license: "geo-restricted" } }) }).status, "blocked");
});

test("missing evidence holds even popular models without generating intake commands", async () => {
  const inventory = await loadRepoInventory(REPO_ROOT);
  const model = card({ id: "example/audio-dereverb", sha: "a".repeat(40), likes: 200,
    pipeline_tag: "audio-to-audio", siblings: [{ rfilename: "model.onnx", size: 1000 }] });
  for (const [override, reason] of [
    [{ sha: "main" }, /immutable revision/],
    [{ pipeline_tag: null }, /input modality/],
    [{ pipeline_tag: "audio-classification" }, /proposed result/],
    [{ cardData: { license: "mit", base_model: "example/base" } }, /base_model/],
    [{ config: { auto_map: {} } }, /custom code/],
    [files(["model_arm64.onnx", 400]).hf, /portable graph/],
    [files(["model.onnx", 400], ["model.onnx_data", null]).hf, /tensor sizes/],
    [files(["model.onnx", 400], ["config.json", null]).hf, /support file sizes/],
    [files(["one.onnx", 400], ["two.onnx", 900]).hf, /run together/],
    [files(["model.safetensors", 400]).hf, /portable ONNX export/],
  ]) {
    const result = evaluateSample({ hfModels: [{ ...model, ...override }] }, inventory);
    assert.equal(result.stats.reviewCount, 1);
    assert.deepEqual(result.top, []);
    assert.match(result.shortlist[0].decision.reasons.join(" "), reason);
    assert.throws(() => renderNewToolBrief(result.shortlist[0]), /screened candidates/);
    assert.doesNotMatch(renderDiscoveryReport(result), /trial\.mjs/);
  }
  const wrong = evaluateSample({ hfModels: [{ ...model, pipeline_tag: "text-to-audio" }] }, inventory);
  assert.match(wrong.rejected[0].rejectReasons.join(" "), /not sound/);
});

test("a pinned size fit records evidence, proposed formats and untested fallback", async () => {
  const inventory = await loadRepoInventory(REPO_ROOT);
  const model = card({ id: "example/audio-dereverb", sha: "b".repeat(40), pipeline_tag: "audio-to-audio",
    cardData: { license: "mit", language: "en" },
    ...files(["model.onnx", 20 * 1024 ** 2], ["model.onnx_data", 10 * 1024 ** 2], ["config.json", 100]).hf });
  const result = evaluateSample({ hfModels: [model] }, inventory);
  const [c] = result.top;
  assert.equal(c.verdict, "candidate");
  assert.equal(c.decision.matchedTerms, "dereverb");
  assert.deepEqual(c.decision.declaredLanguages, ["en"]);
  assert.equal(c.decision.proposedInput, "wav");
  assert.equal(c.decision.supportedInputs, "unverified");
  assert.equal(c.decision.browser, "untested");
  assert.match(c.decision.fallback, /CPU\/WASM.*pinned original.*stop locally/);
  assert.equal(c.bytes.selectedFiles.reduce((sum, f) => sum + f.bytes, 0), c.bytes.totalBytes);
  assert.ok(!c.bytes.notes.some(n => n.includes("25 MiB")));
  assert.ok(c.links.huggingface.endsWith("/tree/" + model.sha));
  const report = renderDiscoveryReport(result);
  assert.match(report, /Supported formats and limits remain unverified/);
  assert.match(report, /Fallback to prove/);
  assert.doesNotMatch(report, /browser-ready|Pairs directly/);
});

test("conflicting terms, tag-only sources and dataset claims survive the rights screen", () => {
  for (const extra of [
    { tags: ["license:cc-by-nc-4.0"] },
    { license: "research use only" },
    { cardData: { license: "mit", tags: ["license:no redistribution"] } },
    { cardData: { license: "mit", license_name: "All rights reserved" } },
    { tags: ["dataset:example/restricted-cc-by-nc"] },
  ]) {
    const license = screenLicense({ hf: card(extra) });
    assert.equal(license.status, "blocked");
    assert.equal(license.rights.redistribution, "blocked");
  }
  const conflicting = screenLicense({ hf: card({ tags: ["license:mit"] }) });
  assert.equal(conflicting.status, "permissive-review");
  assert.deepEqual(conflicting.rights.labels, ["apache-2.0", "mit"]);
  const upstream = screenLicense({ hf: card({
    tags: ["dataset:example/corpus", "base_model:quantized:example/source", "license:apache-2.0"],
    cardData: { license: "apache-2.0", "model-index": [{ results: [{ dataset: { name: "example/benchmark" } }] }] },
    siblings: [{ rfilename: "WEIGHTS_LICENSE.md" }, { rfilename: "docs/NOTICE" }, { rfilename: "LICENSE.onnx" }],
  }) });
  assert.equal(upstream.status, "permissive-review");
  assert.deepEqual(upstream.notices, ["WEIGHTS_LICENSE.md", "docs/NOTICE"]);
  assert.deepEqual(upstream.rights.baseModels, ["example/source"]);
  assert.deepEqual(upstream.rights.datasets, ["example/corpus"]);
  assert.deepEqual(upstream.rights.evaluationDatasets, ["example/benchmark"]);
  assert.equal(upstream.rights.redistribution, "unverified");
  assert.equal(screenLicense({ hf: card() }).rights.redistribution, "unverified");
});

test("architecture-only stages, adapters, invalid sizes and ambiguous splits cannot be portable picks", async () => {
  const inv = await loadRepoInventory(REPO_ROOT);
  const model = card({ id: "example/room-dereverb", pipeline_tag: "audio-to-audio", sha: "a".repeat(40) });
  for (const [rows, reason] of [
    [[["arm64/model.onnx", 27]], /portable/i],
    [[["encoder.onnx", 52], ["decoder_avx2.onnx", 22]], /portable/i],
    [[["adapter_model.onnx", 60], ["adapter_config.json", 9]], /adapter/i],
    [[["encoder.onnx", 61], ["decoder_with_past.onnx", 36]], /decoder/i],
    [[["model.onnx", 60], ["config.json", -12]], /size/i],
    [[["model.onnx", 60], ["model.onnx", 72]], /conflict/i],
    [[["model.onnx", 60], ["model.onnx_data", Number.MAX_SAFE_INTEGER]], /size/i],
    [[["model.onnx", 60], ["labels.txt", null]], /size/i],
  ]) {
    const result = evaluateSample({ hfModels: [{ ...model, ...files(...rows).hf }] }, inv);
    assert.deepEqual(result.top, [], JSON.stringify(rows));
    assert.match(result.shortlist[0].decision.reasons.join(" "), reason);
    assert.equal(result.shortlist[0].feasibility.tier, "bundle-review");
  }
});

test("selected file evidence accounts for every reported byte across formats", () => {
  const shards = Array.from({ length: 8 }, (_, i) => ["weights_" + i + ".safetensors", 100]);
  for (const [rows, expected] of [
    [[...shards, ["config.json", 10]], 810],
    [[["model.tflite", 400], ["labels.txt", 10]], 410],
    [[["model.onnx", 100], ["model.onnx", 100], ["inference.yml", 9], ["dict.txt", 2]], 111],
    [[["model.bin", 300], ["config.json", 9]], 309],
    [[["arm64/model.onnx", 7], ["model.onnx", 27]], 27],
  ]) {
    const bytes = inspectBytes(files(...rows));
    assert.equal(bytes.totalBytes, expected);
    assert.equal(bytes.selectedFiles.reduce((n, f) => n + f.bytes, 0), expected);
  }
  for (const rows of [
    [["model.onnx", 50], ["vocab.txt", null]],
    [["model.safetensors", 50], ["config.json", -90]],
    [["model-00001-of-00002.safetensors", 50]],
  ]) {
    const bytes = inspectBytes(files(...rows));
    assert.equal(bytes.known, false);
    assert.equal(bytes.totalBytes, null);
    assert.equal(classifyFeasibility({ bytes, license: { status: "clean" } }).tier, "bundle-review");
  }
});

function scratch(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "discovery-")));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  return dir;
}
function sampleFile(dir, date, hfModels, extra = {}) {
  const fixture = join(dir, date + ".json");
  writeFileSync(fixture, JSON.stringify({
    capturedAt: date + "T12:00:00.000Z", focus: "all", stats: {}, hfModels, githubRepos: [], papers: [], ...extra,
  }));
  return fixture;
}
const room = (name, hex, extra = {}) => card({
  id: "example/" + name + "-dereverb", sha: hex.repeat(40), pipeline_tag: "audio-to-audio",
  siblings: [{ rfilename: "model.onnx", size: 2400, sha256: hex.repeat(64) }],
  ...extra,
});
const noNetwork = async () => { throw new Error("unexpected network request"); };

test("the daily queue remembers evidence across days and replays from the capture alone", async t => {
  const dir = scratch(t), daily = join(dir, "history");
  const exclude = join(dir, "prior.txt");
  writeFileSync(exclude, "EXAMPLE/old-dereverb\njob:photo-colorize\n");
  const base = room("a", "a");
  const changed = room("b", "b");
  const first = await runDiscovery({ daily, exclude, fetchImpl: noNetwork,
    fixture: sampleFile(dir, "2026-01-01", [base, changed, room("old", "c"),
      room("photo", "d", { id: "example/colorize", pipeline_tag: "image-to-image" })]) });
  assert.equal(first.outDir, join(dir, "history", "2026-01-01"));
  assert.equal(first.queue.items.length, 1);
  assert.equal(first.queue.stats.excluded, 2);
  assert.equal(first.queue.items[0].alternatives.length, 1);
  assert.equal(first.briefFiles.length, 1);
  assert.equal(first.queue.items[0].rights.redistribution, "unverified");
  const second = await runDiscovery({ daily, fetchImpl: noNetwork, fixture: sampleFile(dir, "2026-01-02", [
    { ...base, id: base.id.toUpperCase(), likes: 400 },
    { ...changed, sha: "f".repeat(40), tags: ["license:cc-by-nc-4.0"] },
    room("mirror", "a"), room("different", "e"),
  ]) });
  assert.equal(second.queue.stats.unchanged, 1);
  assert.equal(second.queue.stats.updated, 1);
  assert.equal(second.queue.stats.duplicate, 1);
  assert.equal(second.queue.stats.new, 1);
  assert.equal(second.queue.items.length, 1);
  assert.equal(second.queue.items[0].id, "example/different-dereverb");
  assert.equal(second.evaluated.rejected[0].discovery.change, "updated");
  assert.equal(second.evaluated.rejected[0].license.status, "blocked");
  assert.match(second.report, /updated/i);
  assert.equal(second.evaluated.top.length, 1);
  assert.equal(second.briefFiles.length, 1);
  const replay = await runDiscovery({ fixture: join(second.outDir, "raw-sample.json"),
    out: join(dir, "offline"), fetchImpl: noNetwork });
  for (const file of ["queue.json", "candidates.json", "raw-sample.json", "report.md", "briefs/1-audio-dereverb.md"]) {
    assert.deepEqual(readFileSync(join(replay.outDir, file)), readFileSync(join(second.outDir, file)), file);
    if (process.platform !== "win32") assert.equal(statSync(join(replay.outDir, file)).mode & 0o077, 0);
  }
  const third = await runDiscovery({ daily, fetchImpl: noNetwork, fixture: sampleFile(dir, "2026-01-03", [
    base, room("different", "e"), room("mirror", "a"),
  ]) });
  assert.equal(third.queue.items.length, 0);
  assert.deepEqual(third.briefFiles, []);
  assert.doesNotMatch(third.report, /trial\.mjs/);
});

test("the daily capture refuses overwrites, malformed history, and a failed empty harvest", async t => {
  const dir = scratch(t), daily = join(dir, "history");
  const fixture = sampleFile(dir, "2026-02-01", [room("sample", "a")]);
  const result = await runDiscovery({ daily, fixture });
  const saved = join(daily, "2026-02-01", "queue.json");
  const before = readFileSync(saved);
  await assert.rejects(runDiscovery({ daily, fixture }), /already exists/);
  assert.deepEqual(readFileSync(saved), before);
  const next = sampleFile(dir, "2026-02-02", [room("sample", "a")]);
  writeFileSync(saved, '{"version":1,"seen":[{}]}');
  await assert.rejects(runDiscovery({ daily, fixture: next }), /history/i);
  assert.deepEqual(readdirSync(daily), ["2026-02-01"]);
  writeFileSync(saved, before);
  assert.equal((await runDiscovery({ daily, fixture: next })).queue.items.length, 0);
  const failed = sampleFile(dir, "2026-02-03", [], { warnings: ["HF query failed"] });
  await assert.rejects(runDiscovery({ daily, fixture: failed }), /no metadata/i);
  assert.ok(!existsSync(join(daily, "2026-02-03")));
  assert.equal(result.queue.stats.new, 1);
});

test("concurrent daily saves leave one complete capture with a useful retry message", async t => {
  const dir = scratch(t), daily = join(dir, "history");
  const fixture = sampleFile(dir, "2026-01-01", [room("one", "c")]);
  const run = () => runDiscovery({ daily, fixture, fetchImpl: noNetwork });
  const results = await Promise.allSettled([run(), run()]);
  assert.deepEqual(results.map(r => r.status).sort(), ["fulfilled", "rejected"]);
  assert.match(results.find(r => r.status === "rejected").reason.message, /already exists.*--fixture/);
  assert.deepEqual(readdirSync(daily), ["2026-01-01"]);
  const saved = join(daily, "2026-01-01");
  const replay = await runDiscovery({ fixture: join(saved, "raw-sample.json"), fetchImpl: noNetwork });
  assert.deepEqual(JSON.parse(readFileSync(join(saved, "queue.json"))), replay.queue);
});

test("output validation precedes network and cannot follow a nested link into Git or stale briefs", async t => {
  const dir = scratch(t);
  const fakeRepo = join(dir, "checkout");
  mkdirSync(fakeRepo);
  writeFileSync(join(fakeRepo, ".git"), "gitdir: example");
  let requests = 0;
  const fetchImpl = async () => { requests++; return Response.json([]); };
  await assert.rejects(runDiscovery({ out: join(fakeRepo, "research"), fetchImpl }), /outside the Git checkout/);
  assert.ok(!existsSync(join(fakeRepo, "research")));
  const out = join(dir, "existing");
  mkdirSync(out);
  symlinkSync(fakeRepo, join(out, "briefs"), process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(runDiscovery({ out, fetchImpl }), /empty|fresh/);
  await assert.rejects(runDiscovery({ daily: join(out, "briefs", "private"), fetchImpl }), /outside the Git checkout/);
  await assert.rejects(runDiscovery({ daily: out, out, fetchImpl }), /--daily/);
  await assert.rejects(runDiscovery({ out: join(dir, "new"), focus: "typo", fetchImpl }), /focus/);
  await assert.rejects(runDiscovery({ fixture: "", out: join(dir, "new"), fetchImpl }), /fixture/);
  await assert.rejects(runDiscovery({ daily: dir, exclude: "   ", fetchImpl }), /exclude/);
  assert.equal(requests, 0);
  assert.deepEqual(readdirSync(fakeRepo), [".git"]);
});

test("daily search spends its detail cap on unseen and revised public metadata before repeats", async () => {
  const capturedAt = "2026-03-01T08:00:00.000Z";
  const history = new Map([["hf:example/known", { revision: "a".repeat(40) }], ["hf:example/updated", { revision: "b".repeat(40) }]]);
  const inspected = [], rejectedCalls = [];
  const fetchImpl = async (url, opts) => {
    const u = new URL(url);
    const reply = body => Response.json(body);
    if (opts.redirect !== "error" || opts.headers.Authorization || u.href.includes("prior")) rejectedCalls.push(u.href);
    if (u.pathname === "/api/models") {
      assert.equal(u.searchParams.get("sort"), "lastModified");
      return reply([{ id: "example/known", sha: "a".repeat(40) }, { id: "example/prior" },
        { id: "example/updated", sha: "c".repeat(40) }, { id: "example/fresh" }, { id: "Example/FRESH" }]);
    }
    if (u.pathname.startsWith("/api/models/") && u.search === "?blobs=true") {
      const id = u.pathname.slice("/api/models/".length);
      inspected.push(id);
      return reply(card({ id, sha: "c".repeat(40) }));
    }
    if (u.pathname === "/api/daily_papers") return reply(["01001", "01002", "01003", "01004"].map(i => ({
      paper: { id: "2601." + i, title: "Example paper", summary: "https://huggingface.co/example/extra" },
    })));
    if (u.pathname === "/api/query") return new Response('<feed><entry><id>https://arxiv.org/abs/2602.02021v2</id><title>Fresh paper</title></entry></feed>');
    if (u.pathname === "/search/repositories") return reply({ items: [
      { full_name: "example/first" }, { full_name: "EXAMPLE/FIRST" }, { full_name: "example/hidden", private: true },
    ] });
    if (u.pathname.endsWith("/releases/latest")) return new Response("", { status: 429 });
    rejectedCalls.push(url);
    return reply({});
  };
  const raw = await harvestSources({ focus: "daily", history, excluded: new Set(["hf:example/prior"]),
    hfDetailLimit: 2, ghDetailLimit: 1, paperLimit: 2, capturedAt, fetchImpl });
  assert.deepEqual(rejectedCalls, []);
  assert.equal(raw.capturedAt, capturedAt);
  assert.deepEqual(inspected.sort(), ["example/fresh", "example/updated"]);
  assert.equal(raw.stats.hfHits, 4);
  assert.equal(raw.stats.ghHits, 1);
  assert.equal(raw.stats.hfExcluded, 1);
  assert.equal(raw.hfModels.length, 2);
  assert.equal(raw.hfModels[0].discoveredBy.length, raw.stats.hfQueries);
  assert.equal(raw.plan.hf.length, raw.stats.hfQueries);
  assert.ok(raw.papers.some(p => p.arxivId === "2602.02021"));
  assert.ok(raw.papers.some(p => p.arxivId.startsWith("2601.")));
  assert.ok(raw.warnings.some(w => /429/.test(w)));
});

test("specialist jobs distinguish a classifier from a repair model and avoid treating timing as notes", async () => {
  const inv = await loadRepoInventory(REPO_ROOT);
  for (const [name, pipeline, job] of [
    ["document-moire-detector", "image-classification", "document-moire"],
    ["edge-detection", "image-to-image", "image-edges"],
    ["dehazeformer", "image-to-image", "photo-dehaze"],
    ["line-segment-detection", "image-feature-extraction", "line-segments"],
    ["beat-tracking", "audio-classification", "beat-markers"],
  ]) {
    const model = room("a", "a", { id: "example/" + name, pipeline_tag: pipeline });
    const result = evaluateSample({ hfModels: [model] }, inv);
    assert.equal(result.shortlist[0]?.jobCategory, job);
    assert.equal(result.shortlist[0].decision.browser, "untested");
  }
  assert.equal(matchObscureJob("text line detection"), null);
  assert.equal(matchObscureJob("moire removal"), null);
  const bad = room("a", "a", { id: "example/document-moire-detector", pipeline_tag: "image-to-image" });
  assert.deepEqual(evaluateSample({ hfModels: [bad] }, inv).top, []);
});

test("timing bundles include the spectrogram frontend and an entire prediction graph", () => {
  const timing = inspectBytes(files(["logmel.onnx", 400], ["beat_model.onnx", 1200], ["beat_model.onnx_data", 300]));
  assert.equal(timing.modelBytes, 1900);
  assert.deepEqual(timing.gaps, []);
  const uncertain = inspectBytes(files(["logmel.onnx", 400], ["beat_model_full.onnx", 1200], ["beat_model_small.onnx", 300]));
  assert.equal(uncertain.modelBytes, 700);
  assert.ok(uncertain.gaps.length);
});

test("only active support files and the selected graph's own metadata count toward size", () => {
  const bundle = inspectBytes(files(["a.onnx", 80], ["a.json", 4], ["a_q4.onnx", 30], ["a_q4.json", 2],
    ["config.json", 1], ["mel-filterbank-v1.bin", 16], ["experiments/old/config.json", 34], ["legacy/a.onnx", 10]));
  assert.equal(bundle.totalBytes, 49);
  assert.deepEqual(bundle.selectedFiles.map(f => f.file).sort(), ["a_q4.json", "a_q4.onnx", "config.json", "mel-filterbank-v1.bin"]);
  assert.equal(inspectBytes(files(["model.onnx", 10], ["vad.yaml", 2], ["vad.mvn", 3])).totalBytes, 15);
  assert.ok(inspectBytes(files(["archive/model.onnx", 42])).gaps.length);
  assert.ok(inspectBytes(files(["model_android.onnx", 42])).gaps.length);
  const conflict = inspectBytes({ hf: { siblings: [{ rfilename: "model.onnx", size: 20, lfs: { size: 400 } }] } });
  assert.equal(conflict.known, false);
  assert.deepEqual(screenLicense({ hf: card({ siblings: [{ rfilename: "ATTRIBUTION.md" }] }) }).notices, ["ATTRIBUTION.md"]);
  assert.equal(matchObscureJob("screen recapture moire detection anti spoofing", "vision"), null);
  assert.equal(matchObscureJob("audio bandwidth extension"), null);
});

test("fresh sources from later GitHub and arXiv queries survive a full first result page", async () => {
  let gh = 0, arxiv = 0;
  const fetchImpl = async url => {
    const { pathname } = new URL(url);
    if (pathname === "/search/repositories") {
      const group = ++gh;
      return Response.json({ items: Array.from({ length: 5 }, (_, i) => ({ full_name: "example/group" + group + "-" + i })) });
    }
    if (pathname.endsWith("/releases/latest")) return new Response("", { status: 404 });
    if (pathname === "/api/daily_papers") return Response.json(["01001", "01002", "01003", "01004"].map(i => ({ id: "2601." + i })));
    if (pathname === "/api/query") {
      const group = ++arxiv;
      return new Response("<feed>" + Array.from({ length: 4 }, (_, i) =>
        "<entry><id>https://arxiv.org/abs/2602.0" + group + "00" + i + "v1</id><title>Example</title></entry>").join("") + "</feed>");
    }
    return Response.json([]);
  };
  const history = new Map([["paper:2601.01001", {}], ["paper:2602.01000", {}], ["gh:example/group2-0", {}]]);
  const raw = await harvestSources({ focus: "daily", ghDetailLimit: 3, paperLimit: 4, history, fetchImpl });
  assert.equal(raw.stats.ghInspected, 3);
  assert.equal(new Set(raw.githubRepos.map(r => r.discoveredBy[0])).size, 3);
  assert.equal(new Set(raw.papers.map(p => p.discoveredBy[0])).size, 3);
  assert.equal(raw.papers.length, 4);
  assert.ok(raw.githubRepos.every(r => !history.has("gh:" + r.fullName)));
  assert.ok(raw.papers.every(p => !history.has("paper:" + p.arxivId)));
});

test("a changed restriction on either graph copy stays visible and stops repeat briefs", async t => {
  const dir = scratch(t), daily = join(dir, "history");
  const capture = (date, rows) => runDiscovery({ daily, fixture: sampleFile(dir, date, rows), fetchImpl: noNetwork });
  const lead = room("a", "a"), copy = room("b", "a");
  const first = await capture("2026-01-01", [copy, lead]);
  assert.equal(first.queue.items[0].id, lead.id);
  assert.equal(first.queue.stats.duplicate, 1);
  const second = await capture("2026-01-02", [{ ...lead, license: "proprietary" }, { ...copy, sha: "f".repeat(40) }]);
  assert.equal(second.evaluated.rejected[0].discovery.change, "updated");
  assert.match(second.report, /Updated .*a-dereverb.*restricted terms/);
  assert.equal(second.evaluated.shortlist[0].discovery.duplicateOf, "hf:" + lead.id);
  assert.deepEqual(second.briefFiles, []);
  const third = await capture("2026-01-03", [{ ...copy, sha: "d".repeat(40) }]);
  assert.deepEqual(third.briefFiles, []);
});

test("daily reports surface grouped holds and keep unproven graph matches distinct", async t => {
  const dir = scratch(t), daily = join(dir, "history");
  const parts = hex => [{ rfilename: "model.onnx", size: 20, sha256: "a".repeat(64) },
    { rfilename: "model.onnx_data", size: 300, sha256: hex?.repeat(64) }];
  const rows = ["b", "c", null, null].map((hex, i) => room("model-" + i, "a", { siblings: parts(hex), pipeline_tag: null }));
  const first = await runDiscovery({ daily, fixture: sampleFile(dir, "2026-01-01", rows), fetchImpl: noNetwork });
  assert.equal(first.queue.items[0].alternatives.length, 3);
  assert.equal(first.queue.stats.duplicate, 0);
  assert.match(first.report.split("## Top Candidates")[0], /audio-dereverb.*model-0.*3 alternatives/);
  const next = await runDiscovery({ daily, fixture: sampleFile(dir, "2026-01-02", rows.reverse()), fetchImpl: noNetwork });
  assert.equal(next.queue.stats.unchanged, 4);
  assert.doesNotMatch(next.report, /example\/model-/);
});

test("multiple papers and repositories referencing one weight ID keep all rights evidence on one record", async () => {
  const inv = await loadRepoInventory(REPO_ROOT);
  const m = room("a", "a");
  const githubRepos = ["MIT", "proprietary"].map((licenseSpdx, i) => ({
    fullName: "example/code-" + i, linkedHfModels: [m.id.toUpperCase()], licenseSpdx,
  }));
  const papers = ["2601.10001", "2601.10002"].map(arxivId => ({ arxivId, hfModel: m.id, title: "Example" }));
  const result = evaluateSample({ hfModels: [m], githubRepos, papers }, inv);
  assert.equal(result.stats.unifiedCount, 1);
  assert.equal(result.rejected[0].license.status, "blocked");
  assert.deepEqual(result.rejected[0].license.rights.code.map(c => c.label), ["MIT", "proprietary"]);
  assert.deepEqual(result.rejected[0].links.paperIds, papers.map(p => p.arxivId));
  const vague = { ...m, id: "example/model" };
  const linked = evaluateSample({ hfModels: [vague], papers: [{ arxivId: "2601.10003", title: "Room echo removal", hfModel: vague.id }] }, inv);
  assert.equal(linked.stats.reviewCount, 1);
  assert.match(linked.shortlist[0].decision.reasons.join(" "), /linked source/i);
});

test("a separate export cannot change a portable graph's config size or job", () => {
  const rows = [["model.onnx", 61], ["config.json", 9], ["quantized/v2/config.json", 12], ["tokenizer/vocab.txt", 3]];
  assert.equal(inspectBytes(files(...rows)).totalBytes, 73);
  assert.equal(inspectBytes(files(...rows, ["quantized/v2/model_q4.onnx", 20])).totalBytes, 35);
  assert.equal(matchObscureJob("bird's-eye road view"), null);
  assert.equal(matchObscureJob("bird audio tagging")?.id, "audio-events");
  assert.equal(matchObscureJob("line art colorization"), null);
  assert.equal(matchObscureJob("low light image enhancement with a Restormer")?.id, "low-light-enhance");
});

test("numbered ONNX tensors match their graph and incomplete sets have no total", () => {
  for (const suffix of [".onnx_data", ".onnx.data", ".data"]) {
    const split = "graphs/a" + suffix;
    const partial = [["graphs/a.onnx", 10], [split + "-00001-of-00002", 50]];
    const missing = inspectBytes(files(...partial));
    assert.equal(missing.known, false);
    assert.equal(missing.totalBytes, null);
    const complete = inspectBytes(files(...partial, [split + "-00002-of-00002", 40]));
    assert.deepEqual(complete.gaps, []);
    assert.equal(complete.totalBytes, 100);
  }
});

test("a deliberate change to the brief limit is recorded for the next offline replay", async t => {
  const dir = scratch(t);
  const fixture = sampleFile(dir, "2026-04-01", [room("first", "a"),
    room("next", "b", { id: "example/low-light", pipeline_tag: "image-to-image" })]);
  const run = await runDiscovery({ daily: join(dir, "history"), fixture, top: 2, fetchImpl: noNetwork });
  assert.equal(run.briefFiles.length, 2);
  const replay = await runDiscovery({ out: join(dir, "one"), fixture: join(run.outDir, "raw-sample.json"), top: 1, fetchImpl: noNetwork });
  assert.equal(replay.briefFiles.length, 1);
  const copy = await runDiscovery({ out: join(dir, "copy"), fixture: join(replay.outDir, "raw-sample.json"), fetchImpl: noNetwork });
  assert.equal(copy.report, replay.report);
  assert.equal(copy.briefFiles.length, 1);
});
