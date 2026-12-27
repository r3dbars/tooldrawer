// Offline unit tests for the discover-models skill (zero network requests, zero weight downloads).
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadRepoInventory, detectOverlap } from "./inventory.mjs";
import { extractLinksFromText, harvestSources, parseArxivAtom } from "./sources.mjs";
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
