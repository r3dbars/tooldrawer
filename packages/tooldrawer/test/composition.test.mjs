// The file contracts agents use to chain tools. No models, no network.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LOCAL_TOOLS } from "../src/catalog.mjs";
import { compositionFor } from "../src/core/composition.mjs";
import { IMAGE_TYPES } from "../src/core/image-error.mjs";
import { transcriptFormat } from "../src/core/transcript-format.mjs";

const NAMES = LOCAL_TOOLS.map((tool) => tool.cliName);
const summaryOf = (name) => LOCAL_TOOLS.find((tool) => tool.cliName === name);
const nextTools = (name) => compositionFor(name).next.map((step) => step.tool);

describe("tool composition", () => {
  it("covers the eleven catalog tools", () => {
    assert.deepEqual([...NAMES].sort(), [
      "add-captions", "clean-audio", "cutout", "edit-video", "find-moments",
      "identify-speakers", "reframe-video", "remove-music", "speak", "transcribe", "upscale",
    ]);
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
      assert.ok(contract.next.length);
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

  it("saves every transcript format under its own suffix", () => {
    const formats = compositionFor("transcribe").produces.map((suffix) => transcriptFormat(undefined, `talk${suffix}`));
    assert.deepEqual(formats.sort(), [...summaryOf("transcribe").jsonSchema.input.properties.format.enum].sort());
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
    for (const name of ["transcribe", "edit-video"]) {
      const promised = summaryOf(name).input.match(/\b(WAV|MP3|M4A|OGG|WebM|FLAC|MP4|MOV)\b/g);
      assert.ok(promised.length);
      for (const type of promised) assert.ok(compositionFor(name).accepts.includes(`.${type.toLowerCase()}`), `${name} ${type}`);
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
      contract.next[0].tool = "changed";
      assert.ok(!compositionFor(name).accepts.includes(".exe"));
      assert.notEqual(compositionFor(name).next[0].tool, "changed");
    }
    assert.deepEqual(compositionFor("clean-audio").accepts, compositionFor("transcribe").accepts);
  });
});
