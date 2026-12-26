// The file contracts agents use to chain tools, and every place a tool in the
// catalog has to be added to. No models, no network.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { LOCAL_TOOLS } from "../src/catalog.mjs";
import { LOAD } from "../src/core/batch-execute.mjs";
import { planBatch } from "../src/core/batch-plan.mjs";
import { compositionFor, defaultRemoveMusicOutputExt, formatLabels } from "../src/core/composition.mjs";
import { IMAGE_TYPES } from "../src/core/image-error.mjs";
import { prepareCache } from "../src/core/prepare.mjs";
import { receiptFor } from "../src/core/receipt.mjs";
import { readExternalAnalysis, videoSource, writeExternalAnalysis } from "../src/core/reframe-analysis-cache.mjs";
import { transcriptFormat } from "../src/core/transcript-format.mjs";
import * as index from "../src/index.mjs";
import { planOutputPaths, VIDEO_EXTS } from "../src/tools/remove-music-io.mjs";

const NAMES = LOCAL_TOOLS.map((tool) => tool.cliName);
const summaryOf = (name) => LOCAL_TOOLS.find((tool) => tool.cliName === name);
const nextTools = (name) => compositionFor(name).next.map((step) => step.tool);

describe("a catalog tool is registered everywhere", () => {
  let dir;
  before(async () => {
    dir = await mkdtemp(join(tmpdir(), "td-registered-"));
    Object.assign(process.env, { TOOLDRAWER_CACHE_DIR: dir, QA_MODEL_DIR: dir }); // no models
  });
  after(() => rm(dir, { recursive: true, force: true }));

  for (const name of NAMES) {
    it(name, async () => {
      assert.ok(compositionFor(name), `add ${name} to src/core/composition.mjs`);
      const exported = name.replace(/-(.)/g, (_, letter) => letter.toUpperCase());
      assert.equal(typeof index[exported], "function", `export ${exported} from src/index.mjs`);
      assert.equal(await LOAD[name]?.(), index[exported], `add ${name} to LOAD in src/core/batch-execute.mjs`);
      assert.doesNotThrow(() => receiptFor(name, { path: "/out/a" }), `add ${name} to src/core/receipt.mjs`);

      const input = join(dir, `input${compositionFor(name).accepts[0]}`);
      await writeFile(input, "");
      const [{ steps }] = await planBatch({ inputs: [input], steps: [name], outputDir: join(dir, "out") });
      assert.equal(steps[0].tool, name);

      // Offline with nothing saved, a tool needs no model files or says how to get them.
      const files = await prepareCache(name, { offline: true }).catch((error) => error);
      if (!files.hashes) {
        assert.equal(files.errCode, "offline", `add ${name} to PREPARE_TARGETS in src/core/assets.mjs`);
        assert.ok(files.hint.includes(`tooldrawer cache prepare ${name}`), files.hint);
      }
    });
  }
});

describe("tool composition", () => {
  it("covers the eleven catalog tools", () => {
    for (const name of ["add-captions", "clean-audio", "cutout", "edit-video", "find-moments",
      "identify-speakers", "reframe-video", "remove-music", "speak", "transcribe", "upscale"]) assert.ok(NAMES.includes(name), name);
    assert.equal(new Set(NAMES).size, NAMES.length);
    for (const name of NAMES) assert.ok(compositionFor(name), name);
  });

  for (const name of NAMES) {
    it(`${name} has a complete contract`, () => {
      const contract = compositionFor(name);
      assert.deepEqual(Object.keys(contract).sort(), ["accepts", "next", "produces", "purpose"]);
      for (const list of [contract.accepts, contract.produces]) {
        assert.ok(list.length);
        assert.equal(new Set(list).size, list.length);
        for (const suffix of list) assert.match(suffix, /^\.[a-z0-9]+$/);
      }
      assert.match(contract.purpose, /^[A-Z][^\n.]*\.$/, "one sentence");
      // Every shipped tool has a next step. Only a file type that no other tool opens may go without one.
      const openers = NAMES.filter((other) => other !== name && compositionFor(other).accepts.some((suffix) => contract.produces.includes(suffix)));
      assert.equal(contract.next.length > 0, openers.length > 0, `next step for ${contract.produces}, which ${openers} can open`);
    });

    it(`${name} hands its next tool a file that tool opens`, () => {
      const { produces, next } = compositionFor(name);
      for (const step of next) {
        assert.deepEqual(Object.keys(step).sort(), ["goal", "tool"]);
        assert.match(step.goal, /^[A-Z][^\n.]*\.$/, "one sentence");
        assert.notEqual(step.tool, name);
        const target = compositionFor(step.tool);
        assert.ok(target, `${step.tool} is a tool`);
        assert.ok(produces.some((suffix) => target.accepts.includes(suffix)), `${name} to ${step.tool}`);
      }
    });
  }

  it("offers the pairs people ask for", () => {
    assert.ok(nextTools("edit-video").includes("transcribe"));
    assert.ok(compositionFor("transcribe").accepts.includes(".mp4"));
    assert.ok(nextTools("clean-audio").includes("transcribe"));
    assert.ok(nextTools("clean-audio").includes("identify-speakers"));
    assert.ok(nextTools("transcribe").includes("speak"));
    assert.ok(nextTools("find-moments").includes("reframe-video"));
    assert.ok(nextTools("find-moments").includes("edit-video"));
    assert.ok(nextTools("remove-music").includes("transcribe"));
    assert.ok(nextTools("remove-music").includes("clean-audio"));
    assert.ok(nextTools("remove-music").includes("identify-speakers"));
    assert.ok(nextTools("remove-music").includes("edit-video"));
  });

  it("speaks plain text, never subtitles or data", () => {
    assert.deepEqual(compositionFor("speak").accepts, [".txt"]);
  });

  it("lists MD as a second name for plain text without adding a transcript format", () => {
    const { produces } = compositionFor("transcribe");
    assert.equal(produces[0], ".txt");
    assert.ok(produces.includes(".md"));
    assert.equal(transcriptFormat(undefined, "talk.md"), "text");
    const formats = produces.filter(suffix => suffix !== ".md").map(suffix => transcriptFormat(undefined, `talk${suffix}`));
    assert.deepEqual(formats.sort(), [...summaryOf("transcribe").jsonSchema.input.properties.format.enum].sort());
  });

  it("lists every explicit video destination for remove-music, including M4V", () => {
    const { accepts, produces } = compositionFor("remove-music");
    assert.equal(produces[0], ".wav");
    assert.deepEqual(new Set(produces.slice(1)), VIDEO_EXTS);
    const outputPath = join(tmpdir(), "voice.m4v");
    const plan = planOutputPaths({ absInput: join(tmpdir(), "clip.mp4"), outputPath });
    assert.equal(plan.copyVideo, true);
    assert.equal(plan.primaryTarget, outputPath);
    assert.ok(accepts.includes(".m4v"));
    assert.ok(compositionFor("transcribe").accepts.includes(".m4v"));
    assert.equal(defaultRemoveMusicOutputExt(".mov"), ".mp4");
    assert.equal(defaultRemoveMusicOutputExt(".m4v"), ".mp4");
    assert.equal(defaultRemoveMusicOutputExt(".mkv"), ".mkv");
    assert.equal(defaultRemoveMusicOutputExt(".webm"), ".webm");
    assert.equal(defaultRemoveMusicOutputExt(".wav"), ".wav");
    assert.throws(
      () => planOutputPaths({ absInput: join(tmpdir(), "clip.mp4"), outputPath: join(tmpdir(), "voice.xyz") }),
      (err) => /m4v/i.test(err.hint),
    );
  });

  it("keeps reframe analysis JSON beside the video and hands MP4 to captions", async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "td-composition-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const video = join(dir, "clip.mp4");
    await writeFile(video, "synthetic video identity");
    const analysis = { width: 640, height: 360, shots: [{ id: 0, start: 0, end: 1 }], tracks: [] };
    const sidecar = await writeExternalAnalysis(join(dir, "analysis.json"), analysis, await videoSource(video));
    assert.deepEqual((await readExternalAnalysis(sidecar, video)).analysis, analysis);
    const { produces, accepts } = compositionFor("reframe-video");
    assert.deepEqual(produces, [".mp4", extname(sidecar)]);
    assert.ok(!accepts.includes(".json"));
    const options = { steps: ["reframe-video", "add-captions"], outputDir: join(dir, "out") };
    const [item] = await planBatch({ ...options, inputs: [video] });
    assert.deepEqual(item.steps.map(step => extname(step.outputPath)), [".mp4", ".mp4"]);
    const [blocked] = await planBatch({ ...options, inputs: [sidecar] });
    assert.equal(blocked.issue, "unsupported_type");
  });

  it("matches the image types the tools name, without HEIC", () => {
    const named = { ".png": "PNG", ".jpg": "JPEG", ".jpeg": "JPEG", ".webp": "WebP", ".avif": "AVIF", ".tif": "TIFF", ".tiff": "TIFF", ".gif": "GIF" };
    for (const name of ["cutout", "upscale"]) {
      const { accepts } = compositionFor(name);
      assert.deepEqual([...accepts].sort(), Object.keys(named).sort());
      for (const suffix of accepts) assert.ok(IMAGE_TYPES.includes(named[suffix]), suffix);
      assert.ok(!accepts.includes(".heic"));
    }
  });

  it("covers every media type the catalog promises", () => {
    const token = /\b(WAV|MP3|M4A|AAC|OGG|OPUS|FLAC|MP4|M4V|MOV|WebM|MKV|PNG|JPEG|JPG|WebP|AVIF|TIFF|GIF)\b/gi;
    const toExts = (label) => ({
      WAV: [".wav"], MP3: [".mp3"], M4A: [".m4a"], AAC: [".aac"], OGG: [".ogg"], OPUS: [".opus"],
      FLAC: [".flac"], MP4: [".mp4"], M4V: [".m4v"], MOV: [".mov"], WEBM: [".webm"], MKV: [".mkv"],
      PNG: [".png"], JPEG: [".jpg", ".jpeg"], JPG: [".jpg", ".jpeg"], WEBP: [".webp"], AVIF: [".avif"],
      TIFF: [".tif", ".tiff"], GIF: [".gif"],
    }[label.toUpperCase()] ?? []);
    for (const name of NAMES) {
      const tool = summaryOf(name);
      const advertised = [
        tool.inputSummary, tool.input, tool.jsonSchema.input.properties.inputPath?.description,
      ].filter(Boolean).join("\n");
      const promised = advertised.match(token) ?? [];
      const accepts = compositionFor(name).accepts;
      for (const type of promised) {
        const exts = toExts(type);
        const accepted = exts.some((ext) => accepts.includes(ext));
        // H.264/AAC in encoder copy is a codec, not a .aac input.
        if (!accepted && type.toUpperCase() === "AAC" && !accepts.includes(".aac")) continue;
        assert.ok(accepted, `${name} advertises ${type} but compositionFor rejects it`);
      }
      if (promised.length) {
        for (const label of formatLabels(accepts)) {
          assert.match(advertised, new RegExp(`\\b${label}\\b`, "i"), `${name} composition accepts ${label} but catalog copy omits it`);
        }
      }
    }
    // Edit Video takes only the three containers it documents.
    assert.deepEqual(compositionFor("edit-video").accepts, [".mp4", ".mov", ".webm"]);
  });

  it("returns null for an unknown name", () => {
    for (const name of ["ocr", "", "clean_audio", "toString", "__proto__", undefined, null]) assert.equal(compositionFor(name), null);
  });

  it("is synchronous, plain JSON and safe to change", () => {
    for (const name of NAMES) {
      const contract = compositionFor(name);
      assert.deepEqual(JSON.parse(JSON.stringify(contract)), contract);
      contract.accepts.push(".exe");
      contract.next.push({ tool: "added" });
      contract.next[0].tool = "changed";
      assert.ok(!compositionFor(name).accepts.includes(".exe"));
      assert.ok(compositionFor(name).next.every((step) => !["added", "changed"].includes(step.tool)));
    }
    assert.deepEqual(compositionFor("clean-audio").accepts, compositionFor("transcribe").accepts);
  });
});
