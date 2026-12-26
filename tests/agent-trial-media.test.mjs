import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { BATCH, LOCAL_TOOLS } from "../packages/tooldrawer/src/catalog.mjs";
import { CLI_TO_MCP, scoreTask } from "../scripts/agent-trials/score.mjs";
import { FACTS, HIGHLIGHTS, buildHighlightsFixture } from "../scripts/agent-trials/fixtures.mjs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync, execFileSync } from "node:child_process";
import { readWav, writeWav } from "../scripts/agent-trials/wav.mjs";
import { runCheck, videoCheck, mono } from "../scripts/agent-trials/checks.mjs";
import { momentsCheck, speakersCheck, stemsCheck, qualifyExport } from "../scripts/agent-trials/media-checks.mjs";

const { tasks } = JSON.parse(readFileSync(new URL("./agent-trials/tasks-local.json", import.meta.url)));
const spec = id => tasks.find(t => t.id === id).check;

test("every catalog command maps to its local call and every oracle picks an expected tool", () => {
  for (const { cliName, mcpName } of [...LOCAL_TOOLS, BATCH]) {
    assert.ok(mcpName && cliName);
    assert.equal(CLI_TO_MCP[cliName], mcpName);
    if (cliName !== BATCH.cliName) assert.ok(tasks.some(t => t.tool.includes(mcpName)), cliName);
  }
  for (const task of tasks) {
    const steps = Array.isArray(task.oracle[0]) ? task.oracle : [task.oracle];
    const parsed = { shellCommands: steps.map(args => "tooldrawer " + args.join(" ")) };
    const score = passed => scoreTask({ task, parsed, surface: "local", kind: "can", check: { passed } });
    assert.equal(score(true).picked, true, task.id);
    assert.equal(score(true).success, !task.tool.includes("remove_music"), task.id);
    assert.equal(score(false).success, false, task.id);
  }
});

test("local checks require known types, fixture references and all requested outputs", () => {
  const types = new Set(["answer", "transcript", "subtitles", "wav", "video", "clean", "upscale", "cutout", "moments", "speakers", "stems"]);
  for (const { id, check: c, fixtures, oracle } of tasks) {
    assert.ok(types.has(c.type), id);
    if (["moments", "speakers", "stems", "video"].includes(c.type)) assert.ok(fixtures.includes(c.fixture), id);
    if (c.type === "video") assert.ok(FACTS[c.ref]?.text && Number.isFinite(c.shorterBySec), id);
    if (c.type === "stems") assert.ok(c.speech.length && c.speech.every(k => FACTS.speech[k]), id);
    if (oracle.includes("--music-output")) assert.equal(c.music, oracle[oracle.indexOf("--music-output") + 1]);
  }
});

test("moments need distinct ranked peaks inside real intervals, the requested mode and count", () => {
  const rows = [1, 2, 3].map(rank => ({ rank, start: rank, end: rank + 1, peakSec: rank + 0.5, score: 4 - rank }));
  const check = moments => momentsCheck({ mode: "highlights", moments }, 5, spec("find-moments-top3")).passed;
  assert.equal(check(rows), true);
  for (const bad of [[], rows.slice(1), [{}, ...rows.slice(1)], ...[
    { end: 1 }, { end: 99 }, { rank: 2 }, { peakSec: -1 }, { score: null }, { score: 0 }, { start: "1" },
    { start: 2, end: 3, peakSec: 2.5 },
  ].map(change => [{ ...rows[0], ...change }, ...rows.slice(1)])]) assert.equal(check(bad), false);
  const query = spec("find-moments-query");
  assert.equal(momentsCheck({ mode: "highlights", moments: rows }, 5, query).passed, false);
  assert.equal(momentsCheck({ mode: "query", query: "presenter", moments: rows }, 5, query).passed, true);
});

test("speaker exports reject missing names, broken clocks, empty turns and out-of-range intervals", () => {
  const check = (kind, text) => speakersCheck(text, 10, spec("identify-speakers-" + kind)).passed;
  const named = "00:00 - 00:03 Host\n00:04 - 00:09 Guest";
  assert.equal(check("named", named), true);
  assert.equal(check("named", named.replace("Guest", "Other")), false);
  assert.equal(check("named", "Host Guest"), false);
  const srt = "1\n00:00:00,000 --> 00:00:03,000\nSpeaker 1\n\n2\n00:00:04,000 --> 00:00:09,000\nSpeaker 2";
  assert.equal(check("srt", srt), true);
  assert.equal(check("srt", srt.replace("09,", "03,")), false);
  assert.equal(check("srt", srt.replace("09,", "69,")), false);
  const turns = [{ speaker: "A", start: 0, end: 3 }, { speaker: "B", start: 5, end: 9 }];
  assert.equal(check("json", JSON.stringify({ turns })), true);
  for (const bad of [[], turns.slice(1), turns.toReversed(), turns.map(r => ({ ...r, end: r.start + 0.01 })), [turns[0], { ...turns[1], end: 20 }], [null]]) {
    assert.equal(check("json", JSON.stringify({ turns: bad })), false);
  }
});

test("paired stem statistics reject copies, silence, truncation, missing and unrelated residuals", () => {
  const input = [1, 0, -1], voice = [0.9, 0, -0.9], music = [0.1, 0, -0.1];
  const check = (v, m) => stemsCheck(input, v, m, true).passed;
  assert.equal(check(voice, music), true);
  for (const bad of [undefined, [], [0], [0, 0, 0], voice, [0, 0.2, 0]]) assert.equal(check(voice, bad), false);
  for (const bad of [input, [0, 0, 0], [1], music]) assert.equal(check(bad, music), false);
  assert.equal(stemsCheck(input, input, null, false).passed, false);
});

test("music removal keeps the picture, dialogue and original duration", () => {
  const c = spec("remove-music-video");
  assert.equal(c.preservePicture, true);
  const check = change => videoCheck({ streams: ["audio", "video"], before: 12, after: 12, recall: 1, ...change }, c).passed;
  assert.equal(check({}), true);
  for (const bad of [{ streams: ["video"] }, { streams: ["audio"] }, { after: 10 }, { after: 15 }, { recall: 0 }]) assert.equal(check(bad), false);
});

test("runCheck rejects a missing second stem and altered originals before decoding", async t => {
  const root = mkdtempSync(join(tmpdir(), "trial-files-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const work = join(root, "work");
  mkdirSync(work);
  const check = spec("remove-music-both-stems");
  const run = () => runCheck({ check }, { work, fixtures: root, before: {} });
  writeFileSync(join(root, check.fixture), "input placeholder");
  writeFileSync(join(work, check.fixture), "input placeholder");
  writeFileSync(join(work, check.file), "output placeholder");
  const missing = await run();
  assert.equal(missing.passed, false);
  assert.equal(missing.detail.reason, "missing_music");
  writeFileSync(join(work, check.fixture), "changed");
  const changed = await run();
  assert.equal(changed.passed, false);
  assert.equal(changed.detail.reason, "original_changed");
});

test("music exports cannot prove separation without a reference track", () => {
  for (const task of tasks.filter(t => t.tool.includes("remove_music"))) {
    const check = qualifyExport(task.check, { passed: true, detail: { recall: 1 } });
    assert.equal(check.passed, false);
    assert.equal(check.detail.export_ok, true);
    assert.equal(check.detail.reason, "no_music_reference");
    const parsed = { shellCommands: ["tooldrawer " + task.oracle.join(" ")] };
    const result = scoreTask({ task, parsed, surface: "local", kind: "can", check });
    assert.ok(result.picked && !result.completed && !result.success);
  }
});

function writeDualMonoWav(samples, sampleRate) {
  const frames = samples.length, buf = Buffer.alloc(44 + frames * 4);
  buf.write("RIFF", 0); buf.writeUInt32LE(36 + frames * 4, 4); buf.write("WAVE", 8);
  buf.write("fmt ", 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(sampleRate, 24); buf.writeUInt32LE(sampleRate * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34);
  buf.write("data", 36); buf.writeUInt32LE(frames * 4, 40);
  for (let i = 0; i < frames; i++) {
    const s = Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767);
    buf.writeInt16LE(s, 44 + i * 4);
    buf.writeInt16LE(s, 46 + i * 4);
  }
  return buf;
}

test("dual mono stems mix down to the same samples as the original mono WAV", () => {
  const samples = new Float32Array(1600).fill(0.25);
  const original = readWav(writeWav(samples, 16000));
  const mixed = readWav(writeDualMonoWav(samples, 16000));
  assert.equal(original.channels, 1);
  assert.equal(mixed.channels, 2);
  assert.deepEqual([...mixed.samples], [...original.samples]);
});

test("dual mono stems have the same level as the original mono samples", t => {
  if (spawnSync("ffmpeg", ["-version"]).status !== 0) return t.skip("needs ffmpeg on PATH to pan a mono WAV to dual-mono");
  const dir = mkdtempSync(join(tmpdir(), "trial-level-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = join(dir, "mono.wav"), output = join(dir, "stereo.wav");
  writeFileSync(input, writeWav(new Float32Array(1600).fill(0.25), 16000));
  execFileSync("ffmpeg", ["-v", "error", "-i", input, "-af", "pan=stereo|c0=c0|c1=c0", output]);
  assert.deepEqual(mono(input), mono(output));
});

test("the three-highlight oracle has enough distinct scenes and time for separated peaks", t => {
  const c = spec("find-moments-top3");
  assert.equal(c.fixture, HIGHLIGHTS);
  assert.equal(c.count, 3);
  assert.equal(FACTS[HIGHLIGHTS].durationSec, 40);
  if (spawnSync("ffmpeg", ["-version"]).status !== 0) return t.skip("needs ffmpeg on PATH to encode the four-scene highlight fixture");
  const dir = mkdtempSync(join(tmpdir(), "trial-scenes-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = buildHighlightsFixture(dir);
  const frames = execFileSync("ffmpeg", ["-v", "error", "-i", input, "-vf", "fps=1/10,scale=32:18", "-f", "framemd5", "-"], { encoding: "utf8" });
  const hashes = frames.split("\n").filter(line => line.startsWith("0,")).map(line => line.split(",").at(-1));
  assert.equal(hashes.length, 4);
  assert.equal(new Set(hashes).size, 4);
});
