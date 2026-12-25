// A short personal skill for clients that discover SKILL.md on disk. The full
// workflow library stays available on demand through MCP.
import { createHash } from "node:crypto";
import { constants, copyFile, lstat, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { LOCAL_TOOLS } from "./catalog.mjs";
import { compositionFor } from "./core/composition.mjs";
import { atomicWriteFile, writeOutputFile } from "./core/io.mjs";

const intro = `---
name: tooldrawer
description: Local offline media CLI. Use tooldrawer edit-video for filler words and pauses in video. Vertical video, captions, transcription, voiceovers, speakers, denoising, music removal, video moments, photo background removal to transparent PNG and upscaling.
---
--offline uses cached models. --json returns receipts. Verify output.
See \`tooldrawer schema <command>\`.

    tooldrawer speak "Hello" -o a.wav
    tooldrawer reframe-video a.mp4 -o tall.mp4
    tooldrawer add-captions tall.mp4 -o out.mp4
`;
// The new-tool scaffold adds one example here per command.
const examples = `    tooldrawer transcribe a.wav -o a.txt
    tooldrawer clean-audio a.wav -o clean.wav
    tooldrawer identify-speakers a.wav -o s.json
    tooldrawer remove-music a.mp4 -o v.mp4
    tooldrawer cutout a.jpg -o c.png
    tooldrawer upscale a.jpg -o u.png
    tooldrawer find-moments a.mp4 -q "scene"
    tooldrawer edit-video a.mp4 -o e.mp4
`;
const managed = text => text + "<!-- tooldrawer-install " + createHash("sha256").update(text).digest("hex") + " -->\n";

// Use the accepted files from the CLI instead of maintaining a second catalog.
// A recording tool can also read video, so check audio first.
function groupedCommands(tools) {
  const groups = { Audio: [], Images: [], Video: [], Text: [], Other: [] };
  for (const { cliName, composition } of tools) {
    const inputs = (composition ?? compositionFor(cliName))?.accepts ?? [];
    const group = inputs.includes(".wav") ? "Audio" : inputs.includes(".png") ? "Images"
      : inputs.includes(".mp4") ? "Video" : inputs.includes(".txt") ? "Text" : "Other";
    groups[group].push(cliName);
  }
  return Object.entries(groups).filter(([, names]) => names.length)
    .map(([label, names]) => `- ${label} — ${names.sort().join(" ")}\n`).join("");
}

// Measure the complete installed file, including the ownership marker. Keep
// the worked handoff in every form and never show a partial command list.
export function renderSkill(tools = LOCAL_TOOLS) {
  const full = managed(intro + examples);
  const rest = tools.filter(({ cliName }) => !intro.includes("    tooldrawer " + cliName + " "));
  if (Buffer.byteLength(full) < 1000 && rest.every(({ cliName }) => examples.includes("    tooldrawer " + cliName + " "))) return full;
  const grouped = managed(intro + "\n" + groupedCommands(rest));
  if (Buffer.byteLength(grouped) < 1000) return grouped;
  const terse = managed(intro + "\nOther commands\n" + rest.map(t => t.cliName).sort().join(" ") + "\n");
  if (Buffer.byteLength(terse) < 1000) return terse;
  return managed(intro + `
Run \`tooldrawer list --json --index\` for all commands and summaries.
For a specific task, add \`--query "speech to text" --limit 3\`.
Use the matching cliName with \`tooldrawer schema <cliName>\`.
`);
}
const content = renderSkill();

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
