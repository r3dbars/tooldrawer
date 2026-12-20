// Build dist/tooldrawer-claude-review.zip for the Claude directory portal.
// Screenshots come from scripts/capture-claude-review.mjs into dist/claude-review/
// (never committed).
// The prompts list is tracked in plugin/claude-review/prompts.md, and every
// screenshot must show a tool in the focused edition (src/edition.js).
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import { directoryIds } from "../src/edition.js";

const dir = "dist/claude-review";
const prompts = readFileSync("plugin/claude-review/prompts.md", "utf8");
const shots = [...prompts.matchAll(/^- ([a-z-]+)\.png — (.+)$/gm)].map(([, id, prompt]) => ({ id, prompt }));
assert(shots.length >= 3 && shots.length <= 5, "The portal takes 3 to 5 screenshots");
for (const { id, prompt } of shots) {
  assert(directoryIds.includes(id), `${id}.png shows a tool outside the Claude edition`);
  assert(prompt.trim().length > 0, `${id}.png needs a prompt`);
  const file = `${dir}/${id}.png`;
  assert(existsSync(file), `Capture ${file} first`);
  const head = readFileSync(file).subarray(0, 24);
  assert.equal(head.toString("latin1", 1, 4), "PNG", `${file} must be a PNG`);
  assert(head.readUInt32BE(16) >= 1000, `${file} must be at least 1000 px wide`);
}

copyFileSync("plugin/claude-review/prompts.md", `${dir}/prompts.md`);
copyFileSync("plugin/assets/tooldrawer.png", `${dir}/tooldrawer.png`);
const archive = resolve("dist/tooldrawer-claude-review.zip");
const files = [...shots.map(({ id }) => id + ".png"), "tooldrawer.png", "prompts.md"];
rmSync(archive, { force: true });
execFileSync("zip", ["-Xq", archive, ...files], { cwd: dir });
execFileSync("unzip", ["-t", archive], { stdio: "inherit" });
const listed = execFileSync("unzip", ["-Z1", archive], { encoding: "utf8" }).trim().split("\n").sort();
assert.deepEqual(listed, [...files].sort());
