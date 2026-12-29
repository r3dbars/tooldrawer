// Build the verifier input in its temporary directory from the website sample.
// Keep generated media out of Git. Only the package verifier needs ffmpeg.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { sampleTrack, trimPadding } from "../../src/tools/edit-video/sample.js";

const file = (path) => fileURLToPath(new URL(path, import.meta.url));
const ffmpeg = (args, input) => execFileSync("ffmpeg", ["-v", "error", ...args], { input, maxBuffer: 2 ** 26 });

// The same clip played `times` times in a row, without encoding it again.
export function repeatVideo(input, output, times) {
  ffmpeg(["-y", "-stream_loop", String(times - 1), "-i", input, "-c", "copy", "-movflags", "+faststart", output]);
}

export function makeEditVideo(output) {
  const raw = ffmpeg(["-i", file("../../public/examples/speech/v1/af_heart-draft.mp3"), "-ac", "1", "-ar", "24000", "-f", "f32le", "-"]);
  const { pcm, sampleRate } = sampleTrack(trimPadding(new Float32Array(new Uint8Array(raw).buffer)));
  const seconds = pcm.length / sampleRate;
  ffmpeg([
    "-y", "-loop", "1", "-framerate", "24", "-i", file("../../public/examples/podcast.webp"),
    "-f", "f32le", "-ar", String(sampleRate), "-ac", "1", "-i", "-",
    "-vf", "scale=480:270:force_original_aspect_ratio=increase,crop=480:270", "-t", String(seconds),
    "-c:v", "libx264", "-profile:v", "high", "-pix_fmt", "yuv420p", "-crf", "33", "-g", "48",
    "-c:a", "aac", "-b:a", "96k", "-ar", "48000", "-map_metadata", "-1", "-movflags", "+faststart",
    output,
  ], Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength));
}
