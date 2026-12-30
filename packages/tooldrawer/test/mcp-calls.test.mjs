// What a client hears during a call and when it asks for a tool that is not here.
// In-process server, fake downloads, no models.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, promises as fs } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import sharp from "sharp";
import { BATCH, LOCAL_TOOLS } from "../src/catalog.mjs";
import { createMcpServer } from "../src/mcp-server.mjs";
import { CODES } from "../src/core/errors.mjs";
import { createJobs } from "../src/core/jobs.mjs";
import { errorCode } from "../src/core/reasons.mjs";

// Quiet mono noise: enough for clean-audio, whose model ships with the package.
function noiseWav(seconds, seed = 1) {
  const rate = 48000, bytes = Math.round(seconds * rate) * 2, wav = Buffer.alloc(44 + bytes);
  wav.write("RIFF", 0); wav.writeUInt32LE(36 + bytes, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write("data", 36); wav.writeUInt32LE(bytes, 40);
  for (let at = 44; at < wav.length; at += 2) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    wav.writeInt16LE((seed >>> 22) - 512, at);
  }
  return wav;
}
async function readBack(file) {
  const wav = await readFile(file);
  assert.equal(wav.toString("latin1", 0, 4) + wav.toString("latin1", 8, 12), "RIFFWAVE");
  return { hz: wav.readUInt32LE(24), samples: wav.readUInt32LE(40) / 2 };
}
// A WAV that ends before it says what it holds. Fails with or without ffmpeg.
const BROKEN_WAV = Buffer.from("RIFF\x04\x00\x00\x00WAVE", "latin1");

describe("MCP calls", () => {
  let dir, client;
  const saved = { ...process.env };
  const reconnect = async (options) => {
    await client?.close();
    client = new Client({ name: "calls-test", version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([createMcpServer({ speechDir: dir, ...options }).connect(a), client.connect(b)]);
  };

  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "td-mcp-calls-"));
    Object.assign(process.env, { TOOLDRAWER_CACHE_DIR: path.join(dir, "cache"), QA_MODEL_DIR: path.join(dir, "none"), TOOLDRAWER_DIAGNOSTICS: "0" });
    await reconnect();
  });
  after(async () => {
    process.env = saved;
    await client.close();
    await rm(dir, { recursive: true, force: true });
  });
  const call = (name, args = {}, options) => client.callTool({ name, arguments: args }, undefined, options);
  // A failed call has the CLI's error object, with a next step, and says the same in words.
  const errorText = async (name, args) => {
    const { isError, structuredContent, content: [{ text }] } = await call(name, args);
    assert.equal(isError, true, `${name} ${JSON.stringify(args)}`);
    const { code, message, hint, exitCode } = structuredContent.error;
    assert.deepEqual([structuredContent.ok, text, exitCode], [false, `${message} Hint: ${hint}`, CODES[code]]);
    assert.ok(hint, text);
    return text;
  };

  it("withholds a receipt if a saved file disappears before the reply and accepts a retry", async (t) => {
    const inputPath = path.join(dir, "ferry.wav"), outputPath = path.join(dir, "ferry #1.txt");
    const take = path.join(dir, "ferry-take.wav"), musicPath = path.join(dir, "ferry-music.wav");
    const wav = noiseWav(2), text = "The last ferry leaves at nine.", body = Buffer.from(text + "\n");
    await writeFile(inputPath, wav);
    const jobs = { stop() {} };
    await reconnect({ jobs });
    t.after(() => reconnect());

    const missing = async (name, args, result, file, data) => {
      jobs.run = async () => {
        await writeFile(file, data, { flag: "wx" });
        await rm(file);
        return result;
      };
      const reply = await call(name, { ...args, offline: true });
      assert.equal(reply.isError, true, name);
      assert.equal(reply.structuredContent.ok, false);
      assert.equal(reply.structuredContent.error.code, "ENOENT");
      assert.match(reply.structuredContent.error.hint, /output folder/i);
      assert.deepEqual(reply.content.map(item => item.type), ["text"]);
      assert.doesNotMatch(JSON.stringify(reply), /ferry|file:\/\//i);
    };
    const args = { inputPath, outputPath };
    const transcript = { outputPath, text, bytes: body.length, sha256: createHash("sha256").update(body).digest("hex") };
    await missing("transcribe", args, transcript, outputPath, body);
    await missing("transcribe", { ...args, full: true }, { outputPath, text }, outputPath, body);
    await missing("speak", { text, outputPath: take }, { path: take }, take, wav);
    await writeFile(take, wav);
    await missing("remove_music", { inputPath, stem: "both" }, { path: take, musicPath }, musicPath, wav);
    assert.deepEqual(await readFile(take), wav);

    jobs.run = async () => {
      await writeFile(outputPath, body, { flag: "wx" });
      return transcript;
    };
    // Simulate one metadata change during verification.
    const originalStat = fs.stat;
    let checks = 0;
    t.mock.method(fs, "stat", async (...args) => {
      const info = await originalStat(...args);
      if (args[0] === outputPath && ++checks <= 2) info.ctimeMs -= 1000 * checks;
      return info;
    });
    syncBuiltinESMExports();
    t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
    const retry = await call("transcribe", { ...args, offline: true });
    assert.equal(checks, 4);
    assert.equal(retry.structuredContent.path, outputPath);
    assert.equal(retry.content[1].uri, pathToFileURL(outputPath).href);
    assert.deepEqual(await readFile(outputPath), body);
  });

  it("refuses changed files instead of sending stale output receipts or caching a replacement take", async t => {
    const inputPath = path.join(dir, "station.wav"), outputPath = path.join(dir, "station.txt");
    const musicPath = path.join(dir, "background.wav"), take = path.join(dir, "station-take.wav");
    const digest = data => createHash("sha256").update(data).digest("hex");
    const wav = noiseWav(1), other = noiseWav(1, 42);
    assert.notEqual(digest(wav), digest(other));
    await writeFile(inputPath, wav);
    await writeFile(take, other);
    await writeFile(musicPath, other);
    const jobs = { stop() {} };
    await reconnect({ jobs });
    t.after(() => reconnect());
    const changed = async (tool, args, result) => {
      jobs.run = async () => result;
      const reply = await call(tool, { ...args, offline: true });
      assert.equal(reply.isError, true, tool);
      assert.equal(reply.structuredContent.error.code, "output_changed");
      assert.equal(reply.structuredContent.error.exitCode, CODES.output_changed);
      assert.deepEqual(reply.content.map(item => item.type), ["text"]);
      assert.doesNotMatch(JSON.stringify(reply), /station|background|file:\/\//i);
    };
    for (const edit of ["", "later"]) {
      await writeFile(outputPath, edit);
      await changed("transcribe", { inputPath, outputPath }, { outputPath, bytes: 5, sha256: digest("early") });
    }
    await changed("remove_music", { inputPath, stem: "both" }, {
      path: inputPath, musicPath, musicBytes: wav.length, musicSha256: digest(wav),
    });
    const args = { text: "Tickets are ready.", outputPath: take };
    await changed("speak", args, { path: take, sha256: digest(wav) });
    let retried = false;
    jobs.run = async () => { retried = true; return { path: take, sha256: digest(other) }; };
    const reply = await call("speak", { ...args, offline: true });
    assert.equal(retried, true);
    assert.equal(reply.structuredContent.sha256, digest(other));
  });

  it("recovers the saved WAV on retry if cancellation arrived after the write but before the reply", async (t) => {
    const controller = new AbortController();
    const written = [];
    const jobs = {
      stop() {},
      async run(tool, { outputPath }, { signal }) {
        assert.equal(tool, "speak");
        const wav = noiseWav(1);
        await writeFile(outputPath, wav, { flag: "wx" });
        written.push(outputPath);
        if (written.length === 1) {
          controller.abort();
          if (!signal.aborted) await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
        }
        return { path: outputPath, durationSec: 1, bytes: wav.length, sha256: createHash("sha256").update(wav).digest("hex") };
      },
    };
    await reconnect({ jobs });
    t.after(() => reconnect());
    const args = { text: "One blue boat.", full: true };
    await assert.rejects(call("speak", args, { signal: controller.signal, timeout: 5000 }));
    const retry = await call("speak", args);
    assert.equal(written.length, 1, "retry should return the first path without a second render");
    assert.equal(retry.structuredContent.path, written[0]);
    assert.equal(retry.structuredContent.durationSec, 1);
    const read = fs.readFile, other = noiseWav(1, 42);
    const digest = async file => createHash("sha256").update(await read(file)).digest("hex");
    assert.equal(retry.structuredContent.sha256, await digest(written[0]));
    t.mock.method(fs, "readFile", async (...params) => {
      const bytes = await read(...params);
      if (params[0] === written[0]) await writeFile(written[0], other);
      return bytes;
    }, { times: 1 });
    syncBuiltinESMExports();
    t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
    const changed = await call("speak", args);
    assert.equal(changed.structuredContent.error?.code, "output_changed");
    assert.deepEqual(changed.content.map(c => c.type), ["text"]);
    const fresh = await call("speak", args);
    assert.equal(written.length, 2, "a changed file cannot be reused");
    assert.equal(fresh.structuredContent.path, written[1]);
    assert.equal(fresh.structuredContent.sha256, await digest(written[1]));
    assert.deepEqual(await read(written[0]), other);
  });

  it("reports a client cancellation without including its reason", async (t) => {
    const env = { ...process.env }, rows = [];
    // Keep Node's live environment object. Replacing it with a plain copy
    // prevents a later fork from inheriting the mock download preload.
    t.after(async () => {
      for (const key of ["DO_NOT_TRACK", "TOOLDRAWER_DIAGNOSTICS"]) {
        if (env[key] === undefined) delete process.env[key];
        else process.env[key] = env[key];
      }
      await reconnect();
    });
    delete process.env.DO_NOT_TRACK;
    process.env.TOOLDRAWER_DIAGNOSTICS = "audit";
    // Node 20 exposes fetch through an accessor that mock.method cannot replace.
    const fetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, "fetch");
    t.after(() => Object.defineProperty(globalThis, "fetch", fetchDescriptor));
    globalThis.fetch = async (_, { body }) => {
      rows.push(JSON.parse(body));
      return new Response(null, { status: 204 });
    };
    const controller = new AbortController();
    const jobs = {
      stop() {},
      async run(_tool, _args, { signal }) {
        controller.abort("private client note");
        if (!signal.aborted) await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
        signal.throwIfAborted();
      },
    };
    await reconnect({ jobs });
    await assert.rejects(call("speak", { text: "The red kite." }, { signal: controller.signal }));
    // Cancellation rejects on the client before the server has finished measuring it.
    for (let i = 0; i < 100 && !rows.length; i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(rows.length, 1);
    assert.equal(rows[0].err_code, "cancelled");
    assert.doesNotMatch(JSON.stringify(rows), /private client note|red kite/);
  });

  it("cancels at launch even if another listener stops propagation, but keeps a finished WAV's receipt", async (t) => {
    const jobs = createJobs();
    t.after(jobs.stop);
    const inputPath = path.join(dir, "noise.wav"), outputPath = path.join(dir, "prior.wav");
    await writeFile(inputPath, noiseWav(0.2));
    const prior = noiseWav(0.1, 2);
    await writeFile(outputPath, prior);
    const early = new AbortController();
    early.signal.addEventListener("abort", event => event.stopImmediatePropagation());
    const call = jobs.run("clean-audio", { inputPath, outputPath, overwrite: true }, { signal: early.signal });
    early.abort();
    await assert.rejects(call, err => errorCode(err) === "cancelled");
    assert.deepEqual(await readFile(outputPath), prior);

    const late = new AbortController();
    const saved = path.join(dir, "finished.wav");
    const receipt = await jobs.run("clean-audio", { inputPath, outputPath: saved }, {
      signal: late.signal,
      onProgress: ({ stage }) => { if (stage === "done") late.abort(); },
    });
    assert.ok(late.signal.aborted);
    const bytes = await readFile(saved);
    assert.equal(receipt.path, saved);
    assert.equal(receipt.bytes, bytes.length);
    assert.equal(receipt.sha256, createHash("sha256").update(bytes).digest("hex"));
    assert.deepEqual(await readBack(saved), { hz: 48000, samples: 9600 });
  });

  it("reports a stopped worker as crashed without letting its idle timer stop the replacement", async (t) => {
    const jobs = createJobs({ idleMs: 1 });
    t.after(jobs.stop);
    const inputPath = path.join(dir, "restart.wav"), outputPath = path.join(dir, "restarted.wav");
    await writeFile(inputPath, noiseWav(0.1));
    const call = jobs.run("speak", { text: "One blue boat.", offline: true });
    jobs.stop();
    const [, result] = await Promise.all([
      assert.rejects(call, err => errorCode(err) === "worker_crashed"),
      jobs.run("clean-audio", { inputPath, outputPath }),
    ]);
    assert.equal(result.path, outputPath);
    assert.deepEqual(await readBack(outputPath), { hz: 48000, samples: 4800 });
  });

  it("names this server's call for a hosted, website or removed name", async () => {
    assert.equal(await errorText("read_aloud"), 'This server has no tool named "read_aloud". Hint: Call speak.');
    assert.match(await errorText("transcribe_audio"), /Call transcribe\.$/);
    assert.match(await errorText("clean-audio"), /Call clean_audio\.$/);
    assert.match(await errorText("video_editor"), /Call edit_video\.$/);
    assert.match(await errorText("reframe-video"), /Call reframe_video\.$/);
    assert.match(await errorText("redact"), /removed after ToolDrawer 0\.6\.0.*tooldrawer@0\.6\.0 redact/);
    const listed = (await errorText("open_tool")).match(/This server's tools are ([a-z0-9_, ]+)\.$/)[1].split(", ");
    assert.deepEqual([...listed].sort(), [...LOCAL_TOOLS, BATCH].map((tool) => tool.mcpName).sort());
    for (const name of ["speak", "transcribe", "cutout", "clean_audio", "upscale", "edit_video", "add_captions", "reframe_video", "find_moments", "identify_speakers", "remove_music", "run_batch"]) assert.ok(listed.includes(name), name);
  });

  it("gives a missing model the CLI's code, not the one for a wrong argument", async () => {
    const { structuredContent: { error } } = await call("speak", { text: "One blue boat.", offline: true });
    assert.equal(error.code, "network_error");
    assert.match(error.hint, /tooldrawer cache prepare speak/);
  });

  it("clean_audio accepts offline like the other tools", async () => {
    assert.match(await errorText("clean_audio", { inputPath: path.join(dir, "gone.wav"), offline: true }), /File not found/);
  });

  it("file errors give a next step without repeating paths or contents, then accept a complete copy", async () => {
    const inputPath = path.join(dir, "canary-input.wav"), outputPath = path.join(dir, "canary-clean.wav");
    const transcriptPath = path.join(dir, "canary-caption.json");
    await writeFile(transcriptPath, "[canary-text]");
    const protectedBytes = Buffer.from("Previous result");
    await writeFile(outputPath, protectedBytes);
    const args = { inputPath, outputPath, offline: true, overwrite: true };
    for (const [bytes, hint] of [
      ["", /complete copy/], [BROKEN_WAV, /PCM WAV/], [noiseWav(0.1).subarray(0, 100), /still copying/],
    ]) {
      await writeFile(inputPath, bytes);
      for (const name of ["clean_audio", "remove_music", "transcribe", "identify_speakers"]) {
        const reply = await call(name, name === "clean_audio" ? args : { inputPath, offline: true });
        assert.equal(reply.isError, true, name);
        assert.equal(reply.structuredContent.error.code, "invalid_input");
        assert.match(reply.structuredContent.error.hint, hint, name);
        assert.doesNotMatch(JSON.stringify(reply), /canary-|td-mcp-calls-|inputSchema/);
      }
      assert.deepEqual(await readFile(outputPath), protectedBytes);
    }
    await writeFile(inputPath, noiseWav(0.1));
    const bad = await call("identify_speakers", { inputPath, transcriptPath, offline: true });
    assert.match(bad.structuredContent.error.hint, /timestamps/);
    assert.doesNotMatch(JSON.stringify(bad), /canary-|td-mcp-calls-/);
    assert.equal((await call("clean_audio", args)).structuredContent.path, outputPath);
    assert.deepEqual(await readBack(outputPath), { hz: 48000, samples: 4800 });
  });

  it("refuses reframe_video analyzeOnly with an output path before any encoder runs", async () => {
    const inputPath = path.join(dir, "plan.mp4");
    await writeFile(inputPath, "not-a-video");
    assert.match(
      await errorText("reframe_video", { inputPath, analyzeOnly: true, outputPath: path.join(dir, "conflict.mp4") }),
      /Cannot combine outputPath with analyzeOnly/,
    );
  });

  it("every tool accepts full as a boolean and nothing else", async () => {
    for (const name of ["transcribe", "cutout", "clean_audio", "upscale", "edit_video", "add_captions", "reframe_video", "find_moments", "identify_speakers", "remove_music"]) {
      const inputPath = path.join(dir, "gone.file");
      assert.match(await errorText(name, { inputPath, full: true }), /File not found/, name);
      assert.match(await errorText(name, { inputPath, full: "yes" }), /full/, name);
    }
    assert.match(await errorText("speak", { text: "Hello.", full: "yes" }), /full/);
  });

  describe("run_batch", () => {
    let count = 0;
    // A fresh input folder holding `files`, and an output folder that does not exist yet.
    const job = async (files) => {
      const inputs = path.join(dir, `batch-${++count}`), outputDir = path.join(dir, `batch-${count}-out`);
      await mkdir(inputs);
      for (const [name, bytes] of Object.entries(files)) await writeFile(path.join(inputs, name), bytes);
      return { inputs, outputDir, args: { inputs: [inputs], steps: ["clean-audio"], outputDir } };
    };
    const wavs = async (folder) => (await readdir(folder)).filter((name) => name.endsWith(".wav")).sort();
    const stamps = async (folder) => Object.fromEntries(await Promise.all((await wavs(folder)).map(async (name) => {
      const { mtimeMs, size, ino } = await stat(path.join(folder, name));
      return [name, `${mtimeMs} ${size} ${ino}`];
    })));
    // skipped counts the successes that needed no work this time, so it is part of succeeded.
    const counts = ({ structuredContent: s }) => [s.total, s.succeeded, s.failed, s.skipped];

    it("serves the batch output list to this MCP session without reading files back from disk", async () => {
      const { inputs, outputDir, args } = await job({ "first.wav": noiseWav(0.15), "second.wav": noiseWav(0.15, 2) });
      const reply = await call("run_batch", args);
      const { uri } = reply.content.find(part => part.type === "resource_link");
      const { manifestPath } = reply.structuredContent;
      const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
      assert.match(uri, /^tooldrawer:\/\/batch\/[0-9a-f-]{36}$/);
      await writeFile(manifestPath, "private replacement");
      const resource = await client.readResource({ uri });
      assert.equal(resource.contents[0].mimeType, "application/json");
      const { outputs } = JSON.parse(resource.contents[0].text);
      assert.deepEqual(outputs, manifest.items.flatMap(row => row.outputs.map(({ tool, path, bytes, sha256 }) => ({ tool, path, bytes, sha256 }))));
      assert.equal(outputs.length, 2);
      assert.deepEqual(outputs.map(o => path.basename(o.path)).sort(), await wavs(outputDir));
      assert.ok(!resource.contents[0].text.includes("private replacement"));
      assert.ok(!resource.contents[0].text.includes(JSON.stringify(path.join(inputs, "first.wav"))));
      await assert.rejects(client.readResource({ uri: pathToFileURL(path.join(inputs, "first.wav")).href }), /local file/i);
      await reconnect();
      await assert.rejects(client.readResource({ uri }), /run_batch/);
    });

    it("keeps the earlier list after a refused rerun that never started", async () => {
      const { args } = await job({ "a.wav": noiseWav(0.3) });
      const { uri } = (await call("run_batch", args)).content.find(part => part.type === "resource_link");
      const saved = await client.readResource({ uri });
      assert.match(await errorText("run_batch", { ...args, steps: ["cutout"] }), /No supported files/);
      assert.deepEqual(await client.readResource({ uri }), saved);
    });

    it("drops the earlier output list when a rerun in the same folder is stopped", async () => {
      const { inputs, outputDir, args } = await job({ "a.wav": noiseWav(0.3), "b.wav": noiseWav(0.3, 2) });
      // No model and offline: each file keeps its first step and stays unfinished.
      const chain = { ...args, steps: ["clean-audio", "transcribe"], offline: true };
      const { uri } = (await call("run_batch", chain)).content.find(part => part.type === "resource_link");
      assert.equal(JSON.parse((await client.readResource({ uri })).contents[0].text).outputs.length, 2);
      await writeFile(path.join(inputs, "a.wav"), noiseWav(0.6, 3));
      await writeFile(path.join(inputs, "b.wav"), noiseWav(240, 4));
      const manifest = async () => JSON.parse(await readFile(path.join(outputDir, "tooldrawer-batch.json"), "utf8"));
      const until = async (check) => {
        for (let i = 0; i < 600; i++) { if (check(await manifest())) return; await new Promise(r => setTimeout(r, 20)); }
        assert.fail("timed out");
      };
      const stop = new AbortController();
      const rerun = assert.rejects(call("run_batch", chain, { signal: stop.signal }));
      // The rerun has replaced the first file's saved step and is busy with the second.
      await until(({ state, items }) => state === "running" && items[0].status === "failed");
      stop.abort();
      await rerun;
      await until(({ state }) => state === "cancelled");
      await assert.rejects(client.readResource({ uri }), /run_batch/);
    });

    it("refuses a plan it cannot run before writing anything", async () => {
      const { inputs, outputDir, args } = await job({ "a.wav": noiseWav(0.2) });
      for (const [change, message] of [
        [{ inputs: [] }, /inputs/],
        [{ inputs: inputs }, /inputs/],
        [{ steps: [] }, /steps/],
        [{ steps: ["run_batch"] }, /steps/],
        [{ steps: ["batch"] }, /steps/],
        [{ outputDir: " " }, /outputDir/],
        [{ format: "docx" }, /format/],
        [{ overwrite: true }, /overwrite/],
        [{ format: "srt" }, /transcribe or identify-speakers as the last step/],
        [{ steps: ["transcribe", "clean-audio"] }, /clean-audio cannot open the \.txt file from transcribe/],
        [{ steps: ["cutout"] }, /No supported files in this folder/],
      ]) {
        assert.match(await errorText("run_batch", { ...args, ...change }), message);
      }
      assert.match(await errorText("run_batch", { ...args, outputDir: inputs }), /output folder is also an input folder/);
      assert.equal(existsSync(outputDir), false, "no output folder");
      assert.deepEqual(await readdir(inputs), ["a.wav"], "nothing beside the inputs");
    });

    it("keeps going when one listed file is missing, and names that file", async () => {
      const { inputs, outputDir, args } = await job({ "a.wav": noiseWav(0.2) });
      const gone = path.join(dir, "gone.wav");
      const reply = await call("run_batch", { ...args, inputs: [inputs, gone] });
      assert.ok(!reply.isError, "the good file still ran");
      assert.deepEqual(counts(reply), [2, 1, 1, 0]);
      assert.equal(reply.structuredContent.ok, false);
      assert.equal(reply.structuredContent.error.code, "batch_incomplete");
      assert.deepEqual(reply.structuredContent.firstFailure, {
        file: "gone.wav", path: gone, step: "clean-audio", code: "invalid_input", reason: "missing_input",
      });
      assert.equal((await wavs(outputDir)).length, 1);
    });

    it("finishes 99 of 100 files, names the bad one and retries only that", async () => {
      const files = Object.fromEntries(Array.from({ length: 100 }, (_, i) =>
        [`memo-${String(i).padStart(3, "0")}.wav`, i === 41 ? BROKEN_WAV : noiseWav(0.1, i + 1)]));
      const { inputs, outputDir, args } = await job(files);

      const first = await call("run_batch", args, { timeout: 120_000 });
      assert.ok(!first.isError, "some files worked, so the call did too");
      assert.deepEqual(counts(first), [100, 99, 1, 0]);
      const { tool, ok, manifestPath, firstFailure, error, ...rest } = first.structuredContent;
      assert.deepEqual(firstFailure, {
        file: "memo-041.wav", path: path.join(inputs, "memo-041.wav"), step: "clean-audio",
        code: "invalid_input", reason: "corrupt_input",
      });
      assert.deepEqual([tool, ok], ["run_batch", false], "ok is false while a file needs attention");
      assert.deepEqual([error.code, error.message], ["batch_incomplete", "1 of 100 files failed."]);
      assert.ok(error.hint.includes(manifestPath), error.hint);
      assert.deepEqual(Object.keys(rest).sort(), ["failed", "outputDir", "skipped", "succeeded", "total"], "counts and paths only");
      assert.equal(rest.outputDir, outputDir);
      assert.deepEqual(JSON.parse(first.content[0].text), first.structuredContent);
      // The temp folder's own path can be long.
      const folder = JSON.stringify(dir).slice(1, -1);
      assert.ok(first.content[0].text.replaceAll(folder, "").length < 700, "100 files still make a short reply");
      const link = first.content.find((item) => item.type === "resource_link");
      assert.match(link.uri, /^tooldrawer:\/\/batch\/[0-9a-f-]{36}$/);
      assert.equal(link.mimeType, "application/json");

      const manifest = await readFile(manifestPath, "utf8");
      assert.doesNotThrow(() => JSON.parse(manifest));
      assert.match(manifest, /memo-041\.wav/);
      assert.match(manifest, /missing fmt chunk/, "the manifest gives the reason");
      const before = await stamps(outputDir);
      assert.equal(Object.keys(before).length, 99);
      assert.ok(!Object.keys(before).some((name) => name.startsWith("memo-041")), "no file for the failure");
      const { hz, samples } = await readBack(path.join(outputDir, Object.keys(before)[0]));
      assert.deepEqual([hz, samples], [48000, 4800]);

      await writeFile(path.join(inputs, "memo-041.wav"), noiseWav(0.1, 42));
      // The name this server lists means the same step.
      const second = await call("run_batch", { ...args, steps: ["clean_audio"] }, { timeout: 120_000 });
      assert.deepEqual(counts(second), [100, 100, 0, 99]);
      assert.equal(second.structuredContent.ok, true);
      const after = await stamps(outputDir);
      assert.equal(Object.keys(after).length, 100);
      for (const [name, stamp] of Object.entries(before)) assert.equal(after[name], stamp, `${name} was rewritten`);

      const third = await call("run_batch", args, { timeout: 120_000 });
      assert.deepEqual(counts(third), [100, 100, 0, 100]);
      assert.equal(third.structuredContent.ok, true);
      assert.ok(!third.isError, "nothing left to do is not a failure");
    });

    it("fails the call when no file worked, and still points to the reasons", async () => {
      const { args } = await job({ "a.wav": BROKEN_WAV, "b.wav": BROKEN_WAV });
      const reply = await call("run_batch", args);
      assert.equal(reply.isError, true);
      assert.deepEqual(counts(reply), [2, 0, 2, 0]);
      assert.equal(reply.structuredContent.ok, false);
      assert.equal(reply.structuredContent.error.code, "batch_failed");
      assert.match(await readFile(reply.structuredContent.manifestPath, "utf8"), /missing fmt chunk/);
    });

    it("resumes after the client cancels, without redoing finished files", async () => {
      const { outputDir, args } = await job(Object.fromEntries([1, 2, 3, 4].map((n) => [`long-${n}.wav`, noiseWav(15, n)])));
      const controller = new AbortController();
      const stopped = assert.rejects(call("run_batch", args, { signal: controller.signal, timeout: 120_000 }));
      const deadline = Date.now() + 60_000;
      while (!(existsSync(outputDir) && (await wavs(outputDir)).length)) {
        assert.ok(Date.now() < deadline, "no file finished");
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      const [done] = Object.entries(await stamps(outputDir));
      controller.abort();
      await stopped;

      const reply = await call("run_batch", args, { timeout: 120_000 });
      const [total, succeeded, failed, skipped] = counts(reply);
      assert.deepEqual([total, succeeded, failed], [4, 4, 0]);
      assert.ok(skipped >= 1, "the finished file was skipped");
      assert.ok(skipped < 4, "the cancel stopped the first run early");
      const after = await stamps(outputDir);
      assert.equal(Object.keys(after).length, 4);
      assert.equal(after[done[0]], done[1], "the finished file was rewritten");
    });
  });

  it("a missing model offline reads right over MCP", async () => {
    const inputPath = path.join(dir, "small.png");
    await sharp({ create: { width: 20, height: 20, channels: 3, background: "#c33" } }).png().toFile(inputPath);
    const text = await errorText("upscale", { inputPath, offline: true });
    assert.match(text, /not on this computer yet/);
    assert.doesNotMatch(text, /--offline/);
  });

  it("reports a slow model download about once a second", async t => {
    // The tools run in a child process, so the slow download is faked in there.
    const slowFetch = async () => new Response(new ReadableStream({
      async start(controller) {
        for (let i = 0; i < 24; i++) {
          controller.enqueue(new Uint8Array(5000));
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        controller.close();
      },
    }));
    const inputPath = path.join(dir, "progress.png");
    await sharp({ create: { width: 20, height: 20, channels: 3, background: "#c33" } }).png().toFile(inputPath);
    // The test runner forwards its preloads through execArgv. Install the
    // in-memory response last in this worker and restore the original flags.
    const flags = process.execArgv;
    process.execArgv = [...flags, "--import", `data:text/javascript,${encodeURIComponent(`globalThis.fetch = ${slowFetch}`)}`];
    t.after(async () => {
      process.execArgv = flags;
      await reconnect();
    });
    await reconnect();
    const heard = [];
    const args = { inputPath, outputPath: path.join(dir, "big.png") };
    const start = performance.now();
    const reply = await call("upscale", args, { onprogress: (progress) => heard.push(progress) });
    const seconds = (performance.now() - start) / 1000;
    assert.equal(reply.isError, true, "the fake model fails its checksum");
    assert.equal(existsSync(args.outputPath), false);
    assert.ok(heard.length >= 1 && heard.length <= Math.ceil(seconds), `heard ${heard.length} in ${seconds.toFixed(1)} s`);
    // On a busy computer the worker may still be starting at the first note.
    assert.ok(heard.some(({ message }) => /^Downloading the model, first use only: \d+%$/.test(message)));
    assert.deepEqual(heard.map((p) => p.progress), heard.map((_, i) => i + 1), "progress always rises");
    const total = heard.length;
    await new Promise((resolve) => setTimeout(resolve, 1200));
    assert.equal(heard.length, total, "nothing after the reply");
  });

  it("enforces find_moments query max length, links exported clips, and normalizes identify_speakers format text -> txt", async () => {
    const seen = [];
    const clipPath = path.join(dir, "clip-01.mp4");
    const thumbPath = path.join(dir, "moment-01.jpg");
    const jsonPath = path.join(dir, "moments.json");
    const txtPath = path.join(dir, "speakers.txt");
    const voicePath = path.join(dir, "voice.wav");
    const musicPath = path.join(dir, "music.wav");
    await writeFile(clipPath, "mp4");
    await writeFile(thumbPath, "jpg");
    await writeFile(jsonPath, "{}");
    await writeFile(txtPath, "Speaker 1: hi\n");
    const digest = value => createHash("sha256").update(value).digest("hex");
    await writeFile(voicePath, "lead");
    await writeFile(musicPath, "music");
    const fakeJobs = {
      stop() {},
      async run(tool, options) {
        seen.push({ tool, options });
        if (tool === "find-moments") {
          return {
            tool: "find-moments", inputPath: options.inputPath, outputPath: jsonPath, path: jsonPath,
            mode: "query", query: options.query, durationSec: 10, fps: 1, sampledFrames: 10, matchCount: 1,
            moments: [{ rank: 1, start: 1, end: 5, peakSec: 3, score: 0.4, confidence: "high", reason: "match", clipPath, thumbnailPath: thumbPath }],
            exportedClips: [{ rank: 1, path: clipPath, start: 1, end: 5, bytes: 3, sha256: digest("mp4") }],
            thumbnails: [{ rank: 1, path: thumbPath, peakSec: 3, bytes: 3, sha256: digest("jpg") }],
            indexCached: false, bytes: 2, sha256: digest("{}"),
          };
        }
        if (tool === "remove-music") {
          return {
            tool: "remove-music", inputPath: options.inputPath, outputPath: voicePath, path: voicePath,
            musicPath, stem: "both", videoCopied: false, durationSec: 1, sampleRate: 44100, channels: 2,
            musicRemovedDb: 10, voiceRatio: 0.8, lowVoiceWarning: false, bytes: 4, sha256: digest("lead"),
            musicBytes: 5, musicSha256: digest("music"),
          };
        }
        return {
          tool: "identify-speakers", inputPath: options.inputPath, outputPath: txtPath, path: txtPath,
          format: options.format, durationSec: 10, speakerCount: 1, turnCount: 1, overlapCount: 0,
          speakers: [{ id: "speaker_1", label: "Host", color: "#3b82f6", speakingSec: 9, share: 1, turnCount: 1 }],
          transcriptAligned: false, bytes: 14, sha256: digest("Speaker 1: hi\n"),
        };
      },
    };
    const [a, b] = InMemoryTransport.createLinkedPair();
    const srv = createMcpServer({ jobs: fakeJobs });
    const cli = new Client({ name: "unit-test", version: "1.0.0" });
    await Promise.all([srv.connect(a), cli.connect(b)]);
    try {
      const tooLong = await cli.callTool({ name: "find_moments", arguments: { inputPath: clipPath, query: "x".repeat(501) } });
      assert.equal(tooLong.isError, true);

      const fm = await cli.callTool({ name: "find_moments", arguments: { inputPath: clipPath, query: "red shoe" } });
      assert.ok(!fm.isError, fm.content?.[0]?.text);
      const links = fm.content.filter((c) => c.type === "resource_link");
      assert.equal(links.length, 3);
      assert.deepEqual(links[1], {
        type: "resource_link",
        uri: pathToFileURL(clipPath).href,
        name: "clip-01.mp4",
        mimeType: "video/mp4",
        size: 3,
      });
      assert.deepEqual(links[2], {
        type: "resource_link",
        uri: pathToFileURL(thumbPath).href,
        name: "moment-01.jpg",
        mimeType: "image/jpeg",
        size: 3,
      });
      assert.equal(fm.structuredContent.thumbnails.length, 1);
      for (const [file, original] of [[clipPath, "mp4"], [thumbPath, "jpg"]]) {
        await writeFile(file, "xyz");
        const changed = await cli.callTool({ name: "find_moments", arguments: { inputPath: clipPath, query: "red shoe" } });
        assert.equal(changed.structuredContent.error.code, "output_changed");
        assert.ok(!changed.content.some(item => item.type === "resource_link"));
        await writeFile(file, original);
      }

      const rm = await cli.callTool({ name: "remove_music", arguments: { inputPath: clipPath, stem: "both" } });
      assert.ok(!rm.isError, rm.content?.[0]?.text);
      const musicLink = rm.content.find((c) => c.type === "resource_link" && c.name === "music.wav");
      assert.deepEqual(musicLink, {
        type: "resource_link",
        uri: pathToFileURL(musicPath).href,
        name: "music.wav",
        mimeType: "audio/wav",
        size: 5,
      });

      const is = await cli.callTool({ name: "identify_speakers", arguments: { inputPath: clipPath, format: "text", outputPath: txtPath } });
      assert.ok(!is.isError, is.content?.[0]?.text);
      assert.equal(seen.at(-1).options.format, "text");
      assert.equal(is.content.find((c) => c.type === "resource_link").mimeType, "text/plain");
      assert.ok(!("color" in is.structuredContent.speakers[0]));
    } finally {
      await Promise.all([cli.close(), srv.close()]);
    }
  });
});

it("stopping a worker after the host aborts a call reports cancellation", async t => {
  const jobs = createJobs();
  t.after(jobs.stop);
  const controller = new AbortController();
  const call = jobs.run("transcribe", { inputPath:"missing.wav", offline:true }, { signal:controller.signal });
  controller.abort("private reason");
  jobs.stop();
  await assert.rejects(call, err => errorCode(err) === "cancelled");
});

it("cancellation takes priority over a missing secondary file", async () => {
  const { pushLocalFileLink } = await import("../src/mcp-output.mjs");
  const content = [];
  await assert.rejects(pushLocalFileLink(content, "missing.jpg", "image/jpeg", { signal: AbortSignal.abort() }),
    { name: "AbortError" });
  assert.deepEqual(content, []);
});
