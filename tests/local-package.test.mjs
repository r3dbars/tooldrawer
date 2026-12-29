// Fast checks for the package verifier's helpers (scripts/verify-local-package.mjs).
// No network and no model downloads; the verifier itself runs in CI
// (.github/workflows/local-package.yml).
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { LOCAL_TOOLS } from "../packages/tooldrawer/src/catalog.mjs";
import {
  classifyPrepareProbe,
  DEFAULT_BUDGETS,
  VIDEO_RUNTIME_FILES,
  coverageProblems,
  encodeWav16,
  evaluateBudget,
  parseWav,
  readTarGz,
  syntheticVoice,
  MAX_TARBALL_BYTES,
  tarballProblems,
  unexpectedHosts,
  versionProblems,
} from "./local-package/checks.mjs";
import { FIXTURES, REQUIRED_TOOLS } from "./local-package/fixtures.mjs";
import { StdioMcpClient } from "./local-package/stdio-client.mjs";
import { VIDEO, checkEditedVideo, checkEditedWords, checkReframedVideo, parseMp4, videoBlocker } from "./local-package/video.mjs";
import { launchError, pageError } from "../packages/tooldrawer/src/tools/edit-video.mjs";

const PRELOAD = fileURLToPath(new URL("./local-package/no-network.mjs", import.meta.url));

function tarGz(files) {
  const blocks = [];
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    const header = Buffer.alloc(512);
    header.write(name, 0, 100, "utf8");
    header.write("0000644\0", 100);
    header.write("0000000\0", 108);
    header.write("0000000\0", 116);
    header.write(data.length.toString(8).padStart(11, "0") + "\0", 124);
    header.write("00000000000\0", 136);
    header.write("        ", 148);
    header.write("0", 156);
    header.write("ustar\0" + "00", 257);
    let sum = 0;
    for (const byte of header) sum += byte;
    header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
    blocks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}

const GOOD_PACKAGE = {
  "package/package.json": JSON.stringify({
    name: "tooldrawer",
    version: "1.2.3",
    bin: { tooldrawer: "bin/tooldrawer.mjs" },
    exports: { ".": "./src/index.mjs" },
  }),
  "package/bin/tooldrawer.mjs": '#!/usr/bin/env node\nimport "../src/index.mjs";\n',
  "package/src/index.mjs": 'export * from "./tools/a.mjs";\nexport const later = () => import("./tools/a.mjs");\n',
  "package/src/tools/a.mjs": "export const a = 1;\n",
  "package/src/shared/model-files.json": "{}",
  "package/README.md": "# tooldrawer\n",
  "package/LICENSE": "MIT\n",
};

describe("tarball checks", () => {
  it("reads a packed tarball and accepts a well-formed package", () => {
    const entries = readTarGz(tarGz(GOOD_PACKAGE));
    assert.deepEqual(entries.map((entry) => entry.path).sort(), Object.keys(GOOD_PACKAGE).sort());
    assert.deepEqual(tarballProblems(entries), []);
    // Files can each be small enough and still add up to a slow install.
    assert.deepEqual(tarballProblems(entries, { packedBytes: MAX_TARBALL_BYTES }), []);
    assert.deepEqual(tarballProblems(entries, { packedBytes: MAX_TARBALL_BYTES + 1 }), ["The tarball is 15728641 bytes, over the 15728640-byte limit."]);
  });

  it("flags tests, secrets, weights, missing imports and a broken bin", () => {
    const entries = readTarGz(tarGz({
      ...GOOD_PACKAGE,
      "package/bin/tooldrawer.mjs": "console.log(1)\n",
      "package/src/index.mjs": 'import "./gone.mjs";\n',
      "package/test/cli.test.mjs": "",
      "package/.env": "TOKEN=x",
      "package/model.onnx": "x",
    }));
    const problems = tarballProblems(entries).join("\n");
    assert.match(problems, /lacks a "#!\/usr\/bin\/env node"/);
    assert.match(problems, /imports \.\/gone\.mjs/);
    assert.match(problems, /test\/cli\.test\.mjs looks like test files/);
    assert.match(problems, /\.env looks like secrets/);
    assert.match(problems, /model\.onnx looks like model weights/);
  });

  it("flags oversized files and missing exports targets", () => {
    const pkg = JSON.parse(GOOD_PACKAGE["package/package.json"]);
    const entries = readTarGz(tarGz({
      ...GOOD_PACKAGE,
      "package/package.json": JSON.stringify({ ...pkg, exports: { ".": "./src/index.mjs", "./mcp": "./src/mcp.mjs" } }),
      "package/src/big.js": "x".repeat(2048),
    }));
    const problems = tarballProblems(entries, { maxFileBytes: 1024 }).join("\n");
    assert.match(problems, /exports target \.\/src\/mcp\.mjs is missing/);
    assert.match(problems, /src\/big\.js is 2048 bytes/);
  });
});

describe("bundled dependencies", () => {
  const pkg = { ...JSON.parse(GOOD_PACKAGE["package/package.json"]), bundleDependencies: ["@example/kit"] };
  const base = { ...GOOD_PACKAGE, "package/package.json": JSON.stringify(pkg) };
  const kit = "package/node_modules/@example/kit";
  const problems = (files) => tarballProblems(readTarGz(tarGz(files)));

  it("refuses to pack when a bundled dependency or one of its dependencies is missing", async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), "td-prepack-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const cwd = path.join(root, "packages/tooldrawer");
    const manifest = await readFile(new URL("../packages/tooldrawer/package.json", import.meta.url), "utf8");
    const { dependencies, bundleDependencies: [bundled] } = JSON.parse(manifest);
    // Exercise the real prepack script with only package metadata and a stand-in build.
    await mkdir(path.join(root, "scripts"));
    await writeFile(path.join(root, "scripts/build-video-cli.mjs"), "");
    const dependency = async (name, version, requires = {}) => {
      const dir = path.join(cwd, "node_modules", name);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, "package.json"), JSON.stringify({ name, version, dependencies: requires }));
      return dir;
    };
    for (const [name, version] of Object.entries(dependencies)) {
      await dependency(name, version, name === bundled ? { "example-child": "1.0.0" } : {});
    }
    const child = await dependency("example-child", "1.0.0");
    await writeFile(path.join(cwd, "package.json"), manifest);
    const pack = () => spawnSync("npm", ["pack", "--offline", "--dry-run", "--foreground-scripts"], {
      cwd, encoding: "utf8", shell: process.platform === "win32",
    });
    const complete = pack();
    assert.equal(complete.status, 0, complete.stderr);
    await rm(child, { recursive: true });
    const incomplete = pack();
    assert.equal(incomplete.status, 1, incomplete.stderr);
    assert.match(incomplete.stderr, /example-child/);
    await rm(path.join(cwd, "node_modules", bundled), { recursive: true });
    const missing = pack();
    assert.equal(missing.status, 1, missing.stderr);
    assert.ok(missing.stderr.includes(bundled), missing.stderr);
  });

  it("accepts a bundled dependency with its license", () => {
    assert.deepEqual(problems({ ...base, [`${kit}/package.json`]: "{}", [`${kit}/LICENSE`]: "MIT\n" }), []);
  });

  it("flags a missing bundle, a missing license and node_modules nobody declared", () => {
    assert.deepEqual(problems(base), ["@example/kit is not bundled. Run npm ci in the package before packing."]);
    assert.deepEqual(problems({ ...base, [`${kit}/package.json`]: "{}" }), ["node_modules/@example/kit ships without its license file."]);
    assert.match(problems({ ...GOOD_PACKAGE, [`${kit}/package.json`]: "{}" }).join("\n"), /looks like node_modules/);
  });
});

describe("video runtime in the tarball", () => {
  const runtime = "package/src/video-runtime/";
  const good = {
    ...GOOD_PACKAGE,
    "package/src/tools/edit-video.mjs": "export const editVideo = 1;\n",
    ...Object.fromEntries(VIDEO_RUNTIME_FILES.map((name) => [runtime + name, "export {};\n"])),
    [runtime + "ort-wasm-simd-threaded.wasm"]: "\0asm" + "x".repeat(2 * 1024 * 1024),
    [runtime + "ort-wasm-simd-threaded.jspi.wasm"]: "\0asm" + "x".repeat(2 * 1024 * 1024),
    [runtime + "edit-video.txt"]: "Transformers.js (Apache-2.0)\nONNX Runtime (MIT)\nMediabunny (MPL-2.0)\nPermission is hereby granted, free of charge\n",
    [runtime + "apache.txt"]: "Apache License\n   Version 2.0, January 2004\n",
    [runtime + "mediabunny.txt"]: "Mozilla Public License Version 2.0\n",
    [runtime + "reframe-video.txt"]: "Reframe Video: model and library notices\nCopyright (c) 2020 Example Author\n",
  };
  const problems = (files) => tarballProblems(readTarGz(tarGz(files)));
  const without = (...names) => Object.fromEntries(Object.entries(good).filter(([name]) => !names.includes(name)));

  it("accepts a built runtime, whose one large file is the WebAssembly", () => {
    assert.deepEqual(problems(good), []);
    assert.match(problems({ ...good, [runtime + "worker.js"]: "x".repeat(2 * 1024 * 1024) }).join("\n"), /worker\.js is \d+ bytes, over the 1048576-byte limit/);
    assert.match(problems({ ...good, [runtime + "ort-wasm-simd-threaded.wasm"]: "\0asm" + "x".repeat(17 * 1024 * 1024) }).join("\n"), /\.wasm is \d+ bytes, over the 16777216-byte limit/);
  });

  it("flags a pack made without the build", () => {
    const bare = Object.fromEntries(Object.entries(good).filter(([name]) => !name.startsWith(runtime)));
    const found = problems(bare).join("\n");
    for (const name of VIDEO_RUNTIME_FILES) assert.ok(found.includes(`src/video-runtime/${name} is missing`), found);
  });

  it("flags one missing file, an empty file, a damaged WebAssembly file and anything extra", () => {
    assert.deepEqual(problems(without(runtime + "agent.js")), ["src/video-runtime/agent.js is missing. Build the video runtime before packing."]);
    assert.deepEqual(problems({ ...good, [runtime + "worker.js"]: "" }), ["src/video-runtime/worker.js is empty."]);
    assert.match(problems({ ...good, [runtime + "ort-wasm-simd-threaded.wasm"]: "<html>" }).join("\n"), /is not WebAssembly/);
    const extra = problems({ ...good, [runtime + "silero.onnx"]: "x", [runtime + "weights.dat"]: "x" }).join("\n");
    assert.match(extra, /silero\.onnx looks like model weights/);
    assert.match(extra, /weights\.dat is not part of the video runtime/);
  });

  it("asks for every bundled project's license notice", () => {
    assert.match(problems(without(runtime + "edit-video.txt")).join("\n"), /no license notice for Transformers\.js[^]*no license notice for ONNX Runtime/);
    assert.deepEqual(problems(without(runtime + "mediabunny.txt")), ["src/video-runtime/ ships without the license text for Mediabunny."]);
    assert.deepEqual(problems(without(runtime + "apache.txt")), ["src/video-runtime/ ships without the license text for Transformers.js."]);
    assert.deepEqual(problems(without(runtime + "reframe-video.txt")), ["src/video-runtime/ has no license notice for the Reframe Video models."]);
  });
});

describe("model hosts", () => {
  const url = "https://huggingface.co/example/model/resolve/abc/model.onnx", wheel = "https://files.example.org/a.whl";
  const pinned = [{ url, redirects: ".hf.co" }, { url: wheel, redirects: null }];
  const unexpected = (entries) => unexpectedHosts(entries.map(([pid, kind, target]) => ({ pid, kind, target })), { allowedHosts: new Set(["models.example.com"]), pinned });

  it("lets a process that fetched a pinned file use its host and its CDN", () => {
    assert.deepEqual(unexpected([[1, "fetch", url], [1, "dns", "huggingface.co"], [1, "fetch", "https://cdn.hf.co/x"], [1, "socket", "cdn.hf.co:443"],
      [2, "fetch", wheel], [2, "socket", "files.example.org:443"], [3, "fetch", "https://models.example.com/v1/x"]]), []);
  });

  it("flags another process, an unpinned address and a host that only looks right", () => {
    assert.deepEqual(unexpected([[1, "fetch", url], [2, "socket", "huggingface.co:443"]]), ["huggingface.co"]);
    assert.deepEqual(unexpected([[1, "fetch", url + "?other"]]), ["huggingface.co"]);
    assert.deepEqual(unexpected([[1, "fetch", url], [1, "fetch", "https://nothf.co/x"], [1, "socket", "files.example.org:443"]]), ["nothf.co", "files.example.org"]);
    assert.deepEqual(unexpected([[2, "fetch", wheel], [2, "fetch", "https://cdn.hf.co/x"]]), ["cdn.hf.co"]);
  });
});

describe("Edit Video on this computer", () => {
  it("requires the right offline error for each video engine", async t => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "td-video-refusal-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const native = { ffprobe: true, h264: true, aac: true, captions: true };
    for (const name of ["edit-video", "add-captions"]) {
      const fixture = FIXTURES.find(f => f.cliName === name);
      const fallback = fixture.blocker("no_mp4", { native });
      const refused = fixture.blocker("no_mp4", {});
      assert.equal(fallback.fallback, true);
      assert.equal(refused.fallback, false);
      assert.equal(fallback.runs, true, "FFmpeg can save here, so the exports must be tested");
      assert.equal(refused.runs, false);
      assert.equal(fixture.blocker("missing", { native }).runs, true);
      assert.equal(fixture.blocker("missing", {}).runs, false, "a missing FFmpeg is still a gap");
      for (const part of ["ffprobe", "h264", "aac"]) assert.equal(fixture.blocker("no_mp4", { native: { ...native, [part]: false, captions: false } }).runs, false, part);
      assert.equal(fixture.blocker("no_mp4", { native: { ...native, captions: false } }).fallback, name === "edit-video");
      const check = (blocker, error) => fixture.refusal({
        dir, state: { updateMp4: path.join(dir, "update.mp4") },
        async cli(args, { expectExit }) {
          assert.equal(args[0], name);
          assert.ok(args.includes("--offline"));
          assert.equal(expectExit, blocker.fallback ? 3 : 4);
          return { json: { ok: false, error } };
        },
      }, blocker);
      const miss = { code: "network_error", message: "Model missing, offline mode is on.",
        hint: "Run `tooldrawer cache prepare " + name + "` while online." };
      const unsupported = { code: "unsupported", message: "This browser cannot save an MP4.", hint: "Use Mac or Windows." };
      await check(fallback, miss);
      await check(refused, unsupported);
      await assert.rejects(check(fallback, unsupported), /network_error/);
      await assert.rejects(check(refused, miss), /unsupported/);
      await assert.rejects(check(fallback, { ...miss, message: "Connection reset" }), /offline/);
      await assert.rejects(check(fallback, { ...miss, hint: "Run `tooldrawer cache prepare speak`" }), /cache command/);
      await assert.rejects(check(refused, { ...unsupported, message: "Unsupported input" }), /MP4/);
    }
  });

  it("checks actual encoder support and refuses an inconclusive probe", () => {
    const fit = FIXTURES.find(f => f.cliName === "reframe-video"), cut = FIXTURES.find(f => f.cliName === "edit-video");
    assert.equal(fit.blocker("no_mp4", { canReframeAac: true }), null, "the test clip already has AAC sound");
    assert.ok(cut.blocker("no_mp4", { canReframeAac: true }));
    assert.ok(fit.blocker("no_mp4", {}));
    assert.equal(fit.blocker("no_mp4", {}).runs, false);
    assert.equal(fit.blocker("missing", {}).runs, false);
    assert.equal(fit.blocker("missing", { native: { speakerTracking: true } }).runs, true);
    assert.equal(fit.blocker("ready", {}), null);
    assert.equal(videoBlocker("ready"), null);
    assert.throws(() => videoBlocker("failed"), /Could not determine/);
    assert.throws(() => videoBlocker(undefined), /Could not determine/);
    for (const chrome of ["missing", "no_mp4"]) {
      const { reason } = videoBlocker(chrome);
      assert.equal(typeof reason, "string", chrome);
      assert.ok(reason.length, chrome);
    }
    // The CI log must say which step failed. The check still fails.
    for (const fixture of [fit, cut]) {
      assert.throws(() => fixture.blocker("failed", { reason: "start_timeout", ms: 60012 }), /Could not determine.*failed \(start_timeout after 60012 ms\)/);
      assert.throws(() => fixture.blocker("failed", { reason: "start_failed", ms: 812, chromeExit: 21 }), /start_failed after 812 ms, Chrome exit code 21/);
    }
    const said = (error) => {
      assert.equal(error.code, "unsupported");
      assert.equal(error.exitCode, 4);
      return `${error.message} ${error.hint}`;
    };
    assert.match(said(launchError(Error("Chromium distribution 'chrome' is not found at /x"))), videoBlocker("missing").says);
    const message = "This browser cannot save an MP4 video. Use Google Chrome on a Mac or Windows computer.";
    assert.match(said(pageError({ message, code: "not_supported", plain: true })), videoBlocker("no_mp4").says);
  });
});

describe("edited video checks", () => {
  // Enough of an MP4 for the reader: one chunk per track, every sample the same size.
  const box = (type, ...parts) => {
    const body = Buffer.concat(parts), head = Buffer.alloc(8);
    head.writeUInt32BE(8 + body.length);
    head.write(type, 4, "latin1");
    return Buffer.concat([head, body]);
  };
  const u32 = (...values) => Buffer.concat(values.map((value) => { const out = Buffer.alloc(4); out.writeUInt32BE(value); return out; }));
  function mp4({ seconds = 8.5, codec = "avc1", fps = 24, at = 0, width = VIDEO.width, height = VIDEO.height } = {}) {
    const ftyp = box("ftyp", Buffer.from("isom"), u32(0)), mdat = box("mdat", Buffer.alloc(4096));
    const track = (handler, entryType, samples, scale, ticks) => {
      const entry = Buffer.alloc(28 + 50);
      entry.writeUInt16BE(width, 24);
      entry.writeUInt16BE(height, 26);
      return box("trak", box("mdia", box("mdhd", u32(0, 0, 0, scale, samples * ticks, 0)), box("hdlr", u32(0, 0), Buffer.from(handler), u32(0, 0, 0)),
        box("minf", box("stbl", box("stsd", u32(0, 1), box(entryType, entry)), box("stts", u32(0, 1, samples, ticks)),
          box("stsc", u32(0, 1, 1, samples, 1)), box("stsz", u32(0, 1, samples)), box("stco", u32(0, 1, ftyp.length + 8 + at))))));
    };
    const moov = box("moov", track("vide", codec, Math.round(seconds * fps), fps, 1), track("soun", "mp4a", Math.round(seconds * 48000 / 1024), 48000, 1024));
    return Buffer.concat([ftyp, mdat, moov]);
  }
  const result = (change) => ({ tool: "edit-video", originalDurationSec: 11.137, durationSec: 8.5, removedSec: 2.637, fillerCuts: 2, pauseCuts: 1, held: 0, ...change });

  it("reads both sample tables at the test video duration", async () => {
    const { tracks, durationSec } = parseMp4(mp4({ seconds: VIDEO.durationSec }));
    assert.ok(Math.abs(durationSec - VIDEO.durationSec) < 0.05, `lasts ${durationSec}`);
    assert.deepEqual(tracks.map(({ kind, codec }) => [kind, codec]), [["video", "avc1"], ["audio", "mp4a"]]);
    assert.deepEqual([tracks[0].width, tracks[0].height, tracks[0].samples], [VIDEO.width, VIDEO.height, VIDEO.frames]);
  });

  it("accepts a good edit", () => {
    assert.equal(checkEditedVideo(result(), mp4()).durationSec, 8.5);
    assert.ok(checkEditedVideo(result({ durationSec: 10.2, removedSec: 0.937, pauseCuts: 0 }), mp4({ seconds: 10.2 }), { pauses: false }));
  });

  it("rejects an unedited copy, wrong counts, lost words and a file that differs from the report", () => {
    const rejects = (pattern, change, file, asked) => assert.throws(() => checkEditedVideo(result(change), mp4(file), asked), pattern);
    rejects(/fillerCuts/, { fillerCuts: 0 });
    rejects(/pauseCuts/, { pauseCuts: 4 });
    rejects(/must be 0/, {}, {}, { fillers: false });
    rejects(/expected at least/, { durationSec: 11.137, removedSec: 0 }, { seconds: 11.137 });
    rejects(/shorter than the words/, { durationSec: 5, removedSec: 6.137 }, { seconds: 5 });
    rejects(/but the file lasts/, {}, { seconds: 10 });
    rejects(/is not 11\.137/, { removedSec: 1.5 });
    rejects(/H\.264/, {}, { codec: "vp09" });
    rejects(/changed size/, {}, { width: 100 });
    rejects(/frames a second/, {}, { fps: 4 });
  });

  it("accepts a vertical copy, and rejects a wide one, a cut one and a report that differs from the file", () => {
    const tall = { seconds: VIDEO.durationSec, width: 720, height: 1280 };
    const good = { tool: "reframe-video", width: 720, height: 1280, originalWidth: VIDEO.width, originalHeight: VIDEO.height,
      durationSec: VIDEO.durationSec, shots: 1, speakerCuts: 0, layout: "follow", wholePictureScenes: 0 };
    assert.equal(checkReframedVideo(good, mp4(tall)).layout, "follow");
    const fit = { ...good, layout: "fit", wholePictureScenes: 1 };
    assert.equal(checkReframedVideo(fit, mp4(tall), { layout: "fit" }).layout, "fit");
    const rejects = (pattern, change, file, options) => assert.throws(() => checkReframedVideo({ ...good, ...change }, mp4({ ...tall, ...file }), options), pattern);
    rejects(/not 720 x 1280/, {}, { width: VIDEO.width, height: VIDEO.height });
    rejects(/reported size/, { width: 1080, height: 1920 });
    rejects(/original's size/, { originalWidth: 270 });
    rejects(/expected 11\.137/, {}, { seconds: 8 });
    rejects(/expected 11\.137/, { durationSec: 8 });
    rejects(/frames, expected/, {}, { fps: 12 });
    rejects(/H\.264/, {}, { codec: "vp09" });
    rejects(/expected kind/, { layout: "fit", wholePictureScenes: 1 });
    rejects(/expected kind/, {}, {}, { layout: "fit" });
    rejects(/scene counts/, { wholePictureScenes: 1 });
  });

  it("rejects a cut off file and samples outside the media data", () => {
    assert.throws(() => parseMp4(mp4().subarray(0, -10)), /runs past the end/);
    assert.throws(() => parseMp4(mp4({ at: 4090 })), /outside the media data/);
    assert.throws(() => parseMp4(Buffer.from("RIFF0000WAVE")), /MP4/);
  });

  it("hears lost words and ums that stayed", () => {
    const text = "Quick update before Friday. The launch is still on track, but I need two more days for testing. Can we move the review to Tuesday?";
    checkEditedWords(text, { fillerCuts: 2 });
    checkEditedWords("Um, " + text, { fillerCuts: 1 });
    assert.throws(() => checkEditedWords("Um, " + text, { fillerCuts: 2 }), /can be heard/);
    assert.throws(() => checkEditedWords(text.replace("Friday", ""), { fillerCuts: 2 }), /lost words/);
  });
});

describe("version checks", () => {
  it("passes when every version agrees", () => {
    const serverJson = { version: "1.2.3", packages: [{ registryType: "npm", identifier: "tooldrawer", version: "1.2.3" }] };
    assert.deepEqual(versionProblems({ packageVersion: "1.2.3", rootVersion: "1.2.3", serverJson }), []);
  });

  it("names each mismatch", () => {
    const serverJson = { version: "1.2.4", packages: [{ registryType: "npm", identifier: "tooldrawer", version: "1.2.2" }] };
    const problems = versionProblems({ packageVersion: "1.2.3", rootVersion: "1.2.0", serverJson });
    assert.equal(problems.length, 3);
  });
});

describe("tool coverage", () => {
  it(`the catalog keeps the ${REQUIRED_TOOLS.length} required tools and every tool has a fixture`, () => {
    assert.deepEqual(coverageProblems(LOCAL_TOOLS, FIXTURES, REQUIRED_TOOLS), []);
  });

  it("asks for a fixture when a tool is added", () => {
    const added = [...LOCAL_TOOLS, { cliName: "new-tool", mcpName: "new_tool" }];
    assert.match(coverageProblems(added, FIXTURES, REQUIRED_TOOLS).join("\n"), /new-tool \(new_tool\) has no fixture/);
  });

  it("fails when a required tool disappears", () => {
    const without = LOCAL_TOOLS.filter((tool) => tool.mcpName !== "speak");
    assert.match(coverageProblems(without, FIXTURES, REQUIRED_TOOLS).join("\n"), /Required tool speak is missing/);
  });

  it("classifies offline prepare probes", () => {
    assert.equal(classifyPrepareProbe(0, { ok: true }).kind, "bundled");
    assert.equal(classifyPrepareProbe(2, { ok: false, error: { code: "invalid_input" } }).kind, "not-preparable");
    assert.equal(classifyPrepareProbe(3, { ok: false, error: { code: "network_error" } }).kind, "download");
    assert.equal(classifyPrepareProbe(1, { ok: false, error: { code: "runtime_error" } }).kind, "unexpected");
  });
});

describe("budgets and audio helpers", () => {
  it("scales budgets, shares them across labels and ignores unknown keys", () => {
    assert.deepEqual(evaluateBudget("cli.version", 900, { budgets: { "cli.version": 750 }, scale: 1 }).ok, false);
    assert.deepEqual(evaluateBudget("cli.version", 900, { budgets: { "cli.version": 750 }, scale: 1.5 }).ok, true);
    assert.equal(evaluateBudget("warm:speak", 10, { budgets: { warm: 5 } }).budget, 5);
    assert.equal(evaluateBudget("speak.rtf", 2.5, { budgets: { "speak.rtf": 2 }, scale: 1.5 }).budget, 3);
    assert.equal(evaluateBudget("unknown.key", 1e9).ok, true);
  });

  it("limits and times every command, and no other", async () => {
    const commands = LOCAL_TOOLS.map((tool) => `${tool.cliName}.cli`).sort();
    assert.deepEqual(Object.keys(DEFAULT_BUDGETS).filter((key) => key.endsWith(".cli")).sort(), commands);
    const fixtures = await readFile(new URL("./local-package/fixtures.mjs", import.meta.url), "utf8");
    const timed = [...fixtures.matchAll(/budget: "([^"]+\.cli)"/g)].map(([, key]) => key).sort();
    assert.deepEqual(timed, commands);
  });

  it("round-trips a WAV", () => {
    const samples = syntheticVoice(16000, 0.5);
    const wav = parseWav(encodeWav16(samples, 16000));
    assert.equal(wav.sampleRate, 16000);
    assert.equal(wav.sampleCount, samples.length);
    assert.ok(wav.rms > 0.05);
  });
});

function runNode(args, env) {
  return new Promise((resolve) => {
    execFile(process.execPath, args, { env: { ...process.env, ...env } }, (error, stdout, stderr) =>
      resolve({ code: error?.code ?? 0, stdout, stderr }));
  });
}

describe("network guard preload", () => {
  let dir;
  let server;
  let port;
  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "td-net-guard-"));
    server = createServer((req, res) => res.end("ok"));
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = server.address().port;
  });
  after(async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  });

  const probe = (port) => `
    import http from "node:http";
    import { Worker } from "node:worker_threads";
    const listener = http.createServer();
    await new Promise((resolve, reject) => listener.on("error", reject).listen(0, "127.0.0.1", resolve));
    listener.close();
    const out = {};
    out.fetch = await fetch("http://127.0.0.1:${port}/").then((r) => r.text(), (e) => "blocked");
    out.http = await new Promise((resolve) => http.get("http://127.0.0.1:${port}/", (r) => { r.resume(); r.on("end", () => resolve("ok")); }).on("error", () => resolve("blocked")));
    out.worker = await new Promise((resolve) => {
      const w = new Worker("fetch('http://127.0.0.1:${port}/').then(r => r.text(), () => 'blocked').then(async (v) => (await import('node:worker_threads')).parentPort.postMessage(v))", { eval: true });
      w.once("message", (v) => { resolve(v); w.terminate(); });
    });
    console.log(JSON.stringify(out));
  `;

  it("blocks fetch, sockets and worker threads, and logs each attempt", async () => {
    const log = path.join(dir, "block.jsonl");
    const { stdout, stderr } = await runNode(["--input-type=module", "-e", probe(port)], {
      NODE_OPTIONS: `--import=${pathToFileURL(PRELOAD).href}`,
      TD_VERIFY_NET_LOG: log,
      TD_VERIFY_NET_MODE: "block",
    });
    assert.ok(stdout.trim(), stderr);
    assert.deepEqual(JSON.parse(stdout), { fetch: "blocked", http: "blocked", worker: "blocked" }, stderr);
    const kinds = (await readFile(log, "utf8")).trim().split("\n").map((line) => JSON.parse(line).kind);
    assert.ok(kinds.filter((kind) => kind === "fetch").length >= 2, `log: ${kinds}`);
    assert.ok(kinds.includes("socket"), `log: ${kinds}`);
  });

  it("observe mode lets connections through and records them", async () => {
    const log = path.join(dir, "observe.jsonl");
    const { stdout, stderr } = await runNode(["--input-type=module", "-e", probe(port)], {
      NODE_OPTIONS: `--import=${pathToFileURL(PRELOAD).href}`,
      TD_VERIFY_NET_LOG: log,
      TD_VERIFY_NET_MODE: "observe",
    });
    assert.ok(stdout.trim(), stderr);
    assert.deepEqual(JSON.parse(stdout), { fetch: "ok", http: "ok", worker: "ok" }, stderr);
    const entries = (await readFile(log, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    assert.ok(entries.every((entry) => entry.mode === "observe"));
    assert.ok(entries.some((entry) => entry.target.includes(`127.0.0.1:${port}`)));
  });
});

describe("stdio MCP client", () => {
  let dir;
  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "td-stdio-client-"));
  });
  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("initializes, calls a tool, records stdout noise and closes on stdin end", async () => {
    const server = path.join(dir, "server.mjs");
    await writeFile(server, `
      import readline from "node:readline";
      const rl = readline.createInterface({ input: process.stdin });
      const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
      rl.on("line", (line) => {
        const m = JSON.parse(line);
        if (m.method === "initialize") {
          process.stdout.write("debug: not json\\n");
          send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fake", version: "0.0.1" } } });
          send({ jsonrpc: "2.0", id: 99, method: "roots/list" });
        } else if (m.method === "tools/list") {
          send({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "echo", inputSchema: { type: "object" } }] } });
        } else if (m.method === "tools/call") {
          send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: m.params.arguments.say }] } });
        } else if (m.id === 99) {
          send({ jsonrpc: "2.0", method: "notifications/message", params: { declined: m.error?.code } });
        }
      });
      rl.on("close", () => process.exit(0));
    `);
    const client = new StdioMcpClient({ command: process.execPath, args: [server] }).start();
    const init = await client.initialize();
    assert.equal(init.serverInfo.name, "fake");
    assert.deepEqual((await client.listTools()).map((tool) => tool.name), ["echo"]);
    const reply = await client.callTool("echo", { say: "hello" });
    assert.equal(reply.content[0].text, "hello");
    assert.deepEqual(client.stdoutNoise, ["debug: not json"]);
    const exit = await client.close();
    assert.equal(exit.code, 0);
    assert.equal(exit.forced, false);
  });
});
