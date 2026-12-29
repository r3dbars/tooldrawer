import { execFile } from "node:child_process";
import { openAsBlob } from "node:fs";
import { promisify } from "node:util";
import { cutShort } from "../shared/edit-video/cut-short.js";
import { corruptInput, inputError, unsupportedError, ToolError } from "./errors.mjs";
import { ensureReadableFile } from "./io.mjs";
import { step } from "./stage.mjs";

export const source = path => ["-protocol_whitelist", "file", "-f", /[.](?:webm|mkv)$/i.test(path) ? "matroska" : "mov", "-i", path];
export const VIDEO_HINT = "Check that the file plays from start to finish, or export the original as an MP4.";
export const unreadableVideo = () => inputError("Could not read this video.", VIDEO_HINT);
export const missingFFmpeg = () => unsupportedError("Video processing needs FFmpeg and ffprobe or Google Chrome.",
  "Install FFmpeg with ffprobe for short MP4 clips, or get Google Chrome from https://www.google.com/chrome.");

export async function checkVideoCopy(path, signal) {
  signal?.throwIfAborted();
  let file;
  try { file = await openAsBlob(path); }
  catch { throw unreadableVideo(); }
  if (await cutShort(file)) {
    throw corruptInput("The end of this video is missing.", "Copy or download it again, then use the complete copy.");
  }
  signal?.throwIfAborted();
}

// A complete index can fool ffprobe. Refuse a partial copy before looking
// up cached analysis or asking the user to install a video engine.
export async function ensureReadableVideo(inputPath, signal) {
  const path = await ensureReadableFile(inputPath);
  await step("input_read", () => checkVideoCopy(path, signal));
  return path;
}

const execute = promisify(execFile);
const entries = "stream=codec_type,codec_name,width,height,avg_frame_rate,r_frame_rate,nb_frames,sample_rate,initial_padding,start_time,duration:stream_disposition=attached_pic:stream_side_data=rotation:format=format_name,start_time,duration";

// FFmpeg also lists cover art on an audio recording as a video stream.
export function videoTrack(streams) {
  const track = streams.find(s => s.codec_type === "video" && !s.disposition?.attached_pic);
  if (!track) throw inputError("No readable video track found.", "Choose an MP4, MOV or WebM file with a video track.");
  return track;
}

// FFprobe errors include the command, the local path and arbitrary file metadata.
// A damaged export is a save failure, not a reason to replace the original.
export function probeVideo(path, signal, saved = false) {
  return step(saved ? "output" : "input_read", async () => {
    signal?.throwIfAborted();
    let info;
    try {
      const { stdout } = await execute("ffprobe", ["-v", "error", "-show_entries", entries, "-of", "json", ...source(path)], { signal });
      info = JSON.parse(stdout);
    } catch (error) {
      signal?.throwIfAborted();
      if (error.code === "ENOENT" || error.code === "EACCES") throw missingFFmpeg();
    }
    const video = info?.streams?.find(s => s.codec_type === "video" && !s.disposition?.attached_pic);
    if (info?.format && video?.width && video.height) return info;
    if (!saved && info?.format && info.streams?.length) videoTrack(info.streams);
    if (saved) throw new ToolError("Could not verify the saved video.", { hint: "Check the available disk space and try saving again." });
    throw unreadableVideo();
  });
}

// When the first real sound plays, on the file's own clock. Opus starts with a
// few milliseconds that only prepare the decoder and are never played.
export async function firstSound(path, signal) {
  const { stdout } = await execute("ffprobe", ["-v", "error", "-select_streams", "a:0", "-read_intervals", "%+#4",
    "-show_entries", "frame=pts_time", "-of", "json", ...source(path)], { signal });
  return Number(JSON.parse(stdout).frames?.[0]?.pts_time);
}

// Where a track really ends, on the file's own clock. WebM states one length for
// the whole file, so this reads every packet without decoding any.
export async function trackEnd(path, track, signal) {
  const { stdout } = await execute("ffprobe", ["-v", "error", "-select_streams", track, "-show_entries", "packet=pts_time,duration_time",
    "-of", "json", ...source(path)], { signal, maxBuffer: 64 << 20 });
  return JSON.parse(stdout).packets.reduce((end, { pts_time: at, duration_time: lasts }) =>
    at === undefined ? end : Math.max(end, Number(at) + (Number(lasts) || 0)), -Infinity);
}

export function checkVideoSize({ width, height }, duration, maxMinutes) {
  if (!(duration > 0)) throw unreadableVideo();
  if (duration > maxMinutes * 60 || Math.max(width, height) > 4096) {
    throw inputError(
      `For FFmpeg, choose a video up to ${maxMinutes} minutes and 4096 pixels per side.`,
      "Trim the video or export a smaller copy, then try again.",
    );
  }
}
