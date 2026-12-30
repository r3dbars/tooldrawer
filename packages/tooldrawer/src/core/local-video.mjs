// Restricted hosts may allow local codecs but deny a browser process.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, stat, statfs } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { Worker } from "node:worker_threads";
import { ToolError, inputError, unsupportedError } from "./errors.mjs";
import { readWordTimes } from "../shared/caption-paint.js";
import { keptFromCuts, tidyRanges } from "../shared/cut-ranges.js";
import { precisePieces } from "../shared/cuts.js";
import { applyEdits, createEdits } from "../shared/edits.js";
import { splitScenes } from "./split-scenes.mjs";
import { step } from "./stage.mjs";
import { layoutError, timingError } from "./subtitle-input.mjs";
import { checkVideoSize, missingFFmpeg, probeVideo, source, videoTrack } from "./video-input.mjs";
import { VIDEO_AUDIO_FILTER } from "./audio.mjs";
import { captionWords } from "./caption-cache.mjs";
import { saveMp4 } from "./video-output.mjs";
import { CAPTION_FILES, VIDEO_FILES, fetchVideoFile } from "./video-assets.mjs";

export { source };

const execute = promisify(execFile);
const failed = () => new ToolError("Local video processing failed.", {
  hint: "Check the video, temporary space, FFmpeg and ffprobe. FFmpeg needs libx264 and AAC.",
});

async function analyze(pcm, wordsOnly, offline, signal, tell) {
  // Prepare outside the worker so network and cache policy stay in the CLI.
  for (const [key, name] of wordsOnly ? CAPTION_FILES : VIDEO_FILES) {
    await fetchVideoFile(key, name, { offline, signal, tool: wordsOnly ? "add-captions" : "edit-video" });
  }
  signal.throwIfAborted();
  const worker = new Worker(new URL("./video-worker.mjs", import.meta.url), { workerData: { pcm, wordsOnly } });
  const cancel = () => worker.terminate();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    return await new Promise((resolve, reject) => {
      let progress = 0;
      worker.on("message", ({ result, fraction }) => {
        if (fraction === undefined) return result ? resolve(result) : reject(failed());
        if (tell && fraction > progress + 0.01) {
          progress = fraction;
          tell({ stage: "transcribe", message: "Timing words", progress: 0.05 + 0.54 * Math.min(1, fraction / 0.68) });
        }
      });
      worker.once("error", () => reject(failed()));
      worker.once("exit", () => reject(signal.reason ?? failed()));
    });
  } finally {
    signal.removeEventListener("abort", cancel);
    await worker.terminate();
  }
}

// The video and transcript commands must use identical samples for the same
// video. Bound the pipe even for an input with incorrect duration metadata.
export async function videoPcm(path, signal, clock = []) {
  const limit = 1800 * 16000;
  try {
    const { stdout } = await execute("ffmpeg", ["-v", "error", "-nostdin", ...clock, ...source(path),
      "-vn", "-map", "0:a:0", "-af", VIDEO_AUDIO_FILTER, "-ac", "1", "-ar", "16000", "-f", "f32le", "-"], {
      signal, encoding: "buffer", maxBuffer: (limit + 16000) * 4,
    });
    if (stdout.length > (limit + 1600) * 4) throw inputError("Word timing supports up to 30 minutes of audio.", "Trim the video to 30 minutes or less.");
    return new Float32Array(stdout.buffer, stdout.byteOffset, stdout.length / 4);
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof ToolError) throw error;
    if (error.code === "ENOENT") throw unsupportedError("Install FFmpeg to read the video.");
    if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw inputError("Word timing supports up to 30 minutes of audio.", "Trim the video to 30 minutes or less.");
    throw inputError("Could not decode the audio.", "Choose a video with speech or export a new MP4 with sound.");
  }
}

export async function scratchDirectory(outPath) {
  let base = tmpdir();
  const space = await statfs(base).catch(() => null);
  if (outPath && space && space.bavail * space.bsize < 64 * 1024 * 1024) {
    base = dirname(outPath);
    await mkdir(base, { recursive: true });
  }
  return mkdtemp(join(base, "td-video-"));
}

export function timedSpeech(pcm, duration, { offline, signal = new AbortController().signal, onProgress, cache }) {
  return captionWords(pcm, duration, () => analyze(pcm, true, offline, signal, onProgress), signal, cache);
}

function keepGraph(kept) {
  // concat estimates a segment's final picture duration from its mean
  // frame interval. On irregular footage that pads the sound at every join.
  // Join audio alone and move pictures by exactly the removed movie time.
  const filters = [], streams = [], visible = [], shifts = [];
  let previous = 0;
  for (const [start, end] of kept) {
    const n = streams.length, span = "start=" + start + ":end=" + end;
    const from = Math.round(start * 1e6), to = Math.round(end * 1e6);
    visible.push(`gte(pts,${from})*lt(pts,${to})`);
    if (from > previous) shifts.push(`gte(PTS,${from})*${from - previous}`);
    previous = to;
    filters.push(`[0:a]atrim=${span},asetpts=PTS-round(${from}/1000000/TB),` +
      `${VIDEO_AUDIO_FILTER},apad=whole_dur=${to - from}us,atrim=duration=${to - from}us[a${n}]`);
    streams.push(`[a${n}]`);
  }
  filters.push(streams.join("") + "concat=n=" + streams.length + ":v=0:a=1[a]",
    `[0:v]settb=AVTB,select='${visible.join("+")}',setpts='PTS-(${shifts.join("+") || 0})'[v]`);
  return filters.join(";");
}

export function editPlan({ pieces, held }, duration, fillers, pauses) {
  const cuts = pieces.filter(p => (fillers && p.filler) || (pauses && p.pause));
  const kept = keptFromCuts(cuts, duration);
  if (!kept.length) throw failed();
  return { graph: keepGraph(kept), facts: { held, originalDurationSec: duration,
    fillerCuts: cuts.filter(c => c.filler).length, pauseCuts: cuts.filter(c => c.pause).length } };
}

/** The same plan from numbered words, with the editor's own rules for joining cuts. */
export function chosenPlan({ pieces, held, length }, duration, options) {
  const edits = createEdits(pieces, length), { chosenWords, ...counts } = applyEdits(edits, options);
  const kept = tidyRanges(edits.kept, duration);
  if (edits.empty || !kept.length) throw failed();
  return { graph: keepGraph(kept), facts: { ...counts, ...(options.cuts?.length && { chosenWords }), originalDurationSec: duration,
    held: held + pieces.filter(p => p.manual && !p.cut).length } };
}

async function previewTail(run, inputPath, audio, origin, from, to) {
  if (!audio) return;
  const end = Number(audio.start_time) - origin + Number(audio.duration);
  if (Number.isFinite(end) && Number(audio.duration) > 0) {
    const endUs = Math.round(end * 1e6);
    if (Math.round(from * 1e6) >= endUs) return "silent";
    if (Math.round(to * 1e6) > endUs) return "crossing";
    return;
  }
  // Matroska can omit stream duration. Look for one decoded audio frame
  // after the cut before allowing a video-only result.
  if (!from) return;
  const samples = await run("ffmpeg", ["-xerror", "-nostdin", ...source(inputPath), "-map", "0:a:0",
    "-ss", String(from), "-frames:a", "1", "-ac", "1", "-f", "s16le", "-"]);
  if (!samples.length) return "silent";
}

function captionBackground(startUs, tailStartUs) {
  if (tailStartUs !== undefined) {
    // Keep the frame already on screen when the preview starts, even if the
    // entire clip falls between two pictures. Round up so only pictures at
    // or before zero can fill that first tick. Keep later timestamps intact.
    return `[0:v]settb=AVTB,setpts=PTS-(${tailStartUs}),split[hold][live];` +
      "[hold]fps=25:start_time=0:round=up,trim=end_frame=1,settb=AVTB[first];" +
      "[live]trim=start_pts=1[rest];[first][rest]interleave[picture];[picture]";
  }
  if (!startUs) return "[0:v]";
  // Overlay only paints at picture timestamps. Give opening words a black
  // background at the caption strip's 25 Hz cadence until the first picture.
  const stepUs = 40_000;
  const frames = Math.max(1, Math.round(startUs / stepUs));
  // tpad normally shifts every picture. Anchor the first one at its original
  // movie time, then keep each actual frame interval (including variable rates).
  const clock = `if(lt(N,${frames}),N*${stepUs},if(eq(N,${frames}),${startUs},PREV_OUTPTS+PTS-PREV_INPTS))`;
  return `[0:v]settb=AVTB,tpad=start=${frames},setpts='${clock}'[picture];[picture]`;
}

export async function localVideo({ tool, inputPath, outPath, signal, overwrite, offline, captions, inputPaths = [inputPath], size, removeFillers, shortenPauses, analyzeOnly, analysis, cuts, tell }) {
  const dir = await scratchDirectory(outPath);
  const output = join(dir, "out.mp4");
  const run = async (cmd, args, maxBuffer = 1048576) =>
    (await execute(cmd, ["-v", "error", ...args], { cwd: dir, signal, encoding: "buffer", maxBuffer })).stdout;
  try {
    tell({ stage: "start", message: tool === "reframe-video" ? "Using FFmpeg to fit the whole picture without speaker tracking" : "Using local speech analysis and FFmpeg" });
    const info = await probeVideo(inputPath, signal);
    const duration = Number(info.format.duration);
    const video = videoTrack(info.streams);
    const audioStream = info.streams.find(s => s.codec_type === "audio");
    // FFmpeg rebases both streams to the container start, which can be nonzero.
    const firstPicture = captions && Number(audioStream?.start_time) < Number(video.start_time)
      ? Number(video.start_time) - Number(info.format.start_time) : 0;
    if (Math.abs(video.side_data_list?.find(s => s.rotation)?.rotation) % 180 === 90) {
      [video.width, video.height] = [video.height, video.width];
    }
    const reviewed = await step("input_read", () => {
      checkVideoSize(video, duration, tool === "edit-video" ? 5 : 30);
      if (firstPicture > duration) throw inputError("The first picture starts after the video ends.");
      if (captions?.scenes?.at(-1)?.end > duration + 0.1) throw layoutError("The layout extends past this video.");
      if (captions?.previewStart >= duration) throw inputError("Preview starts after the video ends.");
      if (captions?.timings) {
        try { return readWordTimes(captions.timings, duration, captions.fromVtt); }
        catch { throw timingError(); }
      }
      if (tool !== "reframe-video" && !analysis && !audioStream) {
        throw inputError("This video has no audio track.",
          captions ? "Choose a video with speech or supply timed words." : "Choose a video with speech.");
      }
    });
    if (captions?.dryRun) {
      return { tool, dryRun: true, engine: "ffmpeg", plannedOutput: outPath, durationSec: duration,
        width: video.width, height: video.height, needsRecognition: !reviewed };
    }
    const args = ["-nostdin", ...source(inputPath)];
    let facts, expectedDuration = duration, tail;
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
      let pcm;
      if (!captions?.timings && !analysis) {
        if (captions) pcm = await videoPcm(inputPath, signal);
        else {
          const audio = await run("ffmpeg", [...args, "-vn", "-af", VIDEO_AUDIO_FILTER, "-ac", "1", "-ar", "16000", "-f", "f32le", "-"], 20000000);
          pcm = new Float32Array(audio.buffer, audio.byteOffset, audio.length / 4);
        }
      }
      if (captions) {
        const from = captions.previewStart ?? 0;
        const leadUs = firstPicture > from ? Math.round((firstPicture - from) * 1e6) : 0;
        let tailStartUs;
        if (captions.previewDuration) {
          expectedDuration = Math.min(duration - from, captions.previewDuration);
          const origin = Number(info.format.start_time ?? 0);
          tail = await previewTail(run, inputPath, audioStream, origin, from, from + expectedDuration);
          // Seeking before the first picture can jump to its keyframe and
          // discard the very speech the preview needs. Trim after decoding.
          if (!leadUs && tail) {
            // Keep preroll and subtract the movie time on the finer filter clock.
            tailStartUs = Math.round((origin + from) * 1e6);
            args.splice(1, 0, "-ss", String(from), "-noaccurate_seek", "-copyts");
          } else if (!leadUs) args.splice(1, 0, "-ss", String(from), "-t", String(expectedDuration));
        }
        const { drawCaptions } = await import("./caption-render.mjs");
        let words = reviewed, analysisCached = false;
        if (!words) {
          tell({ stage: "transcribe", message: "Checking word timings", progress: 0.05 });
          ({ words, analysisCached } = await timedSpeech(pcm, duration, { offline, signal, onProgress: tell, cache: captions.cache }));
        }
        let scenes = captions.scenes;
        if (!scenes && captions.position === "auto" && video.height > video.width && video.height >= 320) {
          tell({ stage: "layout", message: "Checking for stacked panels", progress: 0.6 });
          const rows = await run("ffmpeg", ["-nostdin", ...source(inputPath), "-an", "-t", String(duration),
            "-vf", "fps=10,crop=iw:8:0:(ih-8)/2,scale=64:8,format=gray", "-f", "rawvideo", "-"], 10000000);
          scenes = splitScenes(rows, duration);
        }
        await drawCaptions(dir, words, { ...captions, scenes }, video, duration, signal, tell);
        tell({ stage: "encode", message: "Saving captioned MP4", progress: 0.81 });
        // The 25 Hz caption strip can round its end down before the last
        // picture. Hold its final state through the bounded preview.
        const strip = tail ? "[1:v]tpad=stop=1:stop_mode=clone[strip];" : "";
        const overlay = tail ? "[strip]" : "[1:v]";
        args.push("-f", "concat", "-safe", "1", "-i", "frames.txt");
        // A video keyframe seek can skip the last audio packets in an edit
        // list. Decode just the sound separately and trim on the movie clock.
        const separateAudio = tail === "crossing" && !leadUs;
        if (separateAudio) args.push("-vn", ...source(inputPath));
        args.push("-filter_complex",
          strip + captionBackground(leadUs, tailStartUs) + overlay + "overlay=0:0:eof_action=pass,pad=ceil(iw/2)*2:ceil(ih/2)*2[v]",
          "-map", "[v]", "-preset", "veryfast", "-crf", "18");
        if (tail !== "silent") args.push("-map", separateAudio ? "2:a:0" : "0:a:0?");
        if (leadUs || tail) {
          // Keep the filter's microsecond clock. Reordering B frames across
          // two frame rates can make the MP4 end before its last picture.
          args.push("-fps_mode:v", "passthrough", "-enc_time_base:v", "1:1000000", "-bf:v", "0");
          if (captions.previewDuration) {
            // -t stops new frames but a final frame can still last a whole
            // camera interval, even when the preview ends on black.
            const endUs = Math.round(expectedDuration * 1e6);
            // FFmpeg 8 also decodes the silent padding after the last real AAC
            // sample. End where the file says its sound does, on each clock.
            const soundEnd = Number(audioStream?.start_time) + Number(audioStream?.duration);
            const stop = origin => tail === "crossing" ? `:end=${Math.ceil((soundEnd - origin) * 1e6)}us` : "";
            if (separateAudio) args.push("-af", `atrim=start=${tailStartUs}us${stop(0)},asetpts=PTS-round(${tailStartUs}/1000000/TB)`);
            else if (tail !== "silent") args.push("-af", `atrim=start=${from}${stop(Number(info.format.start_time ?? 0))},asetpts=PTS-STARTPTS`);
            args.push("-t", String(expectedDuration),
              "-bsf:v", `setts=duration='if(gt(NEXT_PTS,PTS),NEXT_PTS,${endUs})-PTS'`);
          }
        }
        facts = { wordCount: words.length, analysisCached, engine: "ffmpeg", width: video.width, height: video.height,
          ...(captions.includeWords && { words }) };
      } else {
        const result = analysis ?? await analyze(pcm, false, offline, signal);
        if (analyzeOnly) {
          if (!result.pieces.some(p => !p.pause)) throw inputError("No speech found. Try a video with a clear voice.");
          return { analysis: { length: duration, held: result.held ?? 0, pieces: precisePieces(result.pieces, duration, pcm) } };
        }
        const plan = analysis ? chosenPlan(analysis, duration, { removeFillers, shortenPauses, cuts })
          : editPlan(result, duration, removeFillers, shortenPauses);
        args.push("-filter_complex", plan.graph, "-map", "[v]", "-map", "[a]", "-fps_mode:v", "passthrough", "-enc_time_base:v", "1:1000000");
        facts = plan.facts;
      }
    }
    // Never extend the picture to the final caption strip. Keep AAC packets
    // and use their time base so the MP4 duration survives both operations.
    const copyAudio = tool !== "edit-video" && !captions?.previewDuration && audioStream?.codec_name === "aac";
    if (copyAudio) args.push("-movie_timescale", audioStream.sample_rate);
    await run("ffmpeg", [...args, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a",
      copyAudio ? "copy" : "aac", "-movflags", "+faststart", output]);
    const check = await probeVideo(output, signal, true);
    const durationSec = Number(check.format.duration);
    if (!(durationSec > 0) || !check.streams.some(s => s.codec_type === "video") ||
        (audioStream && tail !== "silent" && !check.streams.some(s => s.codec_type === "audio"))) throw failed();
    if (captions) {
      const encoded = check.streams.find(s => s.codec_type === "video");
      if (encoded.codec_name !== "h264" || Math.abs(durationSec - expectedDuration) > 0.15 ||
          check.streams.some(s => s.codec_type === "audio" && s.codec_name !== "aac")) throw failed();
      facts.width = encoded.width;
      facts.height = encoded.height;
    }
    if (tool === "edit-video") facts.removedSec = Math.max(0, duration - durationSec);
    const saved = await saveMp4(output, outPath, { expectedBytes: (await stat(output)).size, overwrite, inputPaths, signal });
    tell({ stage: "done", message: "Video saved", progress: 1 });
    return { tool, inputPath, ...saved, ...facts, durationSec };
  } catch (error) {
    signal.throwIfAborted();
    if (error.code === "ENOENT" && ["ffmpeg", "ffprobe"].includes(error.path)) {
      throw missingFFmpeg();
    }
    throw error instanceof ToolError ? error : failed();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
