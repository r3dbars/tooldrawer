// A short personal skill for clients that discover SKILL.md on disk. The full
// workflow library stays available on demand through MCP.
import { createHash } from "node:crypto";
import { constants, copyFile, lstat, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { atomicWriteFile, writeOutputFile } from "./core/io.mjs";

const body = `---
name: tooldrawer
description: Local offline media CLI. Use tooldrawer edit-video to remove um/uh filler words and shorten silent pauses with synced audio and video. Also use for vertical video, captions, WAV transcription, text to speech, voiceovers, denoising, photo background removal to transparent PNG and upscaling.
---
Use the installed CLI. Add --offline for cached models, --json for receipts. Verify the result.

    tooldrawer speak "Hello" -o out.wav   # mono 24 kHz PCM
    tooldrawer transcribe in.wav -o in.txt
    tooldrawer clean-audio in.wav -o clean.wav
    tooldrawer cutout in.jpg -o cut.png   # keep original pixels
    tooldrawer upscale in.jpg -o big.png
    tooldrawer edit-video in.mp4 -o cut.mp4   # cuts audio and video together
    tooldrawer reframe-video in.mp4 --size 720 -o tall.mp4   # 720x1280
    tooldrawer add-captions tall.mp4 -o out.mp4   # gold word highlights
`;
const managed = text => text + "<!-- tooldrawer-install " + createHash("sha256").update(text).digest("hex") + " -->\n";
const content = managed(body);

function skillRoot(id) {
  const env = process.env;
  if (id === "claude-desktop") return null;
  if (id === "claude-code") return resolve(env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"));
  if (id === "gemini" && env.GEMINI_CLI_HOME) return resolve(env.GEMINI_CLI_HOME, ".gemini");
  if (id === "vscode" && env.COPILOT_HOME) return resolve(env.COPILOT_HOME);
  return join(homedir(), ".agents");
}

const inspect = path => lstat(path).catch(err => {
  if (err.code !== "ENOENT") throw err;
  return null;
});

async function inspectSkill(file) {
  for (const dir of [dirname(dirname(file)), dirname(file)]) {
    const info = await inspect(dir);
    if (info && !info.isDirectory()) throw new Error("Skill directory is a link or not a folder.");
  }
  const info = await inspect(file);
  if (!info) return { status: "planned", action: "create" };
  if (!info.isFile() || info.size > 65536) return { status: "preserved" };
  const before = await readFile(file, "utf8");
  if (before === content) return { status: "current" };
  const original = before.split("<!-- tooldrawer-install ")[0];
  if (before !== managed(original) || !(info.mode & 0o222)) return { status: "preserved" };
  return { status: "planned", action: "update", before };
}

export async function planSkills(clients) {
  const files = new Map();
  for (const { id, status } of clients) {
    const root = skillRoot(id);
    if (!root || status === "failed") continue;
    const file = join(root, "skills", "tooldrawer", "SKILL.md");
    if (!files.has(file)) files.set(file, []);
    files.get(file).push(id);
  }
  return Promise.all(Array.from(files, async ([file, ids]) => {
    try {
      return { file, ids, ...await inspectSkill(file) };
    } catch (err) {
      return { file, ids, status: "failed", message: err.message };
    }
  }));
}

export async function applySkill(plan) {
  const check = async () => {
    const now = await inspectSkill(plan.file);
    if (now.action !== plan.action || now.before !== plan.before) {
      throw new Error("The skill changed during setup. Run install again.");
    }
  };
  await check();
  if (plan.action === "create") {
    await writeOutputFile(plan.file, content, { beforeCommit: check });
  } else {
    plan.backup = plan.file + "." + Date.now() + ".bak";
    await copyFile(plan.file, plan.backup, constants.COPYFILE_EXCL);
    await atomicWriteFile(plan.file, content, { beforeCommit: check });
  }
  plan.status = "added";
}
