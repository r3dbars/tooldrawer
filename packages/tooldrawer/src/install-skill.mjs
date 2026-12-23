// A short personal skill for clients that discover SKILL.md on disk. The full
// workflow library stays available on demand through MCP.
import { createHash } from "node:crypto";
import { constants, copyFile, lstat, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { atomicWriteFile, writeOutputFile } from "./core/io.mjs";
import skills from "./skills.generated.json" with { type: "json" };

const quickStart = skills.find(s => s.name === "tooldrawer").text
  .split("## Installed CLI quick start\n")[1].split("\n## ")[0].trim();
const body = `---
name: tooldrawer
description: Use ToolDrawer for local English speech, transcription, audio cleanup, background removal, image upscaling, video filler cuts, vertical reframing and captions.
---

Use the connected tooldrawer-local tools when available. MCP names use underscores instead of CLI hyphens. Check the available tools before assuming support. Use run_batch for folders. Save a new file, verify the result and return its path.

If the CLI is installed, use these commands.

${quickStart}

- \`tooldrawer clean-audio memo.wav -o clean.wav\` reduces noise.
- \`tooldrawer cutout photo.jpg -o subject.png\` removes the background.
- \`tooldrawer upscale photo.jpg -o large.png\` enlarges a photo.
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
