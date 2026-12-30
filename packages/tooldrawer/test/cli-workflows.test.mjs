// What the CLI hands an agent after a job: a short receipt for a saved file,
// everything with --full, and one summary for a batch. The tools are stand-ins,
// so no model is downloaded.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { BATCH, LOCAL_TOOLS, findTool } from "../src/catalog.mjs";
import { compositionFor } from "../src/core/composition.mjs";
import { renderSkill } from "../src/install-skill.mjs";
import { encodeWav } from "../src/shared/encode-wav.js";

process.env.TOOLDRAWER_DIAGNOSTICS = "0";

const LONG = "The harbor opens at nine and the ferry leaves at ten. ".repeat(2000);
const RESULTS = {
  speak: { tool: "speak", voice: "af_heart", voiceName: "Heart", speed: 1, durationSec: 2, sampleRate: 24000, bytes: 96044, sha256: "a".repeat(64), cachedModel: true, characters: 12 },
  transcribe: { tool: "transcribe", inputPath: "/in/memo.wav", outputPath: null, model: "moonshine", durationSec: 9000, text: LONG, segments: [{ start: 0, end: 9000, text: LONG }], srt: LONG, vtt: LONG, bytes: 108000, sha256: "b".repeat(64) },
  upscale: { tool: "upscale", inputPath: "/in/photo.png", width: 300, height: 300, detail: 50, bytes: 5000, sha256: "c".repeat(64) },
  cutout: { tool: "cutout", inputPath: "/in/photo.png", width: 100, height: 100, originalWidth: 100, originalHeight: 100, background: "transparent", transparentRatio: 0.4, trimmed: false, square: null, bytes: 4000, sha256: "d".repeat(64), cachedModel: true },
  "clean-audio": { tool: "clean-audio", inputPath: "/in/memo.wav", sampleRate: 48000, originalDurationSec: 3, durationSec: 3, shortenedPauses: false, pauseCuts: 0, removedSec: 0, inputRmsDb: -20, outputRmsDb: -22, bytes: 288044, sha256: "e".repeat(64) },
  "edit-video": { tool: "edit-video", inputPath: "/in/update.mp4", durationSec: 50, originalDurationSec: 60, fillerCuts: 4, pauseCuts: 3, removedSec: 10, held: 1, bytes: 900000, sha256: "f".repeat(64) },
  "add-captions": { tool: "add-captions", inputPath: "/in/update.mp4", durationSec: 50, wordCount: 80, bytes: 910000, sha256: "8".repeat(64), words: [{ text: "hello", start: 0, end: 0.5 }], srt: "1\n00:00:00,000 --> 00:00:00,500\nhello\n" },
  "reframe-video": { tool: "reframe-video", inputPath: "/in/talk.mp4", width: 1080, height: 1920, originalWidth: 1920, originalHeight: 1080, durationSec: 9000, shots: 1, speakerCuts: 0, layout: "follow", wholePictureScenes: 0, scenes: Array.from({ length: 500 }, (_, i) => ({ scene: i + 1, start: i, end: i + 1, layout: "follow", speaker: "left", people: [{ id: "s0p1", side: "left", speaking: true }], why: "speaker" })), analysisCached: false, bytes: 900000, sha256: "9".repeat(64) },
  "find-moments": { tool: "find-moments", inputPath: "/in/demo.mp4", mode: "query", query: "whiteboard", durationSec: 60, fps: 1, sampledFrames: 60, matchCount: 1, topScore: 0.42, moments: [{ rank: 1, start: 5, end: 12, peakSec: 8, score: 0.42, confidence: "high", reason: "visual match" }], indexCached: false, chapters: "00:00 Intro\n00:05 Whiteboard\n", bytes: 420, sha256: "7".repeat(64) },
  "identify-speakers": { tool: "identify-speakers", inputPath: "/in/interview.wav", format: "json", durationSec: 120, speakerCount: 2, turnCount: 2, overlapCount: 0, speakers: [{ id: "speaker_1", label: "Host", speakingSec: 60, share: 0.5, turnCount: 1 }], transcriptAligned: false, turns: [{ speaker: "Host", start: 0, end: 60 }], bytes: 640, sha256: "6".repeat(64) },
  "remove-music": { tool: "remove-music", inputPath: "/in/vlog.mp4", musicPath: null, stem: "voice", videoCopied: true, durationSec: 45, sampleRate: 44100, channels: 2, musicRemovedDb: 14.2, voiceRatio: 0.78, lowVoiceWarning: false, bytes: 820000, sha256: "5".repeat(64) },
};

globalThis.standIn = (name, { outputPath }) =>
  name === "transcribe" ? { ...RESULTS[name], outputPath: outputPath ?? null } : { ...RESULTS[name], path: outputPath };
registerHooks({
  load(url, context, next) {
    const name = /\/src\/tools\/([a-z0-9-]+)\.mjs$/.exec(url)?.[1];
    if (!Object.hasOwn(RESULTS, name ?? "")) return next(url, context);
    const exported = name.replace(/-(.)/g, (_, letter) => letter.toUpperCase());
    return {
      format: "module", shortCircuit: true,
      source: `export const ${exported} = async (options) => globalThis.standIn(${JSON.stringify(name)}, options);
        ${name === "edit-video" ? `export const addCaptions = async (options) => globalThis.standIn("add-captions", options);` : ""}
        export const resultNotice = ({ warning }) => warning ? { warning } : {};`,
    };
  },
});

const { runCli } = await import("../src/cli.mjs");

async function run(args, io = {}) {
  const out = [], err = [];
  const code = await runCli(args, {
    ...io,
    stdin: { isTTY: true },
    stdout: { write: (text) => out.push(text) },
    stderr: { write: (text) => err.push(text) },
  });
  return { code, stdout: out.join(""), stderr: err.join("") };
}
const json = async (args, io) => {
  const result = await run(args, io);
  return { ...result, body: JSON.parse(result.stdout) };
};

describe("installed skill handoffs", () => {
  const guide = renderSkill();
  const examples = [...guide.matchAll(/^    tooldrawer (.+)$/gm)].map(match => match[1].split(" "));
  for (const [first, next, suffix] of [
    ["clean-audio", "transcribe", ".srt"],
    ["cutout", "upscale", ".png"],
    ["reframe-video", "add-captions", ".mp4"],
  ]) it(`${first} hands its saved path to ${next}`, async t => {
    const index = examples.findIndex(([name]) => name === first);
    assert.ok(index >= 0);
    assert.equal(examples[index + 1]?.[0], next);
    const tool = t.mock.method(globalThis, "standIn");
    const save = async args => {
      const { code, body } = await json([...args, "--offline", "--json"]);
      assert.equal(code, 0);
      assert.equal(body.ok, true);
      assert.ok(body.path);
      assert.equal(body.tool, args[0]);
      assert.equal(body.text, undefined);
      return body.path;
    };
    const intermediate = await save(examples[index]);
    const output = await save(examples[index + 1]);
    assert.equal(tool.mock.calls[1].arguments[1].inputPath, intermediate);
    assert.notEqual(tool.mock.calls[0].arguments[1].inputPath, intermediate);
    assert.notEqual(output, intermediate);
    assert.ok(output.endsWith(suffix));
  });
});

describe("saved results", () => {
  const saved = {
    speak: ["speak", "Hello there", "-o", "/out/a.wav"],
    transcribe: ["transcribe", "memo.wav", "-o", "/out/a.srt"],
    upscale: ["upscale", "photo.png", "-o", "/out/a.png"],
    cutout: ["cutout", "photo.png", "-o", "/out/b.png"],
    "clean-audio": ["clean-audio", "memo.wav", "-o", "/out/b.wav"],
    "edit-video": ["edit-video", "update.mp4", "-o", "/out/a.mp4"],
    "add-captions": ["add-captions", "update.mp4", "-o", "/out/c.mp4"],
    "reframe-video": ["reframe-video", "talk.mp4", "-o", "/out/b.mp4"],
    "find-moments": ["find-moments", "demo.mp4", "-q", "whiteboard", "-o", "/out/moments.json"],
    "identify-speakers": ["identify-speakers", "interview.wav", "-o", "/out/speakers.json"],
    "remove-music": ["remove-music", "vlog.mp4", "-o", "/out/vlog-voice.mp4"],
  };
  // The check an MCP client runs on a reply, against the schema `tooldrawer schema` prints.
  const assertMatchesSchema = (name, body) =>
    assert.equal(new AjvJsonSchemaValidator().getValidator(findTool(name).jsonSchema.output)(body).errorMessage, undefined, name);

  it("cancels every CLI job and removes its signal handlers", async t => {
    const signals = ["SIGINT", "SIGTERM"];
    const handlers = () => signals.map(name => process.listeners(name));
    const before = handlers();
    t.mock.method(globalThis, "standIn", (_name, { signal }) => {
      assert.ok(signal instanceof AbortSignal);
      const added = handlers()[0].filter(handler => !before[0].includes(handler));
      assert.equal(added.length, 1);
      added[0]("SIGINT", 2);
      signal.throwIfAborted();
    });
    for (const [name, args] of Object.entries(saved)) {
      const { code, body } = await json([...args, "--offline", "--json"]);
      assert.equal(code, 1, name);
      assert.equal(body.error.code, "aborted", name);
      assert.deepEqual(handlers(), before, name);
    }
  });

  for (const { cliName: name } of LOCAL_TOOLS) {
    it(`${name} --json is a short receipt with the path, and --full has every field`, async () => {
      const args = saved[name];
      assert.ok(args && RESULTS[name], `add ${name} to RESULTS and saved in this file`);
      const short = await json([...args, "--json"]);
      assert.equal(short.code, 0, short.stdout);
      assert.equal(short.body.ok, true);
      assert.equal(short.body.path, args.at(-1));
      assert.ok(short.stdout.length < 1000, `${name} receipt is ${short.stdout.length} characters`);
      assertMatchesSchema(name, short.body);

      const full = await json([...args, "--json", "--full"]);
      assert.equal(full.code, 0, full.stdout);
      assert.equal(full.body.path, args.at(-1));
      assert.equal(full.body.outputPath, args.at(-1));
      for (const [key, value] of Object.entries(RESULTS[name])) {
        if (key !== "outputPath") assert.deepEqual(full.body[key], value, `${name} --full ${key}`);
      }
      assertMatchesSchema(name, full.body);
    });
  }

  it("identify-speakers keeps mixed --speaker and --speakers names in command-line order", async t => {
    const tool = t.mock.method(globalThis, "standIn");
    const { code, stdout } = await run([
      ...saved["identify-speakers"], "--offline", "--json",
      "--speaker", " Host ", "--speakers=Guest, , Analyst", "--speaker=Lee, Jr.", "--speakers", "Reporter",
    ]);
    assert.equal(code, 0, stdout);
    assert.deepEqual(tool.mock.calls[0].arguments[1].speakerNames, ["Host", "Guest", "Analyst", "Lee, Jr.", "Reporter"]);
  });

  it("identify-speakers keeps default labels for blank names and treats the file after -- as a path", async t => {
    const tool = t.mock.method(globalThis, "standIn");
    const { code, stdout } = await run([
      "identify-speakers", "--offline", "--json", "--speakers", " , ", "--speaker=", "--", "--speaker=call.wav",
    ]);
    assert.equal(code, 0, stdout);
    const options = tool.mock.calls[0].arguments[1];
    assert.equal(options.speakerNames, undefined);
    assert.equal(options.inputPath, "--speaker=call.wav");
  });

  it("keeps the transcript in the reply when nothing was saved", async () => {
    const { body } = await json(["transcribe", "memo.wav", "--json"]);
    assert.equal(body.text, LONG);
    assert.equal(body.srt, LONG);
    assert.equal(body.path, null);
    assertMatchesSchema("transcribe", body);
  });

  it("find-moments --quiet prints only the saved report path and preserves --json", async (t) => {
    const path = "/out/board notes.json";
    t.mock.method(globalThis, "standIn", (name, { outputPath, onProgress }) => {
      onProgress?.("Indexing video frames");
      return { ...RESULTS[name], outputPath: outputPath ? path : null };
    });
    const search = ["find-moments", "demo.mp4", "-q", "whiteboard", "--offline"];
    const save = [...search, "-o", "board notes"];
    assert.deepEqual(await run(["--quiet", ...save]), { code: 0, stdout: path + "\n", stderr: "" });
    assert.match((await run([...search, "--quiet"])).stdout, /^#1 /);
    const receipt = await json([...save, "--quiet", "--json"]);
    assert.equal(receipt.stderr, "");
    assert.equal(receipt.body.path, path);
    assert.equal(receipt.stdout, (await json([...save, "--json"])).stdout);
  });

  it("still prints the transcript to people", async () => {
    assert.equal((await run(["transcribe", "memo.wav", "-q"])).stdout.trim(), LONG.trim());
  });

  for (const name of ["speak", "reframe-video"]) it(`${name} prints a warning about its result, also with --quiet`, async (t) => {
    const made = { ...RESULTS[name], path: saved[name].at(-1), warning: "Something is missing." };
    t.mock.method(globalThis, "standIn", () => made);
    for (const quiet of [[], ["--quiet"]]) {
      const { code, stdout, stderr } = await run([...saved[name], ...quiet]);
      assert.equal(code, 0);
      assert.ok(stdout.includes(made.path));
      assert.match(stderr, /^(Warning: )?Something is missing\.\n$/);
    }
    const { body, stderr } = await json([...saved[name], "--json"]);
    assert.ok(body.warning);
    if (name === "speak") assert.equal(stderr, "");
  });
});

describe("list and schema", () => {
  it("describe a tool the same way and print each schema once", async () => {
    const list = await json(["list", "--json"]);
    assert.ok(Buffer.byteLength(list.stdout) < 15_000, `list --json is ${Buffer.byteLength(list.stdout)} bytes`);
    assert.ok(LOCAL_TOOLS.length >= 11);
    assert.equal(list.body.tools.length, LOCAL_TOOLS.length);
    const listed = [...list.body.tools, list.body.batch];
    const all = await json(["schema"]);
    const catalog = [...LOCAL_TOOLS, BATCH];
    assert.deepEqual(listed.map((tool) => tool.mcpName), catalog.map((tool) => tool.mcpName));
    const stepNames = new Set(list.body.tools.map(t => t.cliName));
    for (const tool of list.body.tools) stepNames.add(tool.mcpName);
    assert.deepEqual((await json(["schema", "run_batch"])).body.input.properties.steps.items.enum, [...stepNames]);

    for (const [i, tool] of listed.entries()) {
      // Only the descriptive prose can change. Preserve identifiers, examples,
      // download information, empty-call hints and legacy media summary keys.
      for (const [key, value] of Object.entries(catalog[i])) {
        if (key === "jsonSchema") continue;
        if (["summary", "inputSummary", "outputSummary", "input", "output"].includes(key)) {
          assert.match(tool[key], /\S/);
        } else {
          assert.deepEqual(tool[key], value, tool.cliName + "." + key);
        }
      }
      assert.deepEqual(tool.composition ?? null, compositionFor(tool.cliName));
      for (const name of [tool.cliName, tool.mcpName]) {
        const { stdout, body } = await json(["schema", name]);
        assert.deepEqual(body, { ok: true, ...tool, ...catalog[i].jsonSchema });
        assert.equal(stdout, `${JSON.stringify(body)}\n`, "no spaces an agent has to read");
      }
    }
    assert.deepEqual([...all.body.tools, all.body.batch], listed.map((tool, i) => ({ ...tool, ...catalog[i].jsonSchema })));
  });

  it("name every command to people", async () => {
    const { stdout } = await run(["list"]);
    for (const { cliName, mcpName } of [...LOCAL_TOOLS, BATCH]) assert.ok(stdout.includes(`${cliName}  (MCP: ${mcpName})`), cliName);
    assert.doesNotMatch(stdout, /undefined/);
  });
});

describe("batch", () => {
  const summary = { ok: true, total: 100, succeeded: 100, failed: 0, skipped: 0, manifestPath: "/out/manifest.json", outputDir: "/out" };
  const batch = (args, result = summary) => {
    const calls = [];
    return json(["batch", ...args, "--json"], { runBatch: async (options) => { calls.push(options); return result; } })
      .then((done) => ({ ...done, calls }));
  };

  it("prints a warning about its files, also with --quiet", async () => {
    const io = { runBatch: async () => ({ ...summary, warning: "Check the manifest." }) }, args = ["batch", "a.txt", "--steps", "speak", "-o", "/out"];
    assert.match((await run(args, io)).stdout, /100 of 100 done · Check the manifest\./);
    assert.deepEqual(await run([...args, "--quiet"], io), { code: 0, stdout: "/out\n", stderr: "Check the manifest.\n" });
  });

  it("lists the blocker once and keeps every pending item in the JSON preview", async () => {
    const items = [
      { index: 1, reason: "missing_input" },
      ...Array.from({ length: 100 }, (_, i) => ({ index: i + 2, reason: "fail_fast" })),
    ];
    const preview = {
      ok: true, dryRun: true, total: items.length, wouldRun: 0, skipped: 0, blocked: 1, pending: 100,
      collisions: 0, unsupported: 0, omitted: { files: 1, folders: 1 }, estimatedDownloadBytes: 0,
      readiness: { status: "no-work", missingBytes: 0, tools: [] }, items,
    };
    const args = ["batch", "/in", "--steps", "transcribe", "-o", "/out", "--dry-run", "--fail-fast", "--offline"];
    const io = { runBatch: async () => preview };
    const { stdout, code } = await run(args, io);
    assert.equal(code, 0);
    assert.match(stdout, /1 blocked · 100 pending/);
    assert.match(stdout, /Item 1 · missing input/);
    assert.doesNotMatch(stdout, /fail.fast|Item 2/);
    assert.match(stdout, /excluded files 1 · excluded subfolders 1/);
    assert.deepEqual((await json([...args, "--json"], io)).body, preview);
  });

  it("accepts CLI and MCP batch steps and passes canonical names to the planner", async () => {
    const { input } = (await json(["schema", "batch"])).body;
    const validate = new AjvJsonSchemaValidator().getValidator(input);
    for (const { cliName, mcpName } of LOCAL_TOOLS) {
      for (const name of new Set([cliName, mcpName])) {
        assert.ok(validate({ inputs: ["files"], steps: [name], outputDir: "/out" }).valid, name);
        const { code, calls } = await batch(["files", "--steps", name, "-o", "/out", "--offline"]);
        assert.equal(code, 0, name);
        assert.deepEqual(calls[0].steps, [cliName]);
      }
    }
    for (const name of ["batch", "run_batch", "run_tool", "transcribe_audio", "unknown_step"]) {
      assert.equal(validate({ inputs: ["files"], steps: [name], outputDir: "/out" }).valid, false, name);
      const { code, calls } = await batch(["files", "--steps", name, "-o", "/out", "--offline"]);
      assert.equal(code, 2, name);
      assert.equal(calls.length, 0);
    }
  });

  it("passes one plan for many inputs and returns only the summary", async () => {
    const { code, body, calls } = await batch(
      ["one.mp4", "videos", "--steps", "edit_video, transcribe", "-o", "/out", "--format", "srt", "--offline"],
      { ...summary, items: Array(100).fill({ text: LONG, inputPath: "/in/a.wav", status: "succeeded", reason: "ok" }) },
    );
    assert.equal(code, 0);
    assert.doesNotMatch(JSON.stringify(body), /harbor opens/);
    assert.equal(body.items.length, 100);
    assert.equal(body.items[0].status, "succeeded");
    assert.ok(!("text" in body.items[0]));
    const { items, ...counts } = body;
    assert.deepEqual(counts, summary);
    assert.equal(calls.length, 1);
    const { signal, onProgress, ...options } = calls[0];
    assert.equal(typeof onProgress, "function");
    assert.ok(signal instanceof AbortSignal);
    assert.deepEqual(options, { inputs: ["one.mp4", "videos"], steps: ["edit-video", "transcribe"], outputDir: "/out", format: "srt", offline: true });
  });

  it("exits 5 when some files failed and 1 when none succeeded", async () => {
    const { code, body } = await batch(["videos", "--steps", "transcribe", "-o", "/out"], { ...summary, ok: false, succeeded: 99, failed: 1 });
    assert.equal(code, 5);
    assert.equal(body.ok, false);
    assert.equal(body.succeeded, 99);
    assert.equal(body.failed, 1);
    assert.equal(body.error.code, "batch_incomplete");
    assert.equal(body.error.exitCode, 5);
    assert.match(body.error.message, /1 of 100 files failed/);
    assert.match(body.error.hint, /manifest\.json/);
    const none = await batch(["videos", "--steps", "transcribe", "-o", "/out"], { ...summary, ok: false, succeeded: 0, failed: 100 });
    assert.equal(none.code, 1);
    assert.equal(none.body.error.code, "batch_failed");
    assert.equal(none.body.error.exitCode, 1);
  });

  it("never reports success for a failed file, whatever ok says", async () => {
    const { code, body } = await batch(["videos", "--steps", "transcribe", "-o", "/out"], { ...summary, succeeded: 99, failed: 1 });
    assert.equal(code, 5);
    assert.equal(body.ok, false);
  });

  it("passes --fail-fast through to the runner", async () => {
    const { code, calls } = await batch(["videos", "--steps", "transcribe", "-o", "/out", "--fail-fast"]);
    assert.equal(code, 0);
    assert.equal(calls[0].failFast, true);
  });

  it("names pending files after a fail-fast stop and still exits 5 when some succeeded", async () => {
    const stopped = {
      ...summary, ok: false, succeeded: 1, failed: 1, skipped: 0, pending: 98,
      items: [
        { inputPath: "/in/a.wav", status: "succeeded", reason: "ok", elapsedMs: 12 },
        { inputPath: "/in/b.wav", status: "failed", reason: "corrupt_input", error: { step: "transcribe", code: "invalid_input", reason: "corrupt_input", message: "Could not read this recording." } },
        { inputPath: "/in/c.wav", status: "pending", reason: "fail_fast" },
      ],
    };
    const { code, body } = await batch(["videos", "--steps", "transcribe", "-o", "/out", "--fail-fast"], stopped);
    assert.equal(code, 5);
    assert.equal(body.pending, 98);
    assert.equal(body.error.code, "batch_incomplete");
    assert.equal(body.items[2].status, "pending");
    assert.equal(body.items[2].reason, "fail_fast");
    const { stdout } = await run(["batch", "videos", "--steps", "transcribe", "-o", "/out"], { runBatch: async () => stopped });
    assert.match(stdout, /1 of 100 done · 1 failed · 98 not started/);
  });

  it("names the files that failed and why, up to five, and what to do", async () => {
    const args = ["batch", "videos", "--steps", "clean-audio", "-o", "/out"];
    const bad = (n, error = {}, reason = "corrupt_input") => ({
      inputPath: `/in/bad-${n}.mp3`, status: "failed", reason,
      error: { step: "clean-audio", code: "invalid_input", reason, message: "Could not read the audio in this file.", hint: "Try another file.", ...error },
    });
    const tell = async (items, extra = []) => {
      const result = { ...summary, ok: false, succeeded: 100 - items.length, failed: items.length, items, firstFailure: { file: "bad-1.mp3", path: "/in/bad-1.mp3", step: "clean-audio", code: "invalid_input" } };
      return run([...args, ...extra], { runBatch: async () => result });
    };
    const one = await tell([bad(1)]);
    assert.equal(one.stderr, "Failed: bad-1.mp3 (clean-audio): Could not read the audio in this file.\nFix or remove it, then run the same command again. Finished files are kept.\n");
    assert.equal(one.stdout, "/out\n99 of 100 done · 1 failed\nFull list: /out/manifest.json\n");
    assert.match((await tell([bad(1)], ["-q"])).stderr, /^Error: 1 of 100 files failed\.\nFailed: bad-1\.mp3 /);

    const many = (await tell(Array.from({ length: 17 }, (_, i) => bad(i + 1)))).stderr;
    assert.equal(many.match(/^Failed: /gm).length, 5);
    assert.match(many, /\nand 12 more\nFix or remove them, /);

    // The full path is in the list. A problem that is not the file's keeps its own fix, and system text stays out.
    assert.match((await tell([bad(1, { message: "This file is empty: /in/bad-1.mp3" }, "empty_input")])).stderr, /: This file is empty\.\n/);
    assert.match((await tell([bad(1, { code: "network_error", hint: "Check your connection." }, "step_failed")])).stderr, /\nCheck your connection\.\n/);
    assert.doesNotMatch((await tell([bad(1, { code: "error", message: "avcodec: secret" }, "step_failed")])).stderr, /avcodec/);

    const { firstFailure } = JSON.parse((await tell([bad(1)], ["--json"])).stdout);
    assert.deepEqual([firstFailure.path, firstFailure.message], ["/in/bad-1.mp3", "Could not read the audio in this file."]);
    // The reply for an agent gives the reason without a path or a system's own words.
    const reason = async (error) => JSON.parse((await tell([bad(1, error)], ["--json"])).stdout).firstFailure.message;
    assert.equal(await reason({ message: "A file this batch did not make is in the way: /out/private.png" }), "A file this batch did not make is in the way.");
    assert.equal(await reason({ message: "Could not open /in/private.mp3 today." }), undefined);
    assert.equal(await reason({ code: "ENOENT", message: "avcodec: secret" }), undefined);
  });

  it("says in words that the drive is full, and keeps the code", async (t) => {
    const standIn = globalThis.standIn;
    t.after(() => { globalThis.standIn = standIn; });
    for (const code of ["ENOSPC", "EDQUOT"]) {
      globalThis.standIn = () => { throw Object.assign(new Error(`${code}: no space left on device, write`), { code }); };
      for (const args of [["clean-audio", "a.wav"], ["upscale", "a.png"], ["edit-video", "a.mp4"], ["reframe-video", "a.mp4"]]) {
        const { stderr } = await run([...args, "-q"]);
        assert.equal(stderr, "Error: There is not enough space to save this file.\nHint: Free up space or choose another drive, then try again.\n");
        assert.equal((await json([...args, "--json"])).body.error.code, code);
      }
    }
  });

  it("names the recordings that had no speech", async () => {
    const outputs = [{ tool: "transcribe", path: "/out/silent.srt", bytes: 0, warning: "No speech was found, so this file is empty." }];
    const items = [{ inputPath: "/in/silent.wav", status: "succeeded", reason: "ok", outputs }, { inputPath: "/in/talk.wav", status: "succeeded", reason: "ok" }];
    const result = { ...summary, total: 2, succeeded: 2, skipped: 0, items, warning: "No speech was found in 1 file. The manifest says which." };
    const args = ["batch", "in", "--steps", "transcribe", "-o", "/out"], io = { runBatch: async () => result };
    const { code, stdout } = await run(args, io);
    assert.equal(code, 0);
    assert.match(stdout, /\n2 of 2 done · no speech in 1: silent\.wav\n/);
    const { body } = await json([...args, "--json"], io);
    assert.equal(body.warning, result.warning);
    assert.equal(body.items[0].outputs[0].warning, outputs[0].warning);
  });

  it("shows one download total for the files of a tool, and starts again for the next", async (t) => {
    const { createProgressLogger } = await import("../src/cli-runtime.mjs");
    const lines = [];
    let now = 0;
    t.mock.method(performance, "now", () => now += 2000);
    const log = createProgressLogger((line) => lines.push(line));
    const MB = 2 ** 20;
    const file = (fileName, total) => ({ modelKey: "words", fileName, total: total * MB });
    log({ stage: "download", downloads: [file("a.onnx", 8), file("b.onnx", 20)] });
    log({ ...file("a.onnx", 8), loaded: 7 * MB });
    log({ ...file("a.onnx", 8), loaded: 8 * MB });
    log({ ...file("b.onnx", 20), loaded: 20 * MB });
    log({ stage: "download", downloads: [file("c.onnx", 4)] });
    log({ ...file("c.onnx", 4), loaded: MB });
    assert.deepEqual(lines, [
      "Downloading the model, first use only: 7 of 28 MB (25%)",
      "Downloading the model, first use only: 28 of 28 MB (100%)",
      "Downloading the model, first use only: 1.0 of 4.0 MB (25%)",
    ]);
  });

  it("prints one line per file and step, and percents only for a long step", async (t) => {
    const { createProgressLogger } = await import("../src/cli-runtime.mjs");
    const lines = [];
    let now = 0;
    t.mock.method(performance, "now", () => now);
    const log = createProgressLogger((line) => lines.push(line));
    const tell = (item, message, progress) => log({ stage: "decode", message: `[${item}/2] a.wav: ${message}`, progress, batch: { item, step: 1, tool: "clean-audio" } });
    tell(1, "clean-audio");
    tell(1, "Decoding", 0);
    tell(1, "Done", 1);
    tell(2, "clean-audio");
    now = 6000;
    tell(2, "Decoding", 0.5);
    assert.deepEqual(lines, ["[1/2] a.wav: clean-audio", "[2/2] a.wav: clean-audio", "[decode] [2/2] a.wav: Decoding (50%)"]);
  });

  it("exits 1 when fail-fast stops before any file succeeds", async () => {
    const { code, body } = await batch(["videos", "--steps", "transcribe", "-o", "/out", "--fail-fast"], {
      ...summary, ok: false, succeeded: 0, failed: 1, skipped: 0, pending: 99,
    });
    assert.equal(code, 1);
    assert.equal(body.error.code, "batch_failed");
    assert.equal(body.error.exitCode, 1);
  });

  it("counts files an earlier run finished once in the summary for people", async () => {
    const { stdout } = await run(["batch", "videos", "--steps", "transcribe", "-o", "/out"], { runBatch: async () => ({ ...summary, skipped: 98 }) });
    assert.match(stdout, /^\/out\n100 of 100 done · 98 already finished\nFull list: \/out\/manifest\.json\n$/);
  });

  it("says what a folder scan left out and passes on a warning", async () => {
    const extra = { ...summary, omitted: { files: 3, folders: 2 }, warning: "Check the manifest." };
    const { body } = await batch(["videos", "--steps", "transcribe", "-o", "/out"], extra);
    assert.deepEqual(body, extra);
    const { stdout } = await run(["batch", "videos", "--steps", "transcribe", "-o", "/out"], { runBatch: async () => extra });
    assert.match(stdout, /3 files left out: not a type these tools open · 2 subfolders left out/);
    const one = await run(["batch", "videos", "--steps", "transcribe", "-o", "/out"], { runBatch: async () => ({ ...summary, omitted: { files: 1, folders: 0 } }) });
    assert.match(one.stdout, /100 of 100 done · 1 file left out: not a type these tools open\n/);
    assert.match(stdout, /Check the manifest\./);
  });

  it("tells someone who stopped a batch how to continue", async () => {
    const stop = AbortSignal.abort();
    const { code, body } = await json(["batch", "videos", "--steps", "transcribe", "-o", "/out", "--json"],
      { signal: stop, runBatch: async ({ signal }) => signal.throwIfAborted() });
    assert.equal(code, 1);
    assert.equal(body.error.code, "aborted");
    assert.match(body.error.hint, /same command again/);
  });

  it("says what to run when a tool for one file is given two, without repeating their names", async () => {
    for (const { cliName } of LOCAL_TOOLS.filter((tool) => tool.cliName !== "speak")) {
      const { code, stdout } = await run([cliName, "private-one.wav", "private-two.wav", "--json"]);
      const { error } = JSON.parse(stdout);
      assert.equal(code, 2, cliName);
      assert.equal(error.code, "invalid_input");
      assert.equal(error.message, `${cliName} takes one file at a time.`);
      assert.match(error.hint, new RegExp(`tooldrawer batch \\S+ \\S+ --steps ${cliName} -o finished`));
      assert.match(error.hint, /put quotes around it/);
      assert.doesNotMatch(stdout, /private/);
    }
  });

  it("says when nothing was changed or found, and writes long times as minutes", async (t) => {
    const standIn = globalThis.standIn;
    t.after(() => { globalThis.standIn = standIn; });
    globalThis.standIn = (name, options) => ({ ...standIn(name, options), durationSec: 852, bytes: 81_788_928 });
    assert.match((await run(["clean-audio", "talk.wav", "-o", "a.wav", "--shorten-pauses"])).stdout, /^a\.wav\n14:12 · 78 MB · no pause was long enough to shorten\n$/);
    assert.doesNotMatch((await run(["clean-audio", "talk.wav", "-o", "a.wav"])).stdout, /pause/);
    assert.match((await run(["edit-video", "a.mp4", "-o", "b.mp4"])).stdout, /\n14:12 · /);
    globalThis.standIn = (name, options) => ({ ...standIn(name, options), durationSec: 3725, moments: [{ start: 58, end: 62.4, peakSec: 61, score: 0.4, confidence: "high", rank: 1 }] });
    assert.match((await run(["find-moments", "a.mp4", "-q", "a dog"])).stdout, /1:02:05[^]*#1 {2}58\.0s-1:02 \(peak 1:01\)/);
    globalThis.standIn = (name, options) => ({ ...standIn(name, options), matchCount: 0, moments: [], mode: options.highlights ? "highlights" : options.imagePath ? "image" : "query" });
    const none = await run(["find-moments", "a.mp4", "-q", "a dog"]);
    assert.equal(none.code, 0);
    assert.match(none.stdout, /\nNothing in this video matched\. Try other words, or --highlights to see the busiest parts\./);
    assert.match((await run(["find-moments", "a.mp4", "--highlights"])).stdout, /Nothing stood out in this video/);
    assert.doesNotMatch((await run(["find-moments", "a.mp4", "-q", "a dog", "--quiet"])).stdout, /Nothing/);
  });

  it("does not claim to have removed music when it found almost none", async (t) => {
    const standIn = globalThis.standIn;
    t.after(() => { globalThis.standIn = standIn; });
    for (const [musicRemovedDb, words] of [[0, "almost no music was found in this recording"], [0.49, "almost no music was found in this recording"], [0.5, "music removed"], [14.2, "music removed"]]) {
      globalThis.standIn = (name, options) => ({ ...standIn(name, options), musicRemovedDb, videoCopied: false });
      const { stdout } = await run(["remove-music", "talk.wav", "-o", "voice.wav"]);
      assert.ok(stdout.endsWith(` · ${words}\n`), stdout);
      assert.equal(JSON.parse((await run(["remove-music", "talk.wav", "-o", "voice.wav", "--json", "--full"])).stdout).musicRemovedDb, musicRemovedDb);
    }
  });

  it("says a stopped tool saved nothing, without calling it an error", async (t) => {
    const standIn = globalThis.standIn;
    t.after(() => { globalThis.standIn = standIn; });
    globalThis.standIn = (_, { signal }) => signal.throwIfAborted();
    const io = { signal: AbortSignal.abort() };
    for (const { cliName } of LOCAL_TOOLS) {
      const args = [cliName, cliName === "speak" ? "Hello." : "a.mp4"];
      const { code, stderr } = await run([...args, "--quiet"], io);
      assert.deepEqual([code, stderr], [1, "Stopped. Nothing was saved.\n"], cliName);
      assert.equal((await json([...args, "--json"], io)).body.error.code, "aborted");
    }
  });

  it("cleans real files through the real runner, reports one bad file and resumes", async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "tooldrawer-cli-batch-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const inputs = join(dir, "in"), out = join(dir, "out");
    await mkdir(inputs);
    const samples = Float32Array.from({ length: 48000 }, (_, i) => 0.2 * Math.sin(i / 20));
    const recording = Buffer.from(await encodeWav([samples], 48000).arrayBuffer());
    await writeFile(join(inputs, "good.wav"), recording);
    await writeFile(join(inputs, "bad.wav"), "not a recording");
    // A separate process: the stand-ins above would replace the real tool here.
    const bin = fileURLToPath(new URL("../bin/tooldrawer.mjs", import.meta.url));
    const go = () => new Promise((done) => execFile(process.execPath,
      [bin, "batch", inputs, "--steps", "clean-audio", "-o", out, "--offline", "--json"],
      { env: { ...process.env, TOOLDRAWER_CACHE_DIR: join(dir, "cache") } },
      (error, stdout, stderr) => done({ code: error?.code ?? 0, body: JSON.parse(stdout), stderr })));

    const first = await go();
    assert.equal(first.code, 5);
    assert.deepEqual([first.body.ok, first.body.total, first.body.succeeded, first.body.failed, first.body.skipped], [false, 2, 1, 1, 0]);
    assert.match(first.stderr, /good\.wav/);
    const manifest = JSON.parse(await readFile(first.body.manifestPath, "utf8"));
    const saved = manifest.items.find((item) => item.status === "succeeded").outputs[0].path;
    assert.equal((await readFile(saved)).toString("latin1", 0, 4), "RIFF");

    await writeFile(join(inputs, "bad.wav"), recording);
    const second = await go();
    assert.equal(second.code, 0, JSON.stringify(second.body));
    assert.deepEqual([second.body.ok, second.body.succeeded, second.body.failed, second.body.skipped], [true, 2, 0, 1]);
  });

  it("rejects an incomplete or unknown plan before any work", async () => {
    for (const [args, message] of [
      [["--steps", "transcribe", "-o", "/out"], /Missing files/],
      [["a.wav", "-o", "/out"], /Missing --steps/],
      [["a.wav", "--steps", "transcribe"], /Missing output folder/],
      [["a.wav", "--steps", "transcribe,", "-o", "/out"], /empty step/],
      [["a.wav", "--steps", "translate", "-o", "/out"], /Unknown tool "translate"/],
      [["a.wav", "--steps", "transcribe", "-o", "/out", "--format", "pdf"], /Unsupported --format/],
    ]) {
      const { code, body, calls } = await batch(args);
      assert.equal(code, 2, args.join(" "));
      assert.match(body.error.message, message);
      assert.equal(calls.length, 0);
    }
  });

  it("has help, and the main help lists it", async () => {
    for (const args of [["batch", "--help"], ["help", "batch"]]) {
      const { code, stdout } = await run(args);
      assert.equal(code, 0);
      for (const flag of ["--steps", "--out", "--format", "--fail-fast", "--offline", "--json"]) assert.ok(stdout.includes(flag), flag);
    }
    assert.match((await run(["--help"])).stdout, /^ {2}batch /m);
  });
});
