import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { hashFile } from "../../packages/tooldrawer/src/core/io.mjs";
import { sampleTrack, trimPadding } from "../../src/tools/edit-video/sample.js";
import { makeClip } from "./run.mjs";

const ffmpeg = (args, input) => execFileSync("ffmpeg", ["-v", "error", "-nostdin", ...args],
  { input, maxBuffer: 4_000_000 });
const story = fileURLToPath(new URL("../../public/examples/story.mp4", import.meta.url));

async function scratch(t) {
  const dir = await mkdtemp(join(tmpdir(), "td clip "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { input: join(dir, "source.mp4"), out: join(dir, "result") };
}

test("silent clips, mismatched streams and unsafe output destinations stop before the first tool", async t => {
  const { input, out } = await scratch(t);
  const never = t.mock.fn();
  ffmpeg(["-i", story, "-an", "-c:v", "copy", input]);
  const silent = await makeClip({ input, out }, never);
  assert.equal(silent.ok, false);
  assert.equal(silent.steps[0].reason, "expected_one_audio_track");
  assert.ok(silent.steps.slice(1).every(step => step.status === "skipped"));
  await assert.rejects(readdir(out), { code: "ENOENT" });
  ffmpeg(["-i", story, "-t", "1", "-i", story, "-map", "0:v", "-map", "1:a", "-c", "copy", out + ".mp4"]);
  const short = await makeClip({ input: out + ".mp4", out }, never);
  assert.equal(short.steps[0].reason, "misaligned_streams");
  const before = await hashFile(input);
  const conflict = await makeClip({ input: story, out: input }, never);
  assert.equal(conflict.steps[0].reason, "output_exists");
  assert.deepEqual(await hashFile(input), before);
  assert.equal(never.mock.callCount(), 0);
});

test("a false receipt cannot pass a damaged edit downstream", async t => {
  const { out } = await scratch(t);
  const result = await makeClip({ input: story, out }, async (tool, input, path) => {
    const receipt = { ok: true, tool, path, ...await hashFile(input) };
    await writeFile(path, "partial");
    return receipt;
  });
  assert.equal(result.steps[1].reason, "file_mismatch");
  assert.ok(result.steps.slice(2).every(step => step.status === "skipped"));
  assert.deepEqual(await readdir(out), []);
});

test("a short WAV is never handed to reframe or silently substituted for the original audio", async t => {
  const { out } = await scratch(t);
  const calls = [];
  const result = await makeClip({ input: story, out }, async (tool, input, path) => {
    calls.push([tool, input]);
    if (tool === "edit-video") await copyFile(input, path);
    else ffmpeg(["-i", input, "-t", "1", "-ac", "1", "-ar", "48000", path]);
    return { ok: true, tool, path, ...await hashFile(path), fillerCuts: 0, pauseCuts: 0, shortenedPauses: false };
  });
  assert.deepEqual(calls, [["edit-video", story], ["clean-audio", join(out, "edited.mp4")]]);
  assert.equal(result.steps[2].reason, "cleanup_changed_timeline");
  assert.ok(result.steps.slice(3).every(step => step.status === "skipped"));
  assert.deepEqual(await readdir(out), ["edited.mp4"]);
});

test("a landscape reframe stops before captioning and keeps the validated video", async t => {
  const { out } = await scratch(t);
  const calls = [];
  const result = await makeClip({ input: story, out, fit: true }, async (tool, input, path, flags, env) => {
    calls.push([tool, input, flags, env.TOOLDRAWER_VIDEO_ENGINE]);
    if (tool === "clean-audio") ffmpeg(["-i", input, "-ac", "1", "-ar", "48000", path]);
    else await copyFile(input, path);
    return { ok: true, tool, path, ...await hashFile(path), fillerCuts: 0, pauseCuts: 0, shortenedPauses: false };
  });
  assert.deepEqual(calls[2], ["reframe-video", join(out, "clean.mp4"),
    ["--mode", "fit", "--size", "720", "--no-analysis-cache"], "ffmpeg"]);
  assert.equal(calls.length, 3);
  assert.equal(result.steps[4].reason, "expected_vertical_video");
  assert.equal(result.steps[5].status, "skipped");
  assert.deepEqual((await readdir(out)).sort(), ["clean.mp4", "clean.wav", "edited.mp4"]);
});

// Use the editor's own two synthetic hesitations and long pause. A black
// picture lets us count actual caption pixels without reading the transcript.
function fixture(input) {
  const draft = fileURLToPath(new URL("../../public/examples/speech/v1/af_heart-draft.mp3", import.meta.url));
  const audio = ffmpeg(["-i", draft, "-ar", "24000", "-ac", "1", "-f", "f32le", "-"]);
  const { pcm, sampleRate } = sampleTrack(trimPadding(new Float32Array(audio.buffer, audio.byteOffset, audio.length / 4)));
  ffmpeg(["-f", "lavfi", "-i", "color=black:s=320x180:r=24", "-f", "f32le", "-ar", String(sampleRate), "-ac", "1", "-i", "pipe:0",
    "-filter_complex", "anoisesrc=amplitude=0.004:seed=42:r=24000[n];[1:a][n]amix=duration=first:normalize=0[a]",
    "-map", "0:v", "-map", "[a]", "-t", String(pcm.length / sampleRate), "-c:v", "libx264", "-threads", "2",
    "-c:a", "aac", input], Buffer.from(pcm.buffer));
}

test("offline CLI cuts, cleans, replaces audio, reframes and burns captions", {
  skip: process.env.TD_VIDEO_PROOF !== "1" && "Set TD_VIDEO_PROOF=1 with the built CLI and cached video models",
}, async t => {
  const { input, out } = await scratch(t);
  fixture(input);
  const original = await hashFile(input);
  const result = await makeClip({ input, out });
  assert.ok(result.ok, JSON.stringify(result.steps));
  const [source, edit, wav, clean, vertical, finished] = result.steps;
  assert.ok(edit.fillerCuts > 0 && edit.pauseCuts > 0);
  assert.ok(edit.duration < source.duration - 1);
  assert.ok(Math.abs(wav.duration - edit.audioDuration) <= 0.05);
  // The last quarter second has only seeded noise. A silent output would
  // also pass this check unless the opening sentence stays audible.
  const pcm = path => {
    const data = ffmpeg(["-i", path, "-vn", "-ar", "48000", "-ac", "1", "-f", "s16le", "-"]);
    return new Int16Array(data.buffer, data.byteOffset, data.length / 2);
  };
  const power = samples => samples.reduce((sum, value) => sum + value * value, 0) / samples.length;
  const before = pcm(edit.path), after = pcm(finished.path);
  assert.ok(power(after.slice(-12000)) < power(before.slice(-12000)) / 4);
  assert.ok(power(after.slice(8000, 48000)) > power(before.slice(8000, 48000)) / 2);
  const sound = path => ffmpeg(["-i", path, "-map", "0:a:0", "-c:a", "copy", "-f", "adts", "-"]);
  assert.notDeepEqual(sound(edit.path), sound(clean.path));
  assert.deepEqual(sound(clean.path), sound(finished.path));
  assert.deepEqual([finished.width, finished.height], [720, 1280]);
  assert.ok(finished.wordCount > 0);
  const lit = path => ffmpeg(["-i", path, "-vf", "fps=2,scale=180:320,format=gray", "-f", "rawvideo", "-"])
    .reduce((n, pixel) => n + (pixel > 100), 0);
  assert.equal(lit(vertical.path), 0);
  assert.ok(lit(finished.path) > 100);
  assert.deepEqual(await hashFile(input), original);
});
