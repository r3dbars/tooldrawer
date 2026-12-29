import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localVideo } from "../src/core/local-video.mjs";
import { nativeSupport, supportsNativeVideo } from "../src/core/native-support.mjs";

const ffmpeg = (...args) => execFileSync("ffmpeg", ["-v", "error", "-nostdin", ...args]);
const blocks = [0, 500, 1000, 1500];
const pulses = blocks.flatMap(t => [t + 180, t + 260, t + 400]);

// Luma encodes the original 50 Hz frame number. Drop frames only after
// numbering them, leaving uneven gaps around the two adjacent cut words.
function fixture(path, { irregular, origin = 0, audio = 0, video = 0 }) {
  const select = [0, 1, 2, 9, 10, 15, 16, 20, 24].map(i => `eq(mod(n,25),${i})`).join("+");
  const tone = pulses.map(t => `between(t,${t / 1000},${(t + 12) / 1000})`).join("+");
  ffmpeg("-itsoffset", String(video / 1000), "-f", "lavfi", "-i",
    "nullsrc=s=64x48:r=50:d=2,geq=lum='20+2*N':cb=128:cr=128" +
      (irregular ? `,select='${select}'` : "") + `,trim=start=${video / 1000}`,
    "-itsoffset", String(audio / 1000), "-f", "lavfi", "-i",
    `aevalsrc='0.7*sin(2*PI*1000*t)*(${tone})':s=48000:d=2,atrim=start=${audio / 1000}`,
    "-fps_mode", "passthrough", "-c:v", "libx264", "-crf", "0", "-c:a", "pcm_s16le",
    "-output_ts_offset", String(origin), path);
}

function decode(path) {
  const input = ["-protocol_whitelist", "file", "-i", path];
  const { frames, streams } = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries",
    "stream=start_time:frame=media_type,best_effort_timestamp_time", "-of", "json", ...input]));
  const raw = ffmpeg(...input, "-an", "-fps_mode", "passthrough", "-pix_fmt", "yuv420p", "-f", "rawvideo", "-");
  const pictures = frames.filter(f => f.media_type === "video").map((f, i) => ({
    time: Math.round(1000 * f.best_effort_timestamp_time),
    id: Math.round((raw[i * 64 * 48 * 1.5] - 20) / 2),
  }));
  const pcm = ffmpeg(...input, "-vn", "-ar", "48000", "-ac", "1", "-f", "s16le", "-");
  const starts = streams.map(s => Math.round(1000 * s.start_time));
  const sounds = [];
  let last = -Infinity;
  for (let i = 0; i < pcm.length / 2; i++) {
    if (Math.abs(pcm.readInt16LE(i * 2)) <= 6500) continue;
    if (i - last > 960) sounds.push(starts[1] + Math.round(i / 48));
    last = i;
  }
  return { pictures, sounds, starts, audioMs: pcm.length / 96 };
}

test("Edit Video keeps picture and sound on the edited movie clock", async t => {
  if (!supportsNativeVideo("edit-video", await nativeSupport())) return t.skip("needs ffprobe, libx264 and AAC");
  const dir = await mkdtemp(join(tmpdir(), "edit-clock-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const scenario of [
    { name: "constant rate" },
    { name: "irregular timestamps", irregular: true },
    { name: "between frames", irregular: true, edge: 215 },
    { name: "nonzero movie origin", irregular: true, origin: 1 },
    { name: "delayed sound", audio: 100 },
    { name: "delayed picture", video: 100 },
  ]) await t.test(scenario.name, async () => {
    const { name, edge = 220, origin = 0, audio = 0, video = 0 } = scenario;
    const inputPath = join(dir, name + ".mov"), outPath = join(dir, name + ".mp4");
    fixture(inputPath, scenario);
    const source = decode(inputPath);
    assert.deepEqual(source.starts, [origin * 1000 + video, origin * 1000 + audio]);
    assert.deepEqual(source.sounds, pulses.map(t => t + origin * 1000));
    for (const p of source.pictures) assert.equal(p.time, origin * 1000 + p.id * 20);

    const pieces = blocks.flatMap(base => {
      const bounds = [0, edge, 260, edge + 80, 500];
      return bounds.slice(1).map((end, i) => ({
        text: "word", start: (base + bounds[i]) / 1000, end: (base + end) / 1000,
      }));
    });
    const cuts = pieces.flatMap((_, i) => [1, 2].includes(i % 4) ? [[i, i]] : []);
    const receipt = await localVideo({
      tool: "edit-video", inputPath, outPath, offline: true, cuts,
      analysis: { length: 2, held: 0, pieces }, signal: new AbortController().signal, tell() {},
    });
    assert.equal(receipt.chosenWords, 8);
    const result = decode(outPath);
    // Four 80 ms removals. Check every frame and pulse against the source,
    // independently of the renderer's cut planner and duration metadata.
    const keep = ms => ms % 500 < edge || ms % 500 >= edge + 80;
    const edited = ms => ms - 80 * (Math.floor(ms / 500) + Number(ms % 500 >= edge + 80));
    const expected = source.pictures.filter(p => keep(p.id * 20));
    const marks = pulses.filter(keep);
    assert.equal(result.sounds.length, marks.length);
    for (const [i, mark] of marks.entries()) {
      const drift = result.sounds[i] - edited(mark);
      assert.ok(Math.abs(drift) <= 2, `pulse at ${mark} ms shifted by ${drift} ms`);
      const picture = result.pictures.find(p => p.id * 20 === mark);
      assert.ok(picture && Math.abs(picture.time - result.sounds[i]) <= 2, `A/V mismatch at ${mark} ms`);
    }
    assert.deepEqual(result.pictures.map(p => p.id), expected.map(p => p.id));
    for (const [i, p] of expected.entries()) assert.ok(Math.abs(result.pictures[i].time - edited(p.id * 20)) <= 2);
    assert.ok(Math.abs(result.audioMs - 1680) < 22); // Allow one AAC frame of padding.
    assert.ok(Math.abs(receipt.durationSec - 1.68) <= 0.021);
  });
});
