#!/usr/bin/env node
// npm run dev:merge -- <branch>: merge a branch into dev in this checkout, then save the merged
// commit's scores to the durable store (scripts/loop/history.mjs saveMerged). For a pull request
// merged on GitHub, run `git fetch origin dev && npm run score:history -- save-merge origin/dev`.
// Exit 0 merged and saved; 1 merged but no scores to save (run npm run check at it); 2 not merged.
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gitRunner, saveMerged } from "./history.mjs";

export function devMerge(branch, { git = gitRunner(), merge = b => execFileSync("git", ["merge", "--no-edit", b], { stdio: "inherit" }),
  save = saveMerged, log = console.log } = {}) {
  if (!branch || branch.startsWith("-")) throw Error("Usage: npm run dev:merge -- <branch>");
  if (git("branch", "--show-current") !== "dev") throw Error("Merge into dev from a checkout of dev.");
  if (git("status", "--porcelain", "--untracked-files=no")) throw Error("Commit or set aside your changes before merging.");
  git("rev-parse", "--verify", "--quiet", branch + "^{commit}");
  merge(branch);
  const commit = git("rev-parse", "HEAD");
  const r = save(commit);
  log(r.ok
    ? `Merged ${branch} into dev at ${commit.slice(0, 7)}. Saved its scores (${r.source === "measured" ? "measured there" : "same tree as " + r.from.map(c => c.slice(0, 7)).join(", ")}): ${r.added} new.`
    : `Merged ${branch} into dev at ${commit.slice(0, 7)}, but no scores exist for it or a commit with the same tree. Run npm run check (in a heavy-job slot); it saves them.`);
  return r;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  try { process.exitCode = devMerge(process.argv[2]).ok ? 0 : 1; } catch (e) { console.error(e.message); process.exitCode = 2; }
}
