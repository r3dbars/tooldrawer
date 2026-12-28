// One batch step: the options each tool gets, what comes back, and every way a
// step must fail instead of claiming a file. Stand-in tools replace the models;
// clean-audio also runs for real, because its model ships with the package.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { LOCAL_TOOLS } from "../src/catalog.mjs";
import { executeStep } from "../src/core/batch-execute.mjs";
import { compositionFor } from "../src/core/composition.mjs";
import { runBatch } from "../src/core/batch.mjs";
import { wavHeader } from "../src/shared/encode-wav.js";

delete process.env.TOOLDRAWER_DIAGNOSTICS;
const MODULE = fileURLToPath(new URL("../src/core/batch-execute.mjs", import.meta.url));
const EXT = {
  speak: "wav", transcribe: "srt", cutout: "png", "clean-audio": "wav", upscale: "png",
  "edit-video": "mp4", "add-captions": "mp4", "reframe-video": "mp4",
  "find-moments": "json", "identify-speakers": "json", "remove-music": "wav",
};
const invalid = (message) => ({ code: "invalid_input", message });

async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), "td-batch-step-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = join(dir, "input.txt");
  await writeFile(input, "Hello from the workshop.");
  return { dir, input };
}

// A tool that saves `body` and claims `bytes`.
function standIn(tool, { body = "saved", bytes = body?.length, extra, before } = {}) {
  const calls = [];
  return {
    calls,
    loaders: { [tool]: async () => async (options) => {
      calls.push(options);
      await before?.(options);
      if (body !== null) await writeFile(options.outputPath, body, { flag: "wx" });
      return { tool, bytes, sha256: "abc", ...extra };
    } },
  };
}

test("covers every tool in the catalog with its default settings", async (t) => {
  const { dir, input } = await folder(t);
  const names = LOCAL_TOOLS.map((tool) => tool.cliName);
  for (const tool of Object.keys(EXT)) assert.ok(names.includes(tool), tool);
  for (const tool of names) {
    const ext = EXT[tool] ?? compositionFor(tool).produces[0].slice(1);
    const fake = standIn(tool), outputPath = join(dir, `${tool}.${ext}`), { signal } = new AbortController();
    const result = await executeStep({ tool, outputPath }, { inputPath: input, offline: true, signal }, fake.loaders);
    assert.equal(result.path, outputPath);
    const { onProgress, ...options } = fake.calls[0];
    assert.equal(typeof onProgress, "function");
    assert.deepEqual(options, {
      outputPath, offline: true, overwrite: false, signal,
      ...(tool === "speak" ? { text: "Hello from the workshop." } : { inputPath: input }),
      ...(tool === "transcribe" && { format: "srt" }),
      ...(tool === "edit-video" && { removeFillers: true, shortenPauses: true }),
    }, tool);
  }
});

test("uses only the settings for the current step and checks scripts before captioning", async (t) => {
  const { dir, input } = await folder(t);
  for (const [tool, setting, expected] of [
    ["speak", { voice: "bf_emma" }, { voice: "bf_emma" }],
    ["edit-video", { keepPauses: true }, { shortenPauses: false, removeFillers: true }],
    ["upscale", { width: 720 }, { width: 720 }],
    ["cutout", { solidBackground: true }, { solidBackground: true }],
  ]) {
    const fake = standIn(tool);
    await executeStep({ tool, ...setting, outputPath: join(dir, tool + "." + EXT[tool]) }, { inputPath: input }, fake.loaders);
    for (const [key, value] of Object.entries(expected)) assert.equal(fake.calls[0][key], value);
  }
  const fake = standIn("transcribe");
  const step = { tool: "transcribe", outputPath: join(dir, "caption.srt") };
  await assert.rejects(executeStep(step, {
    inputPath: input, script: { path: input, sha256: "0".repeat(64) },
  }, fake.loaders), /script changed/);
  assert.equal(fake.calls.length, 0);
});

test("returns counts, not the transcript", async (t) => {
  const { dir, input } = await folder(t);
  const text = "private words ".repeat(5000);
  const extra = { text, srt: text, vtt: text, segments: [{ start: 0, end: 1, text }], durationSec: 9 };
  for (const format of ["text", "srt", "vtt", "json"]) {
    const fake = standIn("transcribe", { extra });
    const result = await executeStep({ tool: "transcribe", outputPath: join(dir, `${format}-out`), format }, { inputPath: input }, fake.loaders);
    assert.equal(fake.calls[0].format, format);
    assert.deepEqual([result.format, result.segments, result.durationSec], [format, 1, 9]);
    assert.doesNotMatch(JSON.stringify(result), /private words/);
  }
});

test("refuses a bad step before the tool runs", async (t) => {
  const { dir, input } = await folder(t);
  const taken = join(dir, "taken.wav");
  await writeFile(taken, "keep me");
  const at = (name) => join(dir, name);
  for (const [step, message, inputPath = input] of [
    [undefined, /Unknown tool/],
    [{ tool: "constructor", outputPath: at("a.wav") }, /Unknown tool/],
    [{ tool: "transcribe" }, /no output path/],
    [{ tool: "speak", outputPath: " " }, /no output path/],
    [{ tool: "speak", outputPath: at("a") }, /needs its file type/],
    [{ tool: "speak", outputPath: at("a.mp3") }, /saves WAV files/],
    [{ tool: "speak", outputPath: at("a.wav"), format: "srt" }, /no format option/],
    [{ tool: "transcribe", outputPath: at("a.txt"), format: "docx" }, /Unsupported output format/],
    [{ tool: "speak", outputPath: taken }, /already exists/],
    [{ tool: "transcribe", outputPath: input }, /is the input file/],
    [{ tool: "transcribe", outputPath: at("a.txt") }, /File not found/, at("missing.wav")],
  ]) {
    const fake = standIn(step?.tool ?? "speak");
    await assert.rejects(executeStep(step, { inputPath }, fake.loaders), invalid(message));
    assert.equal(fake.calls.length, 0);
  }
  assert.equal(await readFile(taken, "utf8"), "keep me");
});

test("a batch names the missing extension without returning a local path", async (t) => {
  const { dir, input } = await folder(t);
  for (const [tool, ext] of [["clean-audio", ".wav"], ["identify-speakers", ".json"], ["remove-music", ".wav"]]) {
    const step = { tool, outputPath: join(dir, "unshared-name") };
    await assert.rejects(executeStep(step, { inputPath: input }, standIn(tool).loaders), err =>
      err.code === "invalid_input" && err.hint.includes(ext) && !JSON.stringify(err).includes("unshared-name"));
  }
});

test("speak reads UTF-8 text only", async (t) => {
  const { dir } = await folder(t);
  const script = join(dir, "script.txt"), step = { tool: "speak", outputPath: join(dir, "a.wav") }, fake = standIn("speak");
  for (const [bytes, message] of [[Buffer.from([0xff, 0xfe, 0x48, 0x00]), /not a UTF-8/], [Buffer.alloc(200_000, 97), /too long/]]) {
    await writeFile(script, bytes);
    await assert.rejects(executeStep(step, { inputPath: script }, fake.loaders), invalid(message));
  }
  assert.equal(fake.calls.length, 0);
  await writeFile(script, "\ufeffCafé at noon.");
  await executeStep(step, { inputPath: script }, fake.loaders);
  assert.equal(fake.calls[0].text, "Café at noon.");
});

test("a missing or short file is a failure", async (t) => {
  const { dir, input } = await folder(t);
  for (const [name, options] of [["none", { body: null, bytes: 5 }], ["short", { bytes: 99 }], ["silent", { bytes: undefined }]]) {
    const { loaders } = standIn("cutout", options);
    // A default parameter turns undefined back into the length, so drop the count by hand.
    const load = name === "silent" ? { cutout: async () => async (o) => { await writeFile(o.outputPath, "x"); } } : loaders;
    await assert.rejects(executeStep({ tool: "cutout", outputPath: join(dir, `${name}.png`) }, { inputPath: input }, load), /missing or incomplete/);
  }
});

test("a stop ends the step, unless its file is already saved", async (t) => {
  const { dir, input } = await folder(t);
  const early = standIn("cutout");
  await assert.rejects(executeStep({ tool: "cutout", outputPath: join(dir, "a.png") },
    { inputPath: input, signal: AbortSignal.abort() }, early.loaders), { name: "AbortError" });
  assert.equal(early.calls.length, 0);

  const during = new AbortController();
  const stopped = standIn("cutout", { before: ({ signal }) => { during.abort(); signal.throwIfAborted(); } });
  await assert.rejects(executeStep({ tool: "cutout", outputPath: join(dir, "b.png") },
    { inputPath: input, signal: during.signal }, stopped.loaders), { name: "AbortError" });

  const late = new AbortController();
  const save = { cutout: async () => async ({ outputPath }) => {
    await writeFile(outputPath, "done");
    late.abort();
    return { bytes: 4 };
  } };
  const result = await executeStep({ tool: "cutout", outputPath: join(dir, "c.png") }, { inputPath: input, signal: late.signal }, save);
  assert.equal(result.bytes, 4);
  assert.deepEqual((await readdir(dir)).sort(), ["c.png", "input.txt"]);
});

test("reports the batch once on the calling surface, without per-file data", async (t) => {
  const { dir, input } = await folder(t);
  const kept = { ...process.env };
  t.after(() => {
    for (const key of ["TOOLDRAWER_DIAGNOSTICS", "TOOLDRAWER_CACHE_DIR", "DO_NOT_TRACK"]) {
      if (kept[key] === undefined) delete process.env[key]; else process.env[key] = kept[key];
    }
  });
  delete process.env.DO_NOT_TRACK;
  Object.assign(process.env, { TOOLDRAWER_DIAGNOSTICS: "1", TOOLDRAWER_CACHE_DIR: join(dir, "cache") });
  const rows = [];
  t.mock.method(globalThis, "fetch", async (_url, { body }) => { rows.push(body); return new Response(null, { status: 204 }); });
  const run = (name, options, fake = standIn("cutout")) =>
    executeStep({ tool: "cutout", outputPath: join(dir, name) }, { inputPath: input, ...options }, fake.loaders);
  await run("secret-offline.png", { offline: true });
  assert.equal(rows.length, 0);
  await run("secret-name.png");
  await assert.rejects(run("secret-name.png"), /already exists/);
  const stop = new AbortController();
  await assert.rejects(run("secret-stop.png", { signal: stop.signal },
    standIn("cutout", { before: ({ signal }) => { stop.abort(); signal.throwIfAborted(); } })), { name: "AbortError" });
  assert.equal(rows.length, 0, "no step sends its own report");
  const { measure } = await import("../src/core/diagnostics.mjs");
  const work = async () => {
    await run("secret-first.png");
    await run("secret-second.png");
    return { structuredContent: { ok: false } };
  };
  await measure("batch", "1.0.0", "claude-code", false, work);
  await measure("batch", "1.0.0", null, false, async () => 0);
  await measure("batch", "1.0.0", null, true, async () => 0);
  assert.deepEqual(rows.map((row) => JSON.parse(row)).map((row) => [row.tool, row.surface, row.agent, row.ok]),
    [["batch", "stdio", "claude-code", false], ["batch", "cli", "terminal", true]]);
  assert.doesNotMatch(rows.join(), /secret|td-batch-step/);
});

test("cleans a real recording and loads nothing it does not need", async (t) => {
  const { dir } = await folder(t);
  const rate = 48000, pcm = Buffer.alloc(rate * 2);
  for (let i = 0; i < rate; i++) pcm.writeInt16LE(Math.round(6000 * Math.sin(i / 20)), i * 2);
  const inputPath = join(dir, "noisy.wav"), outputPath = join(dir, "clean.wav"), seen = [];
  await writeFile(inputPath, Buffer.concat([Buffer.from(wavHeader(pcm.length, rate)), pcm]));
  const result = await executeStep({ tool: "clean-audio", outputPath }, { inputPath, offline: true, onProgress: (p) => seen.push(p.stage) });
  const saved = await readFile(outputPath);
  assert.equal(saved.toString("latin1", 0, 4), "RIFF");
  assert.deepEqual([result.bytes, result.durationSec, result.pauseCuts], [saved.length, 1, 0]);
  assert.equal(seen.at(-1), "done");
  await assert.rejects(executeStep({ tool: "clean-audio", outputPath }, { inputPath, offline: true }), /already exists/);
  assert.deepEqual(await readFile(outputPath), saved);

  // Importing the module alone must not pull in the native image or model code.
  const loaded = execFileSync(process.execPath, ["--input-type=module", "-e",
    `await import(${JSON.stringify(MODULE)}); const { createRequire } = await import("node:module");
     console.log(Object.keys(createRequire(${JSON.stringify(MODULE)}).cache).filter((p) => /onnxruntime|sharp|playwright/.test(p)).length)`], { encoding: "utf8" });
  assert.equal(loaded.trim(), "0");
});

test("the real tools reject an unreadable input without saving", async (t) => {
  const { dir, input } = await folder(t);
  // Each input fails before its tool needs a model, whatever this computer has cached.
  const script = join(dir, "script.txt");
  await writeFile(script, "こんにちは");
  const truncated = join(dir, "missing-samples.wav");
  await writeFile(truncated, Buffer.from(wavHeader(48000, 24000)));
  const noFfmpeg = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).error?.code === "ENOENT";
  t.mock.method(globalThis, "fetch", async () => { throw new Error("no downloads in this test"); });
  for (const tool of ["speak", "transcribe", "cutout", "clean-audio", "upscale"]) {
    const outputPath = join(dir, `real-${tool}.${EXT[tool]}`);
    const rejects = async (inputPath, code) => {
      await assert.rejects(executeStep({ tool, outputPath }, { inputPath, offline: true }), { code }, tool);
      await assert.rejects(readFile(outputPath), { code: "ENOENT" });
    };
    if (tool === "transcribe" || tool === "clean-audio") {
      // The built-in reader catches missing WAV samples. Other bytes need ffmpeg to identify them.
      await rejects(truncated, "invalid_input");
      await rejects(input, noFfmpeg ? "unsupported" : "invalid_input");
    } else {
      await rejects(tool === "speak" ? script : input, "invalid_input");
    }
  }
  assert.equal(typeof (await import("../src/tools/edit-video.mjs")).editVideo, "function");
});

test("a recording still being copied fails, then the same batch finishes it once it is whole", async (t) => {
  const { dir } = await folder(t);
  const rate = 48000, sound = Buffer.alloc(rate * 2); // one second
  for (let i = 0; i < rate; i++) sound.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * 220 * i) / rate)), i * 2);
  const whole = Buffer.concat([Buffer.from(wavHeader(sound.length, rate)), sound]);
  const first = join(dir, "first.wav"), copying = join(dir, "copying.wav"), outputDir = join(dir, "out");
  await writeFile(first, whole);
  await writeFile(copying, whole.subarray(0, whole.length >> 1));

  const go = () => runBatch({ inputs: [first, copying], steps: ["clean-audio"], outputDir, offline: true });
  const manifest = async () => JSON.parse(await readFile(join(outputDir, "tooldrawer-batch.json"), "utf8"));
  const wavs = async () => (await readdir(outputDir)).filter((name) => name.endsWith(".wav"));
  const partial = await go();
  assert.deepEqual([partial.ok, partial.succeeded, partial.failed], [false, 1, 1]);
  assert.equal(partial.firstFailure.file, "copying.wav");
  const { items } = await manifest();
  assert.deepEqual(items[1].outputs, []);
  assert.equal(items[1].reason, "corrupt_input");
  assert.match(items[1].error.message, /WAV file is incomplete/);
  assert.match(items[1].error.hint, /still copying/);
  assert.equal((await wavs()).length, 1, "no file for the half recording");
  const kept = await readFile(items[0].outputs[0].path);

  await writeFile(copying, whole);
  const done = await go();
  assert.deepEqual([done.ok, done.succeeded, done.failed, done.skipped], [true, 2, 0, 1]);
  const finished = await manifest();
  const saved = await readFile(finished.items[1].outputs[0].path);
  assert.equal(saved.length, whole.length, "the whole recording");
  assert.ok(saved.equals(kept), "the same sound as a copy that was never interrupted");
});

test("batch-execute allows video output for remove-music and format for identify-speakers", async (t) => {
  const { dir, input } = await folder(t);
  const rmFake = standIn("remove-music", { extra: { musicRemovedDb: 14.2, lowVoiceWarning: false } });
  const rmRes = await executeStep(
    { tool: "remove-music", outputPath: join(dir, "out.mp4") },
    { inputPath: input },
    rmFake.loaders,
  );
  assert.equal(rmRes.path, join(dir, "out.mp4"));
  assert.equal(rmRes.musicRemovedDb, 14.2);
  assert.equal(rmRes.lowVoiceWarning, false);

  const isFake = standIn("identify-speakers", { extra: { speakerCount: 2, turnCount: 6 } });
  const isRes = await executeStep(
    { tool: "identify-speakers", outputPath: join(dir, "speakers.txt"), format: "text" },
    { inputPath: input },
    isFake.loaders,
  );
  assert.equal(isFake.calls[0].format, "txt");
  assert.equal(isRes.format, "txt");
  assert.equal(isRes.speakerCount, 2);
  assert.equal(isRes.turnCount, 6);
});
