// Per-tool scenarios for scripts/verify-local-package.mjs. Each scenario runs
// against the packed, installed package and checks the result itself (audio,
// pixels, text), not only `ok: true`.
//
// A new CLI/MCP tool needs an entry here. The verifier fails when the
// installed catalog lists a tool without one.
//
// Scenario phases, all optional except one CLI phase and `mcp`:
//   offline(ctx)     runs before any model download, network blocked
//   offlineMiss(ctx) returns CLI args that must fail with exit 3 on an empty cache
//   cli(ctx)         runs after downloads, network blocked, with --offline
//   mcp(ctx)         runs over a real stdio MCP connection, network blocked
// A tool that needs more than Node also has:
//   blocker()        null when this computer can run it, otherwise { reason, ... }
//   refusal(ctx, blocker)  replaces the phases above on a computer that cannot:
//                    checks that the tool says what is missing
// Set dependsOnModels when the cli/mcp phases need another tool's model even
// though this tool downloads nothing; --skip-models then skips them.
//
// ctx: { dir, speechDir, state, sharp, cli(args, opts), mcp(name, args, opts), measure(key, value), warn(message) }
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  SRT_RANGE,
  VTT_RANGE,
  encodeWav16,
  noisyTwoBursts,
  parseWav,
  rms,
  sha256Hex,
  syntheticVoice,
  syntheticVowel,
  trimActive,
  upsample2x,
} from "./checks.mjs";
import { makeEditVideo, repeatVideo } from "./make-edit-video.mjs";
import { VIDEO, parseMp4, checkEditedVideo, checkEditedWords, checkReframedVideo, videoBlocker } from "./video.mjs";

// The tools every release must keep. More may be added.
export const REQUIRED_TOOLS = Object.freeze([
  "speak",
  "transcribe",
  "cutout",
  "upscale",
  "clean_audio",
  "edit_video",
  "add_captions",
  "reframe_video",
  "find_moments",
  "identify_speakers",
  "remove_music",
]);

const KITE = "The red kite sailed over the dunes.";

// --------------------------------------------------------------- helpers

async function readWritten(result, expectedPath) {
  assert.equal(path.resolve(result.path), path.resolve(expectedPath), "Reported path differs from the requested path");
  const bytes = await readFile(result.path);
  assert.equal(result.bytes, bytes.length, "Reported bytes differ from the file on disk");
  assert.equal(result.sha256, sha256Hex(bytes), "Reported sha256 differs from the file on disk");
  return bytes;
}

async function readReported(result) {
  const bytes = await readFile(result.path);
  assert.equal(result.bytes, bytes.length, "Reported bytes differ from the file on disk");
  assert.equal(result.sha256, sha256Hex(bytes), "Reported sha256 differs from the file on disk");
  return bytes;
}

function assertResourceLink(reply, mimeType) {
  const link = reply.result.content.find((item) => item.type === "resource_link");
  assert.ok(link, "Reply has no resource_link for the written file");
  assert.equal(link.mimeType, mimeType);
  assert.equal(path.resolve(fileURLToPath(link.uri)), path.resolve(reply.data.path), "resource_link points elsewhere");
}

async function writeOnce(ctx, key, filePath, make) {
  if (!ctx.state[key]) {
    await make(filePath);
    ctx.state[key] = filePath;
  }
  return ctx.state[key];
}

function probeWav(ctx) {
  return writeOnce(ctx, "probeWav", path.join(ctx.dir, "probe.wav"), (file) =>
    writeFile(file, encodeWav16(syntheticVoice(16000, 1.5), 16000)),
  );
}

function mugPng(ctx) {
  // A dark mug on a bright backdrop: corners must turn transparent, the body opaque.
  return writeOnce(ctx, "mugPng", path.join(ctx.dir, "mug.png"), (file) =>
    ctx.sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512">
      <defs><linearGradient id="b" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stop-color="#111827"/><stop offset="30%" stop-color="#374151"/><stop offset="100%" stop-color="#0f172a"/>
      </linearGradient></defs>
      <rect width="512" height="512" fill="#f4f5f7"/>
      <path d="M 342 186 C 414 186, 414 328, 342 328" fill="none" stroke="#1f2937" stroke-width="28" stroke-linecap="round"/>
      <rect x="148" y="138" width="206" height="238" rx="28" ry="28" fill="url(#b)"/>
      <ellipse cx="251" cy="144" rx="103" ry="22" fill="#4b5563"/>
      <ellipse cx="251" cy="146" rx="91" ry="15" fill="#1c1917"/>
      <ellipse cx="251" cy="368" rx="94" ry="12" fill="#090d16"/>
    </svg>`)).png().toFile(file),
  );
}

async function rgba(ctx, bytes) {
  const { data, info } = await ctx.sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { info, at: (x, y) => [...data.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 4)] };
}

async function assertEnlargedMug(ctx, bytes, width) {
  const img = await rgba(ctx, bytes);
  assert.equal(img.info.width, width);
  assert.equal(img.info.height, width);
  assert.ok(img.at(10, 10)[0] > 230, "Light backdrop was lost");
  assert.ok(img.at(width / 2, width / 2)[0] < 80, "Dark mug was lost");
}

async function assertCutout(ctx, bytes) {
  const img = await rgba(ctx, bytes);
  assert.equal(img.info.width, 512);
  assert.equal(img.info.height, 512);
  for (const [x, y] of [[10, 10], [501, 10], [10, 501], [501, 501]]) {
    assert.ok(img.at(x, y)[3] < 32, `Corner (${x},${y}) should be transparent, alpha ${img.at(x, y)[3]}`);
  }
  assert.ok(img.at(256, 260)[3] > 200, `Mug body should be opaque, alpha ${img.at(256, 260)[3]}`);
}

async function noisySpeechWav(ctx, name) {
  const kite = ctx.state.kite?.wav;
  assert.ok(kite, "speak must produce a WAV before this step");
  const speech = trimActive(upsample2x(kite.samples), 48000, 1.5);
  const { samples, quiet } = noisyTwoBursts(speech, 48000);
  const file = path.join(ctx.dir, name);
  await writeFile(file, encodeWav16(samples, 48000));
  return { file, samples, quiet, speech, speechLength: speech.length, kiteSha256: sha256Hex(await readFile(ctx.state.kite.path)) };
}

// A copy, so a tool that writes over its input cannot touch the repository's file.
function updateMp4(ctx) {
  return writeOnce(ctx, "updateMp4", path.join(ctx.dir, "update.mp4"), async file => {
    makeEditVideo(file);
    const input = await readFile(file);
    const { tracks, durationSec } = parseMp4(input);
    assert.ok(Math.abs(durationSec - VIDEO.durationSec) < 0.05);
    assert.deepEqual(tracks.map(t => t.codec), ["avc1", "mp4a"]);
    assert.deepEqual([tracks[0].width, tracks[0].height, tracks[0].samples], [VIDEO.width, VIDEO.height, VIDEO.frames]);
    ctx.state.originalHash = sha256Hex(input);
  });
}

async function assertInputKept(ctx) {
  assert.equal(sha256Hex(await readFile(await updateMp4(ctx))), ctx.state.originalHash, "The original video was changed");
}

// Chrome's encoder verdict alone cannot tell us whether the CLI can render.
// `runs`: the installed copy's own probe found every FFmpeg part this tool needs, so
// its real exports must be tested here, not skipped.
function editingBlocker(chrome, video) {
  const blocker = videoBlocker(chrome, video);
  if (!blocker) return null;
  const native = video?.native;
  const runs = Boolean(this.cliName === "add-captions" ? native?.captions : native?.ffprobe && native.h264 && native.aac);
  const fallback = runs || (this.cliName === "edit-video" && chrome === "missing");
  return { ...blocker, fallback, runs };
}

async function checkVideoRefusal(ctx, { says, fallback }) {
  const args = await this.offlineMiss(ctx);
  const { json } = await ctx.cli(args, { expectExit: fallback ? 3 : 4 });
  const { code, message, hint } = json.error;
  if (fallback) {
    assert.equal(code, "network_error");
    assert.match(message, /model.*offline/i);
    assert.ok(hint?.includes(`\`tooldrawer cache prepare ${this.cliName}\``), "Expected the offline cache command for this tool");
  } else {
    assert.equal(code, "unsupported");
    assert.match(`${message} ${hint}`, says);
  }
  assert.ok(!existsSync(args[args.indexOf("-o") + 1]), "A refused video left an output file");
}

// Each run starts Chrome and loads every model again.
const VIDEO_TIMEOUT_MS = 900_000;

// --------------------------------------------------------------- fixtures

export const FIXTURES = Object.freeze([
  {
    cliName: "speak",
    mcpName: "speak",
    offlineMiss: () => ["speak", "Offline probe.", "--offline", "--json"],
    async cli(ctx) {
      const out = path.join(ctx.dir, "kite.wav");
      const { json, ms } = await ctx.cli(["speak", KITE, "--voice", "af_heart", "-o", out, "--offline", "--json"], { budget: "speak.cli" });
      assert.equal(json.tool, "speak");
      assert.equal(json.voice, "af_heart");
      assert.equal(json.sampleRate, 24000);
      const wav = parseWav(await readWritten(json, out));
      assert.equal(wav.channels, 1);
      assert.equal(wav.sampleRate, 24000);
      assert.ok(wav.rms > 0.01, `Speech is silent (rms ${wav.rms.toFixed(4)})`);
      assert.ok(wav.durationSec >= 1 && wav.durationSec <= 8, `Unexpected length ${wav.durationSec.toFixed(2)} s`);
      assert.ok(Math.abs(json.durationSec - wav.durationSec) < 0.05, "Reported duration differs from the WAV");
      ctx.measure("speak.rtf", ms / 1000 / wav.durationSec);
      ctx.state.kite = { path: out, wav };

      // stdin script plus a described voice.
      const piped = path.join(ctx.dir, "piped.wav");
      const second = await ctx.cli(["speak", "--voice", "British male", "-o", piped, "--offline", "--json"], {
        input: "Tests passed on every platform.\n",
      });
      assert.equal(second.json.voice, "bm_george");
      assert.ok(parseWav(await readWritten(second.json, piped)).rms > 0.01, "Piped speech is silent");
    },
    async mcp(ctx) {
      const first = await ctx.mcp("speak", { text: KITE, voice: "af_heart", offline: true });
      const rel = path.relative(ctx.speechDir, first.data.path);
      assert.ok(rel && !rel.startsWith("..") && !path.isAbsolute(rel), `Default output should go to TD_SPEECH_DIR, got ${first.data.path}`);
      const wav = parseWav(await readReported(first.data));
      assert.ok(wav.rms > 0.01, "MCP speech is silent");
      assertResourceLink(first, "audio/wav");
      assert.match(first.data.takeId ?? "", /^[0-9a-f-]{36}$/i, "speak should return a takeId");
      ctx.state.mcpKite = first.data.path;

      const revised = await ctx.mcp("speak", { takeId: first.data.takeId, speed: 1.35, offline: true }, { budget: "speak.mcp.warm" });
      assert.equal(revised.data.speed, 1.35);
      assert.equal(revised.data.voice, "af_heart");
      assert.notEqual(path.resolve(revised.data.path), path.resolve(first.data.path), "A revision must not overwrite the earlier take");
      assert.ok(revised.data.durationSec < first.data.durationSec, "A faster take should be shorter");
      parseWav(await readReported(revised.data));
    },
  },
  {
    cliName: "transcribe",
    mcpName: "transcribe",
    offlineMiss: async (ctx) => ["transcribe", await probeWav(ctx), "--offline", "--json"],
    async cli(ctx) {
      assert.ok(ctx.state.kite, "speak must run first");
      const out = path.join(ctx.dir, "kite.srt");
      const { json, ms } = await ctx.cli(["transcribe", ctx.state.kite.path, "--format", "srt", "-o", out, "--offline", "--json", "--full"], { budget: "transcribe.cli" });
      assert.equal(json.tool, "transcribe");
      assert.match(json.text, /kite/i, `Transcript missed "kite": ${json.text}`);
      assert.match(json.text, /dunes/i, `Transcript missed "dunes": ${json.text}`);
      assert.ok(json.segments?.length >= 1 && json.segments.every((s) => typeof s.start === "number" && s.text.trim()));
      assert.match(json.srt, SRT_RANGE);
      assert.match(json.vtt, /^WEBVTT/);
      const saved = await readFile(out, "utf8");
      assert.match(saved, SRT_RANGE);
      assert.match(saved, /kite/i);
      ctx.measure("transcribe.rtf", ms / 1000 / ctx.state.kite.wav.durationSec);
    },
    async mcp(ctx) {
      assert.ok(ctx.state.mcpKite, "MCP speak must run first");
      const out = path.join(ctx.dir, "mcp-kite.vtt");
      const { data } = await ctx.mcp("transcribe", { inputPath: ctx.state.mcpKite, format: "vtt", outputPath: out, offline: true, full: true });
      assert.match(data.text, /kite/i, `Transcript missed "kite": ${data.text}`);
      const saved = await readFile(out, "utf8");
      assert.match(saved, /^WEBVTT/);
      assert.match(saved, VTT_RANGE);
    },
  },
  {
    cliName: "clean-audio",
    mcpName: "clean_audio",
    dependsOnModels: true, // its cli and mcp phases denoise speech made by speak
    // Bundled runtime: works on an empty cache. Checks file shape only,
    // because the synthetic voice is not real speech.
    async offline(ctx) {
      const voice = syntheticVoice(48000, 1.2);
      const { samples } = noisyTwoBursts(voice, 48000, { seed: 0xc1ea });
      const input = path.join(ctx.dir, "synthetic-noisy.wav");
      await writeFile(input, encodeWav16(samples, 48000));
      const out = path.join(ctx.dir, "synthetic-clean.wav");
      const { json } = await ctx.cli(["clean-audio", input, "-o", out, "--json"]);
      assert.equal(json.tool, "clean-audio");
      assert.equal(json.sampleRate, 48000);
      const wav = parseWav(await readWritten(json, out));
      assert.equal(wav.sampleRate, 48000);
      assert.equal(wav.channels, 1);
      assert.equal(wav.sampleCount, samples.length, "Clean Audio must keep the exact length");

      // A vowel RNNoise hears as a voice: no model, so the same input on every machine.
      // It must keep its level while the pause noise goes. The output hash in the
      // report shows whether the cleaner itself differs between machines.
      const vowel = syntheticVowel(48000, 1.2);
      const burst = noisyTwoBursts(vowel, 48000, { seed: 0xc1ea });
      const vowelIn = path.join(ctx.dir, "vowel-noisy.wav");
      await writeFile(vowelIn, encodeWav16(burst.samples, 48000));
      const vowelOut = path.join(ctx.dir, "vowel-clean.wav");
      const vowelRun = await ctx.cli(["clean-audio", vowelIn, "-o", vowelOut, "--json"]);
      const cleaned = parseWav(await readWritten(vowelRun.json, vowelOut));
      const window = [4800, vowel.length - 4800];
      const kept = rms(cleaned.samples, ...window) / rms(vowel, ...window);
      const pause = rms(cleaned.samples, ...burst.quiet) / rms(burst.samples, ...burst.quiet);
      assert.ok(kept > 0.7, `The vowel should keep its level (kept ${kept.toFixed(2)} of it)`);
      assert.ok(pause < 0.4, `Noise in the pause should drop by 60% (kept ${pause.toFixed(2)} of it)`);
      return { vowelKept: Number(kept.toFixed(3)), vowelSha256: vowelRun.json.sha256 };
    },
    async cli(ctx) {
      const { file, samples, quiet, speech: input, speechLength, kiteSha256 } = await noisySpeechWav(ctx, "noisy-speech.wav");
      const out = path.join(ctx.dir, "clean-speech.wav");
      const { json, ms } = await ctx.cli(["clean-audio", file, "-o", out, "--json"], { budget: "clean-audio.cli" });
      assert.equal(json.pauseCuts, 0);
      const wav = parseWav(await readWritten(json, out));
      assert.equal(wav.sampleCount, samples.length, "Clean Audio must keep the exact length");
      const before = rms(samples, ...quiet);
      const after = rms(wav.samples, ...quiet);
      assert.ok(after < before * 0.4, `Noise in the pause should drop by 60% (before ${before.toFixed(4)}, after ${after.toFixed(4)})`);
      const window = [4800, Math.max(14400, speechLength - 4800)];
      const speech = rms(wav.samples, ...window), spoken = rms(input, ...window);
      // The input level comes from speak on this machine, so report it with any failure.
      const seen = `rms ${speech.toFixed(4)}, input speech rms ${spoken.toFixed(4)}, speak sha256 ${kiteSha256.slice(0, 12)}`;
      assert.ok(speech > 0.02, `Speech should survive denoising (${seen})`);
      assert.ok(speech > spoken * 0.5, `Speech should keep at least half its level (${seen})`);
      ctx.measure("clean-audio.rtf", ms / 1000 / wav.durationSec);

      const shorter = path.join(ctx.dir, "clean-speech-short.wav");
      const cut = await ctx.cli(["clean-audio", file, "-o", shorter, "--shorten-pauses", "--json"]);
      assert.ok(cut.json.pauseCuts >= 1, `Expected a pause cut, got ${cut.json.pauseCuts}`);
      assert.ok(cut.json.removedSec > 0.3, `Expected > 0.3 s removed, got ${cut.json.removedSec}`);
      assert.ok(parseWav(await readWritten(cut.json, shorter)).sampleCount < samples.length);
      return { inputSpeechRms: Number(spoken.toFixed(4)), outputSpeechRms: Number(speech.toFixed(4)), speakSha256: kiteSha256 };
    },
    async mcp(ctx) {
      const { file, samples } = await noisySpeechWav(ctx, "mcp-noisy-speech.wav");
      const out = path.join(ctx.dir, "mcp-clean.wav");
      const reply = await ctx.mcp("clean_audio", { inputPath: file, outputPath: out, shortenPauses: true });
      assert.equal(reply.data.tool, "clean-audio");
      assert.ok(reply.data.pauseCuts >= 1, `Expected a pause cut, got ${reply.data.pauseCuts}`);
      const wav = parseWav(await readWritten(reply.data, out));
      assert.equal(wav.sampleRate, 48000);
      assert.ok(wav.sampleCount < samples.length);
      assertResourceLink(reply, "audio/wav");
    },
  },
  {
    cliName: "upscale",
    mcpName: "upscale",
    offlineMiss: async (ctx) => ["upscale", await mugPng(ctx), "--offline", "--json"],
    async cli(ctx) {
      const out = path.join(ctx.dir, "enlarged.png");
      const { json } = await ctx.cli(["upscale", await mugPng(ctx), "-o", out, "--offline", "--json"], { budget: "upscale.cli" });
      assert.equal(json.tool, "upscale");
      assert.equal(json.detail, 50);
      await assertEnlargedMug(ctx, await readWritten(json, out), 2048);
    },
    async mcp(ctx) {
      const out = path.join(ctx.dir, "mcp-enlarged.png");
      const reply = await ctx.mcp("upscale", {
        inputPath: await mugPng(ctx), outputPath: out, width: 768, detail: 75, offline: true,
      });
      assert.equal(reply.data.detail, 75);
      await assertEnlargedMug(ctx, await readWritten(reply.data, out), 768);
      assertResourceLink(reply, "image/png");
    },
  },
  {
    cliName: "cutout",
    mcpName: "cutout",
    offlineMiss: async (ctx) => ["cutout", await mugPng(ctx), "--offline", "--json"],
    async cli(ctx) {
      const input = await mugPng(ctx);
      const out = path.join(ctx.dir, "mug-cutout.png");
      const { json } = await ctx.cli(["cutout", input, "-o", out, "--offline", "--json"], { budget: "cutout.cli" });
      assert.equal(json.tool, "cutout");
      assert.ok(json.transparentRatio > 0.05 && json.transparentRatio < 0.95, `transparentRatio ${json.transparentRatio}`);
      await assertCutout(ctx, await readWritten(json, out));

      const square = path.join(ctx.dir, "mug-square.png");
      const sq = await ctx.cli(["cutout", input, "--bg", "white", "--square", "256", "-o", square, "--offline", "--json"]);
      const img = await rgba(ctx, await readWritten(sq.json, square));
      assert.equal(img.info.width, 256);
      assert.equal(img.info.height, 256);
      for (const [x, y] of [[4, 4], [251, 4], [4, 251], [251, 251]]) {
        const [r, g, b, a] = img.at(x, y);
        assert.ok(a >= 250 && r >= 245 && g >= 245 && b >= 245, `Corner (${x},${y}) should be white, got rgba(${r},${g},${b},${a})`);
      }
    },
    async mcp(ctx) {
      const out = path.join(ctx.dir, "mcp-mug.png");
      const reply = await ctx.mcp("cutout", { inputPath: await mugPng(ctx), outputPath: out, offline: true });
      await assertCutout(ctx, await readWritten(reply.data, out));
      assertResourceLink(reply, "image/png");
    },
  },
  {
    cliName: "edit-video",
    mcpName: "edit_video",
    dependsOnModels: true,
    blocker: editingBlocker,
    refusal: checkVideoRefusal,
    // Opens Chrome and reads the video before it needs a model.
    offlineMiss: async (ctx) => ["edit-video", await updateMp4(ctx), "-o", path.join(ctx.dir, "never.mp4"), "--offline", "--json"],
    // Refused before Chrome opens, so this runs everywhere.
    async offline(ctx) {
      const input = await updateMp4(ctx);
      const refuse = async (args, message) => {
        const { json } = await ctx.cli(["edit-video", ...args, "--offline", "--json"], { expectExit: 2 });
        assert.equal(json.error.code, "invalid_input");
        assert.match(json.error.message, message);
      };
      await refuse([input, "--keep-fillers", "--keep-pauses"], /nothing to edit/i);
      await refuse([input, "-o", input, "--overwrite"], /./);
      await refuse([path.join(ctx.dir, "no-such-video.mp4")], /./);
      const taken = path.join(ctx.dir, "taken.mp4");
      await writeFile(taken, "keep me");
      await refuse([input, "-o", taken], /exists/i);
      assert.equal(await readFile(taken, "utf8"), "keep me", "An existing file was replaced without --overwrite");
      assert.ok(!existsSync(path.join(ctx.dir, "never.mp4")), "A failed edit left an output file");
      await assertInputKept(ctx);
    },
    async cli(ctx) {
      const input = await updateMp4(ctx), run = { timeoutMs: VIDEO_TIMEOUT_MS };
      const out = path.join(ctx.dir, "update-clean.mp4");
      const { json } = await ctx.cli(["edit-video", input, "-o", out, "--offline", "--json"], { ...run, budget: "edit-video.cli" });
      const both = checkEditedVideo(json, await readWritten(json, out));

      const talk = path.join(ctx.dir, "update-keep-fillers.mp4");
      const kept = await ctx.cli(["edit-video", input, "--keep-fillers", "-o", talk, "--offline", "--json"], run);
      const pausesOnly = checkEditedVideo(kept.json, await readWritten(kept.json, talk), { fillers: false });
      assert.ok(both.durationSec < pausesOnly.durationSec, "Cutting fillers as well should give a shorter video");
      await assertInputKept(ctx);

      // The next tool reads the saved file, as an agent would chain them.
      const { json: heard } = await ctx.cli(["transcribe", json.path, "--offline", "--json"]);
      checkEditedWords(heard.text, json);
      return { both, pausesOnly, transcribed: true };
    },
    async mcp(ctx) {
      const input = await updateMp4(ctx);
      const options = { timeoutMs: VIDEO_TIMEOUT_MS };
      // No outputPath and no switches: both edits, saved beside the input.
      const first = await ctx.mcp("edit_video", { inputPath: input, offline: true }, options);
      const both = checkEditedVideo(first.data, await readWritten(first.data, path.join(ctx.dir, "update-edited.mp4")));
      assertResourceLink(first, "video/mp4");

      const out = path.join(ctx.dir, "mcp-keep-pauses.mp4");
      const second = await ctx.mcp("edit_video", { inputPath: input, outputPath: out, shortenPauses: false, offline: true }, options);
      const fillersOnly = checkEditedVideo(second.data, await readWritten(second.data, out), { pauses: false });
      assertResourceLink(second, "video/mp4");
      await assertInputKept(ctx);
      return { both, fillersOnly };
    },
  },
  {
    cliName: "add-captions",
    mcpName: "add_captions",
    dependsOnModels: true,
    blocker: editingBlocker,
    refusal: checkVideoRefusal,
    offlineMiss: async ctx => ["add-captions", await updateMp4(ctx), "-o", path.join(ctx.dir, "never-captioned.mp4"), "--offline", "--json"],
    async offline(ctx) {
      const { json } = await ctx.cli(["add-captions", await updateMp4(ctx), "--style", "unknown", "--offline", "--json"], { expectExit: 2 });
      assert.equal(json.error.code, "invalid_input");
    },
    async cli(ctx) {
      const input = await updateMp4(ctx), out = path.join(ctx.dir, "captioned.mp4");
      const { json } = await ctx.cli(["add-captions", input, "-o", out, "--offline", "--json"], { timeoutMs: VIDEO_TIMEOUT_MS, budget: "add-captions.cli" });
      const mp4 = parseMp4(await readWritten(json, out));
      assert.ok(json.wordCount > 0 && !json.words && Math.abs(mp4.durationSec - json.durationSec) < 0.2);
      await assertInputKept(ctx);
      return { wordCount: json.wordCount };
    },
    async mcp(ctx) {
      const inputPath = await updateMp4(ctx), outputPath = path.join(ctx.dir, "captioned-mcp.mp4");
      const result = await ctx.mcp("add_captions", { inputPath, outputPath, offline: true }, { timeoutMs: VIDEO_TIMEOUT_MS });
      assertResourceLink(result, "video/mp4");
      const mp4 = parseMp4(await readWritten(result.data, outputPath));
      assert.ok(result.data.wordCount > 0 && Math.abs(mp4.durationSec - result.data.durationSec) < 0.2);
      await assertInputKept(ctx);
      return { wordCount: result.data.wordCount };
    },
  },
  {
    cliName: "reframe-video",
    mcpName: "reframe_video",
    dependsOnModels: true,
    // The fixture contains compatible AAC. Test actual exports even when the
    // platform cannot encode replacement audio for the cleanup tool.
    blocker(chrome, video) {
      if (chrome === "no_mp4" && video?.canReframeAac) return null;
      const blocker = videoBlocker(chrome, video);
      const runs = Boolean(video?.native?.speakerTracking);
      return blocker && { ...blocker, fallback: Boolean(blocker.fallback || runs), runs };
    },
    async refusal(ctx, { says, fallback }) {
      if (fallback) {
        const out = path.join(ctx.dir, "fit-offline.mp4");
        const { json } = await ctx.cli(["reframe-video", await updateMp4(ctx), "-o", out, "--mode", "fit", "--offline", "--full", "--json"], { timeoutMs: VIDEO_TIMEOUT_MS });
        return checkReframedVideo(json, await readWritten(json, out), { layout: "fit" });
      }
      const out = path.join(ctx.dir, "refused-vertical.mp4");
      const { json } = await ctx.cli(["reframe-video", await updateMp4(ctx), "-o", out, "--mode", "fit", "--offline", "--json"], { expectExit: 4 });
      assert.equal(json.error.code, "unsupported");
      assert.match(`${json.error.message} ${json.error.hint}`, says, "The error does not say what is missing");
      assert.ok(!existsSync(out), "A refused video left an output file");
    },
    // Opens Chrome before it needs a model.
    offlineMiss: async (ctx) => ["reframe-video", await updateMp4(ctx), "-o", path.join(ctx.dir, "never-vertical.mp4"), "--offline", "--json"],
    // Refused before Chrome opens, so this runs everywhere.
    async offline(ctx) {
      const input = await updateMp4(ctx);
      const refuse = async (args, message) => {
        const { json } = await ctx.cli(["reframe-video", ...args, "--offline", "--json"], { expectExit: 2 });
        assert.equal(json.error.code, "invalid_input");
        assert.match(json.error.message, message);
      };
      await refuse([input, "--mode", "wide"], /unknown mode/i);
      await refuse([input, "-o", input, "--overwrite"], /./);
      await refuse([path.join(ctx.dir, "no-such-video.mp4")], /./);
      const taken = path.join(ctx.dir, "taken-vertical.mp4");
      await writeFile(taken, "keep me");
      await refuse([input, "-o", taken], /exists/i);
      assert.equal(await readFile(taken, "utf8"), "keep me", "An existing file was replaced without --overwrite");
      assert.ok(!existsSync(path.join(ctx.dir, "never-vertical.mp4")), "A failed run left an output file");
      await assertInputKept(ctx);
    },
    async cli(ctx) {
      const input = await updateMp4(ctx), run = { timeoutMs: VIDEO_TIMEOUT_MS };
      const out = path.join(ctx.dir, "update-tall.mp4");
      const { json } = await ctx.cli(["reframe-video", input, "-o", out, "--offline", "--json"], { ...run, budget: "reframe-video.cli" });
      const follow = checkReframedVideo(json, await readWritten(json, out));

      const whole = path.join(ctx.dir, "update-whole.mp4");
      const kept = await ctx.cli(["reframe-video", input, "--mode", "fit", "-o", whole, "--offline", "--json"], run);
      const fit = checkReframedVideo(kept.json, await readWritten(kept.json, whole), { layout: "fit" });
      assert.notEqual(json.sha256, kept.json.sha256, "Both modes saved the same picture");
      await assertInputKept(ctx);
      return { follow, fit };
    },
    // Over six minutes. Videos past about four and a half once failed to open.
    async long(ctx) {
      const times = 33, input = path.join(ctx.dir, "six-minutes.mp4"), out = path.join(ctx.dir, "six-minutes-tall.mp4");
      repeatVideo(await updateMp4(ctx), input, times);
      const { json } = await ctx.cli(["reframe-video", input, "-o", out, "--offline", "--json"], { timeoutMs: 40 * 60_000 });
      return checkReframedVideo(json, await readWritten(json, out), { times });
    },
    async mcp(ctx) {
      const input = await updateMp4(ctx);
      const options = { timeoutMs: VIDEO_TIMEOUT_MS };
      // No outputPath and no mode: follows the speaker, saved beside the input.
      const first = await ctx.mcp("reframe_video", { inputPath: input, offline: true }, options);
      const follow = checkReframedVideo(first.data, await readWritten(first.data, path.join(ctx.dir, "update-vertical.mp4")));
      assertResourceLink(first, "video/mp4");

      const out = path.join(ctx.dir, "mcp-whole.mp4");
      const second = await ctx.mcp("reframe_video", { inputPath: input, outputPath: out, mode: "fit", offline: true }, options);
      const fit = checkReframedVideo(second.data, await readWritten(second.data, out), { layout: "fit" });
      assertResourceLink(second, "video/mp4");
      await assertInputKept(ctx);
      return { follow, fit };
    },
  },
  {
    cliName: "find-moments",
    mcpName: "find_moments",
    dependsOnModels: true,
    offlineMiss: async (ctx) => ["find-moments", await updateMp4(ctx), "--highlights", "--offline", "--json"],
    async offline(ctx) {
      const { json } = await ctx.cli(["find-moments", path.join(ctx.dir, "missing.mp4"), "--offline", "--json"], { expectExit: 2 });
      assert.equal(json.error.code, "invalid_input");
    },
    async cli(ctx) {
      const input = await updateMp4(ctx);
      const out = path.join(ctx.dir, "moments.json");
      const { json } = await ctx.cli(["find-moments", input, "--highlights", "-o", out, "--offline", "--json"], { budget: "find-moments.cli" });
      assert.ok(json.ok && json.matchCount >= 1);
      await readWritten(json, out);
      return { matchCount: json.matchCount };
    },
    async mcp(ctx) {
      const input = await updateMp4(ctx);
      const out = path.join(ctx.dir, "moments-mcp.json");
      const reply = await ctx.mcp("find_moments", { inputPath: input, highlights: true, outputPath: out, offline: true });
      assert.ok(reply.data.matchCount >= 1);
      await readWritten(reply.data, out);
      return { matchCount: reply.data.matchCount };
    },
  },
  {
    cliName: "identify-speakers",
    mcpName: "identify_speakers",
    dependsOnModels: true,
    offlineMiss: async (ctx) => ["identify-speakers", await probeWav(ctx), "-o", path.join(ctx.dir, "never-speakers.json"), "--offline", "--json"],
    async offline(ctx) {
      const { json } = await ctx.cli(["identify-speakers", path.join(ctx.dir, "missing.wav"), "--offline", "--json"], { expectExit: 2 });
      assert.equal(json.error.code, "invalid_input");
    },
    async cli(ctx) {
      const input = await probeWav(ctx);
      const out = path.join(ctx.dir, "speakers.json");
      const { json } = await ctx.cli(["identify-speakers", input, "-o", out, "--offline", "--json"], { budget: "identify-speakers.cli" });
      assert.ok(json.ok && typeof json.speakerCount === "number");
      await readWritten(json, out);
      return { speakerCount: json.speakerCount };
    },
    async mcp(ctx) {
      const input = await probeWav(ctx);
      const out = path.join(ctx.dir, "speakers-mcp.json");
      const reply = await ctx.mcp("identify_speakers", { inputPath: input, outputPath: out, offline: true });
      assert.ok(typeof reply.data.speakerCount === "number");
      await readWritten(reply.data, out);
      return { speakerCount: reply.data.speakerCount };
    },
  },
  {
    cliName: "remove-music",
    mcpName: "remove_music",
    dependsOnModels: true,
    offlineMiss: async (ctx) => ["remove-music", await probeWav(ctx), "-o", path.join(ctx.dir, "never-voice.wav"), "--offline", "--json"],
    async offline(ctx) {
      const { json } = await ctx.cli(["remove-music", path.join(ctx.dir, "missing.wav"), "--offline", "--json"], { expectExit: 2 });
      assert.equal(json.error.code, "invalid_input");
    },
    async cli(ctx) {
      const input = await probeWav(ctx);
      const out = path.join(ctx.dir, "voice-only.wav");
      const { json } = await ctx.cli(["remove-music", input, "-o", out, "--offline", "--json"], { budget: "remove-music.cli" });
      assert.ok(json.ok);
      await readWritten(json, out);
      return { durationSec: json.durationSec };
    },
    async mcp(ctx) {
      const input = await probeWav(ctx);
      const out = path.join(ctx.dir, "voice-only-mcp.wav");
      const reply = await ctx.mcp("remove_music", { inputPath: input, outputPath: out, offline: true });
      await readWritten(reply.data, out);
      return { durationSec: reply.data.durationSec };
    },
  },
]);
