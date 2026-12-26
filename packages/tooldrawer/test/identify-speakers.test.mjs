import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, symlink, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  identifySpeakers,
  identifySpeakersCacheStatus,
  identifySpeakersModels,
} from "../src/tools/identify-speakers.mjs";
import { sha256 } from "../src/core/io.mjs";
import { wavHeader } from "../src/shared/encode-wav.js";

const BENCH_MODELS = "/private/tmp/td-bench-speakers/models/nemotron-q4";
const KOBE_WAV = "/private/tmp/td-bench-speakers/kobe_90s.wav";
const KOBE_TRANSCRIPT = "/private/tmp/td-bench-speakers/kobe_90s_transcript.json";
const HAS_LOCAL_BENCH =
  existsSync(join(BENCH_MODELS, "model_q4.onnx")) &&
  existsSync(join(BENCH_MODELS, "model_q4.onnx_data")) &&
  existsSync(KOBE_WAV);

async function makeTempCacheWithSymlinks() {
  const dir = await mkdtemp(join(tmpdir(), "td-is-test-cache-"));
  const spkDir = join(dir, "identify-speakers");
  await mkdir(spkDir, { recursive: true });
  const models = await identifySpeakersModels();
  for (const m of models) {
    const src = m.file.endsWith(".onnx_data")
      ? join(BENCH_MODELS, "model_q4.onnx_data")
      : join(BENCH_MODELS, "model_q4.onnx");
    await symlink(src, join(spkDir, `${m.sha256}.bin`));
  }
  return dir;
}

async function makeSilentWav(dir, name = "silent.wav", seconds = 1) {
  const samples = new Int16Array(16000 * seconds);
  const header = Buffer.from(wavHeader(samples.byteLength, 16000, 1));
  const path = join(dir, name);
  await writeFile(path, Buffer.concat([header, Buffer.from(samples.buffer)]));
  return path;
}

test("identifySpeakersModels returns both pinned Nemotron-3 Q4 files", async () => {
  const models = await identifySpeakersModels();
  assert.equal(models.length, 2);
  assert.ok(models.some((m) => m.file === "onnx/model_q4.onnx" && m.bytes === 359731));
  assert.ok(models.some((m) => m.file === "onnx/model_q4.onnx_data" && m.bytes === 82768000));
});

test("identifySpeakers validates options and fails fast offline when cache is empty", async () => {
  const dir = await mkdtemp(join(tmpdir(), "td-is-val-"));
  const prevCache = process.env.TOOLDRAWER_CACHE_DIR;
  const prevQaDir = process.env.QA_MODEL_DIR;
  process.env.TOOLDRAWER_CACHE_DIR = join(dir, "empty-cache");
  process.env.QA_MODEL_DIR = join(dir, "empty-qa-models");
  try {
    const wavPath = await makeSilentWav(dir);

    const status = await identifySpeakersCacheStatus();
    assert.equal(status.ready, false);
    assert.ok(status.missingBytes > 80_000_000);

    await assert.rejects(
      () => identifySpeakers({ inputPath: wavPath, format: "xml" }),
      /Unsupported output format/i,
    );
    await assert.rejects(
      () => identifySpeakers({ inputPath: wavPath, format: "srt", outputPath: join(dir, "out.json") }),
      /does not match file extension/i,
    );
    await assert.rejects(
      () => identifySpeakers({ inputPath: wavPath, maxSpeakers: 12 }),
      /Invalid maxSpeakers/i,
    );
    await assert.rejects(
      () => identifySpeakers({ inputPath: wavPath, minTurnSec: 0 }),
      /Invalid minTurnSec/i,
    );
    await assert.rejects(
      () => identifySpeakers({ inputPath: wavPath, minTurnSec: 0.04 }),
      /Invalid minTurnSec/i,
    );

    const badTx = join(dir, "bad.json");
    await writeFile(badTx, "{not-valid-json", "utf8");
    await assert.rejects(
      () => identifySpeakers({ inputPath: wavPath, transcriptPath: badTx }),
      /Could not read transcript file/i,
    );

    const existingOut = join(dir, "exists.json");
    await writeFile(existingOut, "{}", "utf8");
    await assert.rejects(
      () => identifySpeakers({ inputPath: wavPath, outputPath: existingOut, overwrite: false }),
      /Output file already exists/i,
    );

    await assert.rejects(
      () => identifySpeakers({ inputPath: wavPath, outputPath: join(dir, "offline.json"), offline: true }),
      /offline mode is on/i,
    );
  } finally {
    if (prevCache === undefined) delete process.env.TOOLDRAWER_CACHE_DIR;
    else process.env.TOOLDRAWER_CACHE_DIR = prevCache;
    if (prevQaDir === undefined) delete process.env.QA_MODEL_DIR;
    else process.env.QA_MODEL_DIR = prevQaDir;
    await rm(dir, { recursive: true, force: true });
  }
});

test(
  "integration: identifySpeakers detects 2 speakers on kobe_90s.wav and aligns transcript across JSON/SRT/VTT/TXT",
  { skip: !HAS_LOCAL_BENCH && "needs local Nemotron Q4 bench files at /private/tmp/td-bench-speakers" },
  async () => {
    const cacheDir = await makeTempCacheWithSymlinks();
    const outDir = await mkdtemp(join(tmpdir(), "td-is-int-"));
    const prevCache = process.env.TOOLDRAWER_CACHE_DIR;
    process.env.TOOLDRAWER_CACHE_DIR = cacheDir;

    try {
      const status = await identifySpeakersCacheStatus();
      assert.equal(status.ready, true);
      assert.equal(status.missingBytes, 0);

      // 1. Diarize without transcript -> default JSON format + verify strictly monotonic progress.
      const progressEvents = [];
      const jsonOut = join(outDir, "kobe.json");
      const rJson = await identifySpeakers({
        inputPath: KOBE_WAV,
        outputPath: jsonOut,
        offline: true,
        onProgress: (ev) => {
          if (typeof ev?.progress === "number") progressEvents.push(ev.progress);
        },
      });
      assert.ok(progressEvents.length >= 4, "expected multiple progress milestones");
      for (let i = 1; i < progressEvents.length; i++) {
        assert.ok(
          progressEvents[i] >= progressEvents[i - 1],
          `progress must be monotonic, saw ${progressEvents[i - 1]} -> ${progressEvents[i]}`,
        );
      }
      assert.equal(progressEvents.at(-1), 1);
      assert.equal(rJson.tool, "identify-speakers");
      assert.equal(rJson.path, jsonOut);
      assert.equal(rJson.outputPath, jsonOut);
      assert.equal(rJson.format, "json");
      assert.equal(rJson.speakerCount, 2);
      assert.ok(rJson.turnCount >= 6);
      assert.equal(rJson.transcriptAligned, false);
      assert.equal(rJson.speakers.length, 2);
      for (const s of rJson.speakers) {
        assert.ok(s.speakingSec > 25, `expected substantial speaking time, got ${s.speakingSec}`);
        assert.ok(s.sampleEndSec > s.sampleStartSec);
      }

      const rawJson = await readFile(jsonOut);
      assert.equal(rawJson.byteLength, rJson.bytes);
      assert.equal(sha256(rawJson), rJson.sha256);
      const parsed = JSON.parse(rawJson.toString("utf8"));
      assert.equal(parsed.speakerCount, 2);
      assert.equal(parsed.turns.length, rJson.turnCount);

      // 2. Diarize WITH transcript + custom speakerNames -> TXT, SRT, VTT.
      const txtOut = join(outDir, "kobe.txt");
      const rTxt = await identifySpeakers({
        inputPath: KOBE_WAV,
        transcriptPath: KOBE_TRANSCRIPT,
        speakerNames: ["Host", "Guest"],
        outputPath: txtOut,
        offline: true,
        full: true,
      });
      assert.equal(rTxt.format, "txt");
      assert.equal(rTxt.speakerCount, 2);
      assert.equal(rTxt.transcriptAligned, true);
      assert.deepEqual(
        rTxt.speakers.map((s) => s.label),
        ["Host", "Guest"],
      );
      const txtBody = await readFile(txtOut, "utf8");
      assert.match(txtBody, /\d{2}:\d{2} Host:/);
      assert.match(txtBody, /\d{2}:\d{2} Guest:/);

      const srtOut = join(outDir, "kobe.srt");
      const rSrt = await identifySpeakers({
        inputPath: KOBE_WAV,
        transcriptPath: KOBE_TRANSCRIPT,
        speakerNames: ["Host", "Guest"],
        outputPath: srtOut,
        offline: true,
      });
      const srtBody = await readFile(srtOut, "utf8");
      assert.match(srtBody, /00:00:\d{2},\d{3} --> 00:0\d:\d{2},\d{3}/);
      assert.match(srtBody, /Guest:/);
      const srtBlocks = srtBody.trim().split(/\n\n+/);
      assert.ok(srtBlocks.length > rSrt.turnCount, `expected caption-sized SRT cues (${srtBlocks.length}) > merged turns (${rSrt.turnCount})`);
      assert.equal(rSrt.overlapCount, rSrt.turns.filter((t) => t.overlap).length);

      const vttOut = join(outDir, "kobe.vtt");
      await identifySpeakers({
        inputPath: KOBE_WAV,
        transcriptPath: KOBE_TRANSCRIPT,
        speakerNames: ["Host", "Guest"],
        outputPath: vttOut,
        offline: true,
      });
      const vttBody = await readFile(vttOut, "utf8");
      assert.ok(vttBody.startsWith("WEBVTT\n\n"));
      assert.match(vttBody, /<v Guest>/);

      // 3. Also verify our composed 2-speaker browser sample WAV detects 2 speakers cleanly!
      const speechDir = fileURLToPath(new URL("../../../public/examples/speech/v1/", import.meta.url));
      if (existsSync(join(speechDir, "af_heart-draft.mp3")) && existsSync(join(speechDir, "am_michael-draft.mp3"))) {
        const { composeTwoSpeakerConversation } = await import("../../../src/tools/identify-speakers/sample.js");
        const decode16k = (p) => {
          const buf = execFileSync("ffmpeg", ["-v", "error", "-i", p, "-ac", "1", "-ar", "16000", "-f", "f32le", "-"]);
          return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
        };
        const pcm = composeTwoSpeakerConversation(
          decode16k(join(speechDir, "af_heart-draft.mp3")),
          decode16k(join(speechDir, "am_michael-draft.mp3")),
          16000,
        );
        const i16 = new Int16Array(pcm.length);
        for (let i = 0; i < pcm.length; i++) i16[i] = Math.round(Math.max(-1, Math.min(1, pcm[i])) * 32767);
        const sampleWav = join(outDir, "sample-2spk.wav");
        await writeFile(sampleWav, Buffer.concat([Buffer.from(wavHeader(i16.byteLength, 16000, 1)), Buffer.from(i16.buffer)]));

        const rSample = await identifySpeakers({
          inputPath: sampleWav,
          outputPath: join(outDir, "sample-2spk.json"),
          offline: true,
        });
        assert.equal(rSample.speakerCount, 2, "composed 2-speaker sample must detect 2 distinct speakers");
        assert.ok(rSample.turnCount >= 4, `expected >= 4 turns, got ${rSample.turnCount}`);
      }
    } finally {
      if (prevCache === undefined) delete process.env.TOOLDRAWER_CACHE_DIR;
      else process.env.TOOLDRAWER_CACHE_DIR = prevCache;
      await rm(cacheDir, { recursive: true, force: true });
      await rm(outDir, { recursive: true, force: true });
    }
  },
);
