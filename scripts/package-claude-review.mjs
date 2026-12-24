// Build dist/tooldrawer-claude-review.zip for the Claude directory portal.
// Screenshots come from scripts/capture-claude-review.mjs into dist/claude-review/
// (never committed).
// plugin/claude-review/prompts.md tracks a prompt for every tool in the focused
// edition (src/edition.js). The portal takes 3 to 5 screenshots, so name the tools
// to include, or name none for the default five:
//
//   npm run package:claude-review -- [tool ...]
//
// The ZIP holds only the chosen PNGs and their prompts.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import { directoryIds } from "../src/edition.js";
import { guardArgs } from "./args.mjs";

guardArgs("package:claude-review", import.meta);
const DEFAULT_SHOTS = ["voice", "transcribe", "clean-audio", "cutout", "edit-video"];
const dir = "dist/claude-review";
const prompts = readFileSync("plugin/claude-review/prompts.md", "utf8");
const available = [...prompts.matchAll(/^- ([a-z-]+)\.png — (.+)$/gm)].map(([, id, prompt]) => ({ id, prompt }));
const named = process.argv.slice(2);
const chosen = named.length ? named : DEFAULT_SHOTS;
for (const id of chosen)
  assert(available.some(shot => shot.id === id), `${id} is not in prompts.md. Choose from ${available.map(shot => shot.id).join(", ")}`);
assert.equal(new Set(chosen).size, chosen.length, "Name each tool once");
assert(chosen.length >= 3 && chosen.length <= 5, "The portal takes 3 to 5 screenshots");
const shots = available.filter(({ id }) => chosen.includes(id));
for (const { id, prompt } of shots) {
  assert(directoryIds.includes(id), `${id}.png shows a tool outside the Claude edition`);
  assert(prompt.trim().length > 0, `${id}.png needs a prompt`);
  const file = `${dir}/${id}.png`;
  assert(existsSync(file), `Capture ${file} first`);
  const head = readFileSync(file).subarray(0, 24);
  assert.equal(head.toString("latin1", 1, 4), "PNG", `${file} must be a PNG`);
  assert(head.readUInt32BE(16) >= 1000, `${file} must be at least 1000 px wide`);
}

const packaged = prompts.split("\n").filter(line => {
  const id = line.match(/^- ([a-z-]+)\.png — /)?.[1];
  return !id || chosen.includes(id);
}).join("\n");
writeFileSync(`${dir}/prompts.md`, packaged);
copyFileSync("plugin/assets/tooldrawer.png", `${dir}/tooldrawer.png`);
const archive = resolve("dist/tooldrawer-claude-review.zip");
const files = [...shots.map(({ id }) => id + ".png"), "tooldrawer.png", "prompts.md"];
rmSync(archive, { force: true });
execFileSync("zip", ["-Xq", archive, ...files], { cwd: dir });
execFileSync("unzip", ["-t", archive], { stdio: "inherit" });
const listed = execFileSync("unzip", ["-Z1", archive], { encoding: "utf8" }).trim().split("\n").sort();
assert.deepEqual(listed, [...files].sort());
