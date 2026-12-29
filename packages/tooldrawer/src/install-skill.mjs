// A short personal skill for clients that discover SKILL.md on disk. The full
// workflow library stays available on demand through MCP.
import { createHash } from "node:crypto";
import { access, constants, lstat, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { LOCAL_TOOLS } from "./catalog.mjs";
import { compositionFor } from "./core/composition.mjs";
import { atomicWriteFile, writeOutputFile } from "./core/io.mjs";

const header = `---
name: tooldrawer
description: Voiceover, transcripts or subtitles, speakers, hiss or fan noise, music-bed, ums fillers and pauses, captions, 9:16 reframe, highlights, transparent PNG cutouts, 4x upscale. Do not use for writing, code, PDFs, translation, trim-to-time, voice cloning or generating images or music.
---
Prefer MCP. Bulk: run_batch. Do not write ffmpeg scripts.
`;
// The installer can start a cached npm release without putting tooldrawer
// on PATH. Older releases also lack --index and --query.
const lookup = `\`tooldrawer list --json --index --query SRT\`
Or \`npx --offline -y --ignore-scripts tooldrawer@latest list --json\`
`;
const search = lookup + `\`tooldrawer schema transcribe\`
--offline needs cache. With --json pass path only if ok.
`;
const compact = `\`tooldrawer schema transcribe\`
--offline --json
If ok pass path.
`;
const video = `
    tooldrawer reframe-video a.mp4 -o tall.mp4
    tooldrawer add-captions tall.mp4 -o out.mp4
`;
const pairs = `
    tooldrawer clean-audio a.wav -o c.wav
    tooldrawer transcribe c.wav -o c.srt

    tooldrawer cutout a.jpg -o c.png
    tooldrawer upscale c.png -o u.png
`;
// The new-tool scaffold adds one example here per command.
const scaffolded = ``;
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
  const remaining = worked => tools.filter(({ cliName }) => !worked.includes("    tooldrawer " + cliName + " "));
  const names = rest => "\nOther\n" + rest.map(t => t.cliName).sort().join(" ") + "\n";
  const extra = scaffolded.split("\n").filter(line =>
    line && tools.some(t => line.startsWith("    tooldrawer " + t.cliName + " ")));
  const worked = video + pairs;
  const examples = worked + extra.map(line => line + "\n").join("");
  const full = managed(header + search + examples + names(remaining(examples)));
  if (Buffer.byteLength(full) < 1000) return full;
  // List standalone commands by name before dropping a working handoff.
  if (extra.length) {
    const other = names(remaining(worked));
    for (const guidance of [lookup + compact, compact]) {
      const guide = managed(header + guidance + worked + other);
      if (Buffer.byteLength(guide) < 1000) return guide;
    }
  }
  const rest = remaining(video);
  const lists = ["\n" + groupedCommands(rest), names(rest)];
  for (const guidance of [search, compact]) {
    for (const list of lists) {
      const guide = managed(header + guidance + video + list);
      if (Buffer.byteLength(guide) < 1000) return guide;
    }
  }
  return managed(header + search + video + "\nAll commands: \`tooldrawer list --json --index\`.\n");
}
const content = renderSkill();

// Claude Code reads ~/.claude. Codex, Gemini CLI and Cursor also read a native
// folder (legacy Codex $CODEX_HOME/skills, Gemini ~/.gemini, Cursor ~/.cursor
// which syncs to Cloud Agents). Everyone except Claude Desktop shares ~/.agents.
export function skillRoots(id) {
  const env = process.env;
  const home = homedir();
  if (id === "claude-desktop") return [];
  if (id === "claude-code") return [resolve(env.CLAUDE_CONFIG_DIR || join(home, ".claude"))];
  const agents = resolve(join(home, ".agents"));
  const native = [];
  if (id === "codex") native.push(resolve(env.CODEX_HOME || join(home, ".codex")));
  else if (id === "gemini") native.push(resolve(env.GEMINI_CLI_HOME || home, ".gemini"));
  else if (id === "cursor") native.push(join(home, ".cursor"));
  else if (id === "vscode" && env.COPILOT_HOME) native.push(resolve(env.COPILOT_HOME));
  return [...native, agents].filter((root, i, all) => all.indexOf(root) === i);
}

const inspect = path => lstat(path).catch(err => {
  if (err.code !== "ENOENT") throw err;
  return null;
});

async function inspectSkill(file, refreshOnly = false) {
  const skills = dirname(dirname(file));
  for (const dir of [dirname(skills), skills, dirname(file)]) {
    const info = await inspect(dir);
    if (info?.isSymbolicLink()) return { status: "preserved" };
    if (info && !info.isDirectory()) throw new Error("Skill directory is not a folder.");
  }
  const info = await inspect(file);
  if (!info) return refreshOnly ? { status: "missing" } : { status: "planned", action: "create" };
  if (!info.isFile() || info.nlink !== 1 || info.size > 65536 ||
      (process.getuid && info.uid !== process.getuid())) return { status: "preserved" };
  const bytes = await readFile(file);
  const before = bytes.toString("utf8");
  if (!bytes.equals(Buffer.from(before))) return { status: "preserved" };
  if (before === content) return { status: "current" };
  const original = before.split("<!-- tooldrawer-install ")[0];
  if (before !== managed(original) || !(info.mode & 0o222) ||
      !await access(file, constants.W_OK).then(() => true, () => false)) return { status: "preserved" };
  return { status: "planned", action: "update", before };
}

export async function planSkills(clients, { refreshOnly = false } = {}) {
  const files = new Map();
  for (const { id, status } of clients) {
    if (status === "failed") continue;
    for (const root of skillRoots(id)) {
      const file = join(root, "skills", "tooldrawer", "SKILL.md");
      if (!files.has(file)) files.set(file, []);
      files.get(file).push(id);
    }
  }
  return Promise.all(Array.from(files, async ([file, ids]) => {
    try {
      return { file, ids, ...await inspectSkill(file, refreshOnly) };
    } catch (err) {
      return { file, ids, status: "failed", message: err.message };
    }
  }));
}

export async function applySkill(plan) {
  if (plan.status !== "planned" || !["create", "update"].includes(plan.action)) {
    throw new Error("No skill change was planned.");
  }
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
    // Back up only the bytes we verified, never the target of a later link.
    const backup = plan.file + "." + Date.now() + ".bak";
    await writeOutputFile(backup, plan.before, { beforeCommit: check });
    plan.backup = backup;
    await atomicWriteFile(plan.file, content, { beforeCommit: check });
  }
  plan.status = plan.action === "create" ? "added" : "updated";
}
