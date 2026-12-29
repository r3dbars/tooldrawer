// Offline integration check. Keep the synthetic recording and exports for review.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { decodeAudioToMono, writeMonoWav } from "../../packages/tooldrawer/src/core/audio.mjs";
import { subtitleWords } from "../../packages/tooldrawer/src/core/subtitle-input.mjs";

const script = name => fileURLToPath(new URL(name, import.meta.url));
const expected = "The lighthouse opens at noon. Please bring a blue umbrella.";
if (process.argv.length !== 3) throw Error("Usage: node verify-interview.mjs NEW_FOLDER");
const cwd = resolve(process.argv[2]);
mkdirSync(cwd, { mode: 0o700 });
const path = name => resolve(cwd, name);
const read = name => readFileSync(path(name), "utf8").trim();
function invoke(args, status = 0, env = process.env) {
  const result = spawnSync(process.execPath, args, { cwd, env, encoding: "utf8" });
  assert.equal(result.status, status, result.stderr);
  return result;
}

invoke([script("../../packages/tooldrawer/bin/tooldrawer.mjs"), "speak", expected,
  "--offline", "--json", "-o", "voice.wav"]);
const rate = 48000;
const { samples } = await decodeAudioToMono(path("voice.wav"), rate);
const noisy = new Float32Array(samples.length + rate * 0.8);
noisy.set(samples, rate * 0.3);
let seed = 27;
for (let i = 0; i < noisy.length; i++) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  noisy[i] += (seed / 2 ** 31 - 1) * 0.012;
}
const source = path("recording.wav");
await writeMonoWav(source, [noisy], noisy.length, rate);
const original = readFileSync(source);
const args = [script("interview.mjs"), source, "result"];
const failed = invoke(args, 3, { ...process.env, TOOLDRAWER_CACHE_DIR: path("empty") });
assert.match(failed.stderr, /transcribe failed.*network_error/);
assert.deepEqual(readdirSync(path("result")).sort(), ["clean.wav", "cleanup.json"]);
const wav = path("result/clean.wav");
const before = statSync(wav, { bigint: true });
const retry = invoke([...args, "--resume"]);
assert.equal(JSON.parse(retry.stdout).resumed, true);
const after = statSync(wav, { bigint: true });
assert.equal(after.ino, before.ino);
assert.equal(after.mtimeNs, before.mtimeNs);
assert.ok(readFileSync(source).equals(original));

const { samples: clean } = await decodeAudioToMono(wav, rate);
assert.equal(clean.length, noisy.length);
const tailPower = audio => audio.slice(-rate / 4).reduce((sum, x) => sum + x * x, 0);
const remaining = tailPower(clean) / tailPower(noisy);
assert.ok(remaining < 0.5, "Expected quieter background after speech");
assert.equal(read("result/interview.txt"), expected);
const words = subtitleWords(read("result/interview.srt"));
assert.equal(words.map(w => w.text).join(" "), expected);
// Speech above -37 dBFS in the reference voice, including the 300 ms lead-in.
// Allow the first caption to start at zero and 350 ms for other cue estimates.
assert.ok(words[0].start <= 0.612 && Math.abs(words[4].end - 2.09) < 0.35);
assert.ok(Math.abs(words[5].start - 2.882) < 0.35 && Math.abs(words.at(-1).end - 4.156) < 0.35);
console.log("Recovered both sentences without repeating cleanup.");
console.log(remaining === 0 ? "The final 250 ms are silent." :
  `Tail noise fell by ${(-10 * Math.log10(remaining)).toFixed(1)} dB.`);
