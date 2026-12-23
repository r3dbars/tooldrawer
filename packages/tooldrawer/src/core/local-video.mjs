// Restricted hosts may allow local codecs but deny a browser process.
import { execFile } from "node:child_process";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Worker } from "node:worker_threads";
import { ToolError, inputError, unsupportedError } from "./errors.mjs";
import { saveMp4 } from "./video-output.mjs";
import { CAPTION_FILES, VIDEO_FILES, fetchVideoFile } from "./video-assets.mjs";

const execute = promisify(execFile);
const source = path => ["-protocol_whitelist", "file", "-f", "mov", "-i", path];
const failed = () => new ToolError("Local video processing failed.", {
  hint: "Use an MP4 up to 5 minutes long with FFmpeg, ffprobe and cached video models, or run with Chrome.",
});

async function analyze(pcm, wordsOnly, offline, signal) {
  // Prepare outside the worker so network and cache policy stay in the CLI.
  for (const [key, name] of wordsOnly ? CAPTION_FILES : VIDEO_FILES) {
    await fetchVideoFile(key, name, { offline, signal });
  }
  signal.throwIfAborted();
  const worker = new Worker(new URL("./video-worker.mjs", import.meta.url), { workerData: { pcm, wordsOnly } });
  const cancel = () => worker.terminate();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    return await new Promise((resolve, reject) => {
      worker.once("message", ({ result }) => result ? resolve(result) : reject(failed()));
      worker.once("error", () => reject(failed()));
      worker.once("exit", () => reject(signal.reason ?? failed()));
    });
  } finally {
    signal.removeEventListener("abort", cancel);
    await worker.terminate();
  }
}

export function editPlan({ pieces, held }, duration, fillers, pauses) {
  const cuts = pieces.filter(p => (fillers && p.filler) || (pauses && p.pause));
  const filters = [], streams = [];
  let start = 0;
  for (const cut of [...cuts, { start: duration }]) {
    if (cut.start > start) {
      const n = streams.length, span = 'start=' + start + ':end=' + cut.start;
      filters.push('[0:v]trim=' + span + ',setpts=PTS-STARTPTS[v' + n + ']',
        '[0:a]atrim=' + span + ',asetpts=PTS-STARTPTS[a' + n + ']');
      streams.push('[v' + n + '][a' + n + ']');
    }
    start = cut.end;
  }
  if (!streams.length) throw failed();
  filters.push(streams.join('') + 'concat=n=' + streams.length + ':v=1:a=1[v][a]');
  return { graph: filters.join(';'), facts: { held, originalDurationSec: duration,
    fillerCuts: cuts.filter(c => c.filler).length, pauseCuts: cuts.filter(c => c.pause).length } };
}

// One transparent strip per word, with a blank strip between phrases.
// Only generated relative names enter the concat file.
async function strips(dir, words, width, color, duration, signal) {
  const { default: sharp } = await import("sharp");
  const height = Math.round(width * 0.15);
  const lines = ["ffconcat version 1.0"];
  let time = 0, index = 0;
  async function frame(end, text = "") {
    if (end <= time) return;
    signal.throwIfAborted();
    const name = index++ + ".png";
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '">' + text + '</svg>';
    await sharp(Buffer.from(svg)).png().toFile(join(dir, name));
    lines.push("file " + name, "duration " + (end - time).toFixed(6));
    time = end;
  }
  for (let i = 0; i < words.length;) {
    const group = [words[i++]];
    while (i < words.length && group.length < 4 && words[i].start - group.at(-1).end < 0.45 &&
      group.map(w => w.text).join(" ").length + words[i].text.length < 25) group.push(words[i++]);
    await frame(group[0].start);
    const font = Math.min(width * 0.064, width * 1.32 / group.map(w => w.text).join(" ").length);
    for (const [j, word] of group.entries()) {
      const line = group.map(w => '<tspan fill="' + (w === word ? color : "white") + '">' +
        w.text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;") + '</tspan>').join(" ");
      await frame(group[j + 1]?.start ?? word.end,
        '<rect width="100%" height="100%" rx="14" fill="black" opacity=".85"/><text x="50%" y="62%" text-anchor="middle" font-family="sans-serif" font-weight="bold" font-size="' + font + '">' + line + '</text>');
    }
  }
  await frame(duration);
  lines.push("file " + (index - 1) + ".png");
  await writeFile(join(dir, "frames.txt"), lines.join("\n") + "\n");
}

export async function localVideo({ tool, inputPath, outPath, signal, overwrite, offline, captions, size, removeFillers, shortenPauses, tell }) {
  const dir = await mkdtemp(join(tmpdir(), "td-video-"));
  const output = join(dir, "out.mp4");
  const run = async (cmd, args, maxBuffer = 1048576) =>
    (await execute(cmd, ["-v", "error", ...args], { cwd: dir, signal, encoding: "buffer", maxBuffer })).stdout;
  const probe = async path => JSON.parse(await run("ffprobe", ["-show_entries", "stream=codec_type,codec_name,width,height,nb_frames,sample_rate:format=duration", "-of", "json", ...source(path)]));
  try {
    tell({ stage: "start", message: tool === "reframe-video" ? "Using FFmpeg to fit the whole picture without speaker tracking" : "Using local speech analysis and FFmpeg" });
    const info = await probe(inputPath);
    const duration = Number(info.format.duration);
    const video = info.streams.find(s => s.codec_type === "video");
    if (!video || !(duration > 0 && duration <= 300) || video.width > 4096 || video.height > 4096) throw failed();
    const args = ["-nostdin", ...source(inputPath)];
    let facts;
    if (tool === "reframe-video") {
      const width = size ?? (Math.min(video.width, video.height) >= 1080 ? 1080 : 720), height = width * 16 / 9;
      const dim = width + ":" + height;
      const graph = [
        "[0:v]split[back][front]",
        "[back]scale=" + dim + ":force_original_aspect_ratio=increase,crop=" + dim + ",setsar=1,gblur=sigma=32,eq=brightness=-0.18[blur]",
        "[front]scale=" + dim + ":force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1[fit]",
        "[blur][fit]overlay=(W-w)/2:(H-h)/2[v]",
      ];
      args.push("-filter_complex", graph.join(";"), "-map", "[v]", "-map", "0:a:0?");
      facts = { width, height, originalWidth: video.width, originalHeight: video.height, shots: 1, speakerCuts: 0,
        localFit: true, layout: "fit", wholePictureScenes: 1, speakerChecked: false, analysisCached: false,
        scenes: [{ scene: null, start: 0, end: duration, layout: "fit", speaker: null, people: [], why: "Whole picture retained without speaker tracking." }] };
    } else {
      const audio = await run("ffmpeg", [...args, "-vn", "-ac", "1", "-ar", "16000", "-f", "f32le", "-"], 20000000);
      const result = await analyze(new Float32Array(audio.buffer, audio.byteOffset, audio.length / 4), Boolean(captions), offline, signal);
      if (captions) {
        const { words } = result;
        if (!words.length) throw inputError("No speech found to caption.");
        await strips(dir, words, Math.round(video.width * 0.88), captions.color, duration, signal);
        args.push("-f", "concat", "-safe", "1", "-i", "frames.txt", "-filter_complex",
          "[0:v][1:v]overlay=(W-w)/2:H*0.76-h/2:shortest=1[v]", "-map", "[v]", "-map", "0:a:0");
        facts = { wordCount: words.length, ...(captions.includeWords && { words }) };
      } else {
        const plan = editPlan(result, duration, removeFillers, shortenPauses);
        args.push("-filter_complex", plan.graph, "-map", "[v]", "-map", "[a]");
        facts = plan.facts;
      }
    }
    // Never extend the picture to the final caption strip. Keep AAC packets
    // and use their time base so the MP4 duration survives both operations.
    const audioStream = info.streams.find(s => s.codec_type === "audio");
    const copyAudio = tool !== "edit-video" && audioStream?.codec_name === "aac";
    if (copyAudio) args.push("-movie_timescale", audioStream.sample_rate);
    await run("ffmpeg", [...args, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a",
      copyAudio ? "copy" : "aac", "-movflags", "+faststart", output]);
    const check = await probe(output);
    const durationSec = Number(check.format.duration);
    if (!(durationSec > 0) || !check.streams.some(s => s.codec_type === "video") ||
        (info.streams.some(s => s.codec_type === "audio") && !check.streams.some(s => s.codec_type === "audio"))) throw failed();
    if (tool === "edit-video") facts.removedSec = Math.max(0, duration - durationSec);
    const saved = await saveMp4(output, outPath, { expectedBytes: (await stat(output)).size, overwrite, inputPaths: [inputPath], signal });
    tell({ stage: "done", message: "Video saved", progress: 1 });
    return { tool, inputPath, ...saved, ...facts, durationSec };
  } catch (error) {
    signal.throwIfAborted();
    if (error.code === "ENOENT" && ["ffmpeg", "ffprobe"].includes(error.path)) {
      throw unsupportedError("Video processing needs FFmpeg and ffprobe or Google Chrome.",
        "Install FFmpeg with ffprobe for short MP4 clips, or get Google Chrome from https://www.google.com/chrome.");
    }
    throw error instanceof ToolError ? error : failed();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
