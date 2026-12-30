// Draw once per word or layout change. FFmpeg holds each transparent frame
// until the next event, leaving the input video on its original clock.
import { fileURLToPath } from "node:url";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createCanvas, GlobalFonts } from "@napi-rs/canvas";
import { captionPosition, phrases, cueAt, paint } from "../shared/caption-paint.js";
import { clampScenes } from "./split-scenes.mjs";

const font = fileURLToPath(new URL("../video-runtime/inter.woff2", import.meta.url));
if (!GlobalFonts.has("InterLocal")) GlobalFonts.registerFromPath(font, "InterLocal");

export async function drawCaptions(dir, words, captions, video, duration, signal, tell) {
  const { style, color, position } = captions;
  const scenes = clampScenes(captions.scenes, duration);
  const cues = phrases(words, { ...captions, length: duration });
  const from = captions.previewStart ?? 0;
  const to = Math.min(duration, from + (captions.previewDuration ?? duration));
  const times = new Set([from, to]);
  for (const [i, { word }] of cues.entries()) {
    times.add(word.start);
    const end = word.end + 0.16, next = cues[i + 1]?.word.start;
    // A hold ending at the next word can land a rounding error early.
    // FFmpeg can show that zero-duration blank for a whole video frame.
    if (next === undefined || next - end > Number.EPSILON * next) times.add(Math.min(duration, end));
  }
  for (const scene of scenes) {
    times.add(scene.start);
    times.add(scene.end);
  }
  const { width, height } = video;
  const canvas = createCanvas(width, height);
  const g = canvas.getContext("2d");
  const lines = ["ffconcat version 1.0"];
  let index = 0, scene = 0, previous, last, lastTime = from;
  for (const t of [...times].sort((a, b) => a - b)) {
    signal.throwIfAborted();
    if (!Number.isFinite(t) || t < from) continue;
    if (t >= to) break;
    while (scenes[scene]?.end <= t) scene++;
    const split = scenes[scene]?.start <= t && scenes[scene].layout === "split";
    const y = captionPosition(position, split, width > height);
    const cue = cueAt(cues, t, style);
    if (previous === cue && last === y) continue;
    previous = cue;
    last = y;
    if (index) lines.push("duration " + (t - lastTime).toFixed(6));
    lastTime = t;
    g.clearRect(0, 0, width, height);
    paint(g, cue, t, style, color, false, y, captions);
    const name = index++ + ".png";
    await writeFile(join(dir, name), await canvas.encode("png"), { signal });
    lines.push("file " + name);
    if (index % 50 === 1) tell({ stage: "render", message: "Drawing captions", progress: 0.6 + 0.2 * (t - from) / (to - from) });
  }
  if (!index) {
    g.clearRect(0, 0, width, height);
    paint(g, cueAt(cues, from, style), from, style, color, false, captionPosition(position, false, width > height), captions);
    await writeFile(join(dir, "0.png"), await canvas.encode("png"), { signal });
    lines.push("file 0.png");
    index = 1;
    lastTime = from;
  }
  lines.push("duration " + Math.max(0, to - lastTime).toFixed(6), "file " + (index - 1) + ".png");
  await writeFile(join(dir, "frames.txt"), lines.join("\n") + "\n");
}
