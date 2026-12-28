#!/usr/bin/env node
// One short recording, one recognition pass. Only the checkout CLI produces media.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { hash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { decodeAudioToMono } from "../../packages/tooldrawer/src/core/audio.mjs";
import { subtitleWords } from "../../packages/tooldrawer/src/core/subtitle-input.mjs";

const cli = fileURLToPath(new URL("../../packages/tooldrawer/bin/tooldrawer.mjs", import.meta.url));
const digest = path => hash("sha256", readFileSync(path));
const save = (path, value) => writeFileSync(path, value, { flag: "wx", mode: 0o600 });

function run(tool, input, output) {
  const args = [cli, tool, input, "-o", output, "--offline", "--json"];
  const result = spawnSync(process.execPath, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    process.exitCode = result.status || 1;
    throw Error(`${tool} failed. ${result.stdout.trim()}`);
  }
  const receipt = JSON.parse(result.stdout);
  assert.ok(receipt.ok && receipt.tool === tool && receipt.path === output);
  assert.equal(digest(output), receipt.sha256, "Saved file differs from CLI receipt");
  return receipt;
}

async function interview(source, folder, resume) {
  const wav = resolve(folder, "clean.wav");
  const checkpoint = resolve(folder, "cleanup.json");
  const srt = resolve(folder, "interview.srt");
  const txt = resolve(folder, "interview.txt");
  const original = digest(source);
  if (resume) {
    assert.deepEqual(readdirSync(folder).sort(), ["clean.wav", "cleanup.json"],
      "Resume only after transcription failed in an otherwise untouched folder");
  } else {
    mkdirSync(folder, { mode: 0o700 });
    const clean = run("clean-audio", source, wav);
    assert.equal(clean.pauseCuts, 0);
    assert.equal(clean.shortenedPauses, false);
    save(checkpoint, JSON.stringify({
      original, cleaned: clean.sha256, seconds: clean.originalDurationSec,
    }) + "\n");
  }

  const saved = JSON.parse(readFileSync(checkpoint, "utf8"));
  assert.equal(saved.original, original, "Recording changed since cleanup");
  assert.equal(saved.cleaned, digest(wav), "Cleaned WAV changed since cleanup");
  const { samples, durationSec } = await decodeAudioToMono(wav, 48000);
  assert.ok(samples.some(x => x !== 0), "Cleaned WAV is silent");
  assert.ok(Math.abs(durationSec - saved.seconds) <= 0.001, "Cleanup changed the duration");

  const captions = run("transcribe", wav, srt);
  const words = subtitleWords(readFileSync(srt, "utf8"));
  assert.ok(words.length && words.length === captions.wordCount, "Missing transcript words");
  assert.ok(words.at(-1).end <= durationSec + 0.001, "Last cue runs past the WAV");
  const text = words.map(word => word.text).join(" ") + "\n";
  save(txt, text);
  assert.ok(readFileSync(txt, "utf8") === text, "Transcript did not round-trip");
  assert.equal(digest(source), original, "Recording changed during the run");
  console.log(JSON.stringify({ wav, srt, txt, durationSec, cues: captions.segmentCount, resumed: resume }));
}

const [source, folder, flag, ...extra] = process.argv.slice(2);
if (!source || !folder || (flag !== undefined && flag !== "--resume") || extra.length) {
  console.error("Usage: node interview.mjs RECORDING NEW_FOLDER [--resume]");
  process.exitCode = 2;
} else {
  interview(resolve(source), resolve(folder), flag === "--resume").catch(error => {
    console.error(error.message);
    process.exitCode ||= 1;
  });
}
