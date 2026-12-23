// Node 24. Use a new folder each time so the originals stay intact.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { strict as assert } from "node:assert";

const [job, folder, file] = process.argv.slice(2);
const recipes = {
  narration() {
    run("speak", "The lighthouse opens at noon.", "-o", "intro.wav");
    wav("intro.wav");
    run("transcribe", "intro.wav", "--format", "text", "-o", "check.txt");
    assert.match(read("check.txt").toString(), /noon/i);
  },
  cleanup() {
    run("clean-audio", source, "-o", "clean.wav");
    wav("clean.wav");
  },
  captions() {
    run("transcribe", source, "--format", "srt", "-o", "captions.srt");
    assert.match(read("captions.srt").toString(), /\d\d:\d\d:\d\d,\d{3} --> .*\n\S/);
  },
  product() {
    run("cutout", source, "--bg", "transparent", "-o", "cutout.png");
    run("upscale", "cutout.png", "-o", "large.png");
    const before = png("cutout.png"), after = png("large.png");
    assert.deepEqual(after, before.map(n => 3 * n));
  },
  podcast() {
    recipes.cleanup();
    run("transcribe", "clean.wav", "--format", "text", "-o", "interview.txt");
    assert.ok(read("interview.txt").toString().trim());
    recipes.narration();
  },
};
if (!folder || !Object.hasOwn(recipes, job)) throw Error("Usage: node run.mjs <narration|cleanup|captions|product|podcast> NEW_FOLDER [INPUT]");
const source = file && resolve(file);
if (job !== "narration" && (!source || !statSync(source).isFile())) throw Error("Choose an input file.");
mkdirSync(folder);
function run(...args) {
  execFileSync("npx", ["-y", "--package=tooldrawer@latest", "tooldrawer", ...args], { cwd: folder, stdio: "inherit" });
}
function read(name) { return readFileSync(resolve(folder, name)); }
function wav(name) {
  const data = read(name);
  assert.equal(data.toString("ascii", 8, 12), "WAVE");
  assert.ok(data.length > 44);
}
function png(name) {
  const data = read(name);
  assert.equal(data.toString("ascii", 1, 4), "PNG");
  assert.equal(data[25], 6, "expected RGBA");
  return [data.readUInt32BE(16), data.readUInt32BE(20)];
}
recipes[job]();
console.log("Open the results in", resolve(folder));
