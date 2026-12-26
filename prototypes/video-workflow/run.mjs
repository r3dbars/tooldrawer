// Make a clean vertical clip with permanent captions from a local English MP4.
// node prototypes/video-workflow/run.mjs --input talk.mp4 --out new-folder [--fit]
// Up to five minutes. Requires the built CLI, FFmpeg and cached models.
// --fit keeps the whole picture in frame instead of tracking the speaker.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, mkdir, rename, rm, stat } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { isMain, readArgs, refuse } from "../../scripts/args.mjs";
import { compositionFor } from "../../packages/tooldrawer/src/core/composition.mjs";
import { hashFile } from "../../packages/tooldrawer/src/core/io.mjs";
import { source } from "../../packages/tooldrawer/src/core/local-video.mjs";

const run = promisify(execFile);
const cli = fileURLToPath(new URL("../../packages/tooldrawer/bin/tooldrawer.mjs", import.meta.url));
const stages = ["input", "edit-video", "clean-audio", "replace-audio", "reframe-video", "add-captions"];
const requireCheck = (valid, reason) => {
  if (!valid) throw Object.assign(new Error(reason), { reason });
};

async function probe(path, wav = false) {
  const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries",
    "format=duration,format_name:stream=codec_type,codec_name,width,height,duration,start_time,channels,sample_rate:stream_disposition=attached_pic",
    "-of", "json", ...(wav ? ["-protocol_whitelist", "file", "-f", "wav", "-i", path] : source(path))]);
  const { format, streams } = JSON.parse(stdout);
  const audio = streams.find(s => s.codec_type === "audio");
  const duration = Number(format.duration);
  requireCheck(duration > 0 && Number.isFinite(duration), "invalid_duration");
  if (wav) {
    requireCheck(format.format_name === "wav" && streams.length === 1 && audio?.codec_name === "pcm_s16le" &&
      audio.channels === 1 && audio.sample_rate === "48000", "expected_mono_48khz_wav");
    return { duration };
  }
  const video = streams.find(s => s.codec_type === "video");
  requireCheck(format.format_name.split(",").includes("mp4") && video && !video.disposition.attached_pic &&
    video.width > 0 && video.height > 0 && Math.max(video.width, video.height) <= 4096, "unsupported_picture");
  requireCheck(audio && streams.filter(s => s.codec_type === "audio").length === 1, "expected_one_audio_track");
  // This recipe replaces audio at time zero. Never shift a delayed track or
  // silently cut the picture short to compensate for a different soundtrack.
  for (const track of [video, audio]) {
    requireCheck(Math.abs(Number(track.start_time)) <= 0.05 &&
      Math.abs(Number(track.duration) - duration) <= 0.15, "misaligned_streams");
  }
  return { duration, audioDuration: Number(audio.duration), width: video.width, height: video.height,
    video: video.codec_name, audio: audio.codec_name };
}

function validate(tool, media, receipt, original, edited) {
  if (tool === "clean-audio") {
    requireCheck(receipt.shortenedPauses === false && Math.abs(media.duration - edited.audioDuration) <= 0.05,
      "cleanup_changed_timeline");
    return;
  }

  requireCheck(media.video === "h264" && media.audio === "aac", "expected_h264_aac");
  if (tool === "edit-video") {
    const { fillerCuts, pauseCuts } = receipt;
    requireCheck(media.duration <= original.duration + 0.15 &&
      [fillerCuts, pauseCuts].every(n => Number.isSafeInteger(n) && n >= 0), "invalid_edit");
    return { fillerCuts, pauseCuts };
  }

  requireCheck(Math.abs(media.duration - edited.duration) <= 0.15, "changed_timeline");
  if (tool === "replace-audio") {
    requireCheck(media.width === edited.width && media.height === edited.height, "changed_picture");
    return;
  }

  requireCheck(media.width === 720 && media.height === 1280, "expected_vertical_video");
  if (tool === "reframe-video") return { layout: receipt.layout, warning: receipt.warning };
  requireCheck(Number.isInteger(receipt.wordCount) && receipt.wordCount > 0, "missing_captions");
  return { wordCount: receipt.wordCount };
}

async function invoke(tool, input, output, flags, env) {
  const { stdout } = await run(process.execPath, [cli, tool, input, ...flags, "-o", output, "--json", "--offline"], { env });
  return JSON.parse(stdout);
}

async function replaceAudio(input, wav, output) {
  await run("ffmpeg", ["-v", "error", "-nostdin", "-n", ...source(input),
    "-protocol_whitelist", "file", "-f", "wav", "-i", wav, "-map", "0:v:0", "-map", "1:a:0",
    "-c:v", "copy", "-c:a", "aac", "-b:a", "128k", "-map_metadata", "-1", output]);
}

function failure(error) {
  if (error.reason) return error.reason;
  if (error.code === "ENOENT") return "missing_file_or_dependency";
  if (error.code === "EEXIST") return "output_exists";
  if (error.code === 3) return "offline_model_unavailable";
  if (error.code === 4) return "unsupported_runtime";
  if (error.code === 2) return "invalid_tool_input";
  return "processing_failed";
}

export async function makeClip({ input, out, fit = false }, call = invoke) {
  const env = { ...process.env, TOOLDRAWER_VIDEO_ENGINE: "ffmpeg", TOOLDRAWER_DIAGNOSTICS: "audit",
    TOOLDRAWER_QA_RUN: randomUUID().replaceAll("-", "").slice(0, 10) };
  const steps = [];
  const folder = resolve(out);
  const current = resolve(input);
  let pending;
  try {
    requireCheck(extname(current).toLowerCase() === ".mp4" && (await stat(current)).isFile(), "expected_local_mp4");
    const original = await probe(current);
    requireCheck(original.duration <= 300, "native_edit_limit_5_minutes");
    await mkdir(folder, { mode: 0o700 });
    steps.push({ stage: "input", status: "ok", ...original });

    async function save(tool, from, name, { flags = [], sound } = {}) {
      const path = join(folder, name);
      pending = join(folder, "pending" + extname(path));
      const wav = tool === "clean-audio";
      let receipt;
      if (tool === "replace-audio") {
        await replaceAudio(from, sound, pending);
        await chmod(pending, 0o600);
      } else {
        const contract = compositionFor(tool);
        requireCheck(contract.accepts.includes(extname(from).toLowerCase()) &&
          contract.produces.includes(extname(path)), "unsupported_handoff");
        receipt = await call(tool, from, pending, flags, env);
        requireCheck(receipt.ok && receipt.tool === tool && receipt.path === pending, "wrong_receipt");
      }

      const file = await hashFile(pending);
      requireCheck(file.bytes && (!receipt || (file.bytes === receipt.bytes && file.sha256 === receipt.sha256)), "file_mismatch");
      const media = await probe(pending, wav);
      const facts = validate(tool, media, receipt, original, steps[1]);
      await rename(pending, path);
      pending = undefined;
      steps.push({ stage: tool, status: "ok", path, ...file, ...media, ...facts });
      return path;
    }

    const edit = await save("edit-video", current, "edited.mp4");
    const sound = await save("clean-audio", edit, "clean.wav");
    const clean = await save("replace-audio", edit, "clean.mp4", { sound });
    const vertical = await save("reframe-video", clean, "vertical.mp4", {
      flags: ["--mode", fit ? "fit" : "auto", "--size", "720", "--no-analysis-cache"],
    });
    const path = await save("add-captions", vertical, "finished.mp4", { flags: ["--no-cache"] });
    return { ok: true, path, steps };
  } catch (error) {
    if (pending) await rm(pending, { force: true });
    steps.push({ stage: stages[steps.length], status: "failed", reason: failure(error) });
    for (const stage of stages.slice(steps.length)) steps.push({ stage, status: "skipped" });
    return { ok: false, steps };
  }
}

if (isMain(import.meta)) {
  const args = readArgs(null, import.meta, { input: { type: "string" }, out: { type: "string" }, fit: { type: "boolean" } });
  if (!args.input || !args.out) refuse("Choose an input and a new output folder.", import.meta);
  const result = await makeClip(args);
  console.log(JSON.stringify(result));
  if (!result.ok) process.exitCode = 1;
}
