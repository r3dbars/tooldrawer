import { readdir, realpath, stat } from "node:fs/promises";
import { basename, extname, join, parse } from "node:path";
import { LOCAL_TOOLS } from "../catalog.mjs";
import { resolveVoice } from "../tools/voices.mjs";
import { compositionFor, defaultRemoveMusicOutputExt } from "./composition.mjs";
import { inputError } from "./errors.mjs";
import { assertOutputFolder, localPath, sha256 } from "./io.mjs";

const ANY_TOOL = `Use any of: ${LOCAL_TOOLS.map((tool) => tool.cliName).join(", ")}.`;
const TRANSCRIPT_TYPES = new Map([["text", ".txt"], ["txt", ".txt"], ["srt", ".srt"], ["vtt", ".vtt"], ["json", ".json"]]);
const SPEAKER_TYPES = new Map([["json", ".json"], ["srt", ".srt"], ["vtt", ".vtt"], ["txt", ".txt"], ["text", ".txt"]]);
function removeMusicExt(inputExt) {
  return defaultRemoveMusicOutputExt(inputExt);
}

function stepOutputExt(step, inputExt) {
  return step.tool === "remove-music" ? removeMusicExt(inputExt) : step.ext;
}

// What can be set for a whole batch. A setting applies to every step of its tool, and its
// label joins the file name, so a result made with another setting is never reused.
const SETTINGS = {
  voice: { tool: "speak", label: (voice) => voice },
  width: { tool: "upscale", label: (width) => width },
  keepPauses: { tool: "edit-video", label: () => "keep-pauses" },
  solidBackground: { tool: "cutout", label: () => "solid" },
};

const isText = (value) => typeof value === "string" && value.trim() !== "";
const statOrNull = (path) => stat(path).catch(() => null);
const fileId = (info) => `${info.dev}:${info.ino}`;
const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const shortHash = (text) => sha256(text).slice(0, 12);
const acceptsExt = (accepts, ext) => accepts.includes("*") || accepts.includes(ext);
const formatAccepts = (accepts) => (accepts.includes("*") ? "any regular file" : accepts.join(", "));

// Keep the starting extension through every handoff. A WAV and an MP4 can
// both go through remove-music, but only one can then go to reframe-video.
export function planChain(steps, format, settings = {}) {
  if (!Array.isArray(steps) || !steps.length) {
    throw inputError("steps must be a list of tool names.", ANY_TOOL);
  }
  for (const tool of steps) {
    if (!compositionFor(tool)) throw inputError(`Unknown step: ${String(tool)}`, ANY_TOOL);
  }
  if (format !== undefined) {
    const lastTool = steps.at(-1);
    if (lastTool === "transcribe" && typeof format === "string" && format.trim().toLowerCase() === "txt") {
      format = "text";
    }
    if (lastTool === "transcribe") {
      if (!TRANSCRIPT_TYPES.has(format)) {
        throw inputError(`Unknown transcript format: ${String(format)}`, "Use text, srt, vtt or json.");
      }
    } else if (lastTool === "identify-speakers") {
      if (!SPEAKER_TYPES.has(format)) {
        throw inputError(`Unknown speaker format: ${String(format)}`, "Use json, srt, vtt or txt.");
      }
    } else {
      throw inputError(
        "format needs transcribe or identify-speakers as the last step.",
        "Remove format, or end the steps with transcribe or identify-speakers.",
      );
    }
  }

  const given = Object.entries(settings).filter(([, value]) => value !== undefined);
  for (const [name] of given) {
    if (!Object.hasOwn(SETTINGS, name)) throw inputError(`Unknown setting: ${name}`, `Use any of: ${Object.keys(SETTINGS).join(", ")}.`);
    if (!steps.includes(SETTINGS[name].tool)) throw inputError(`${name} needs a ${SETTINGS[name].tool} step.`);
  }
  const { voice, width } = settings;
  if (width !== undefined && (!Number.isInteger(width) || width < 1 || width > 4096)) throw inputError("width must be an integer from 1 to 4096.");
  if (voice !== undefined && !isText(voice)) throw inputError("Choose a voice by name.");
  // Resolve voices before naming files so aliases share a checkpoint and raw input never enters a path.
  const chosen = given.filter(([, value]) => value !== false)
    .map(([name, value]) => [name, name === "voice" ? resolveVoice(value) : value]);
  const chain = steps.map((tool, i) => {
    const own = chosen.filter(([name]) => SETTINGS[name].tool === tool);
    const label = [tool, ...own.map(([name, value]) => SETTINGS[name].label(value))].join("-");
    const isLast = i === steps.length - 1;
    if (tool === "transcribe") {
      // Earlier transcripts stay plain text so speak can read them.
      const saved = isLast ? (format ?? "text") : "text";
      return { tool, ...Object.fromEntries(own), label, ext: TRANSCRIPT_TYPES.get(saved), format: saved };
    }
    if (tool === "identify-speakers") {
      const saved = isLast && format !== undefined ? (format === "text" ? "txt" : format) : null;
      return {
        tool,
        ...Object.fromEntries(own),
        label,
        ext: saved ? SPEAKER_TYPES.get(saved) : compositionFor(tool).produces[0],
        ...(saved && { format: saved }),
      };
    }
    return { tool, ...Object.fromEntries(own), label, ext: compositionFor(tool).produces[0] };
  });
  let possible = compositionFor(chain[0].tool).accepts.map(ext => [ext, ext]);
  for (let i = 0; i + 1 < chain.length; i += 1) {
    const { accepts } = compositionFor(chain[i + 1].tool);
    const produced = possible.map(([start, ext]) => [start, stepOutputExt(chain[i], ext)]);
    possible = produced.filter(([, ext]) => acceptsExt(accepts, ext));
    if (!possible.length) {
      throw inputError(
        `${chain[i + 1].tool} cannot open the ${produced[0][1]} file from ${chain[i].tool}.`,
        `${chain[i + 1].tool} opens ${formatAccepts(accepts)}. Change the order of the steps.`,
      );
    }
  }
  return { chain, accepts: possible.map(([start]) => start) };
}

async function listFolder(folder, accepts, omitted) {
  let entries;
  try {
    entries = await readdir(folder, { withFileTypes: true });
  } catch {
    throw inputError(`Cannot read this folder: ${folder}`, "Check folder permissions and try again.", { path: folder });
  }
  const names = [];
  for (const entry of entries) {
    // Dotfiles include macOS sidecars and unfinished downloads.
    if (entry.name.startsWith(".")) continue;
    if (entry.isDirectory()) { omitted.folders++; continue; }
    if (!acceptsExt(accepts, extname(entry.name).toLowerCase())) { omitted.files++; continue; }
    // Keep a broken link, so its run reports a failure instead of losing the file.
    const info = entry.isSymbolicLink() ? await statOrNull(join(folder, entry.name)) : entry;
    if (!info || info.isFile()) names.push(entry.name);
    else if (info.isDirectory()) omitted.folders++;
    else omitted.files++;
  }
  if (!names.length) {
    throw inputError(`No supported files in this folder: ${folder}`, `The first step opens ${formatAccepts(accepts)}.`, { path: folder });
  }
  return names.sort(byName).map((name) => join(folder, name));
}

function rememberInput(found, real, inputPath, issue) {
  // Keep the first spelling of a path so a later alias does not hide a problem.
  if (!found.has(real)) found.set(real, { inputPath, ...(issue && { issue }) });
}

async function collectInputs(inputs, accepts, outputInfo, omitted) {
  if (!Array.isArray(inputs) || !inputs.length || !inputs.every(isText)) {
    throw inputError("inputs must be a list of file or folder paths.", "Pass at least one path.");
  }
  const found = new Map(), scanned = new Set();
  for (const input of inputs) {
    const path = localPath(input);
    let info;
    try {
      info = await stat(path);
    } catch (err) {
      // A missing or unreadable file is this item's failure. The rest still run.
      const missing = err?.code === "ENOENT" || err?.code === "ENOTDIR";
      rememberInput(found, path, path, missing ? "missing_input" : "unreadable_input");
      continue;
    }
    if (info.isDirectory()) {
      const id = fileId(info);
      if (outputInfo && id === fileId(outputInfo)) {
        throw inputError(
          `The output folder is also an input folder: ${path}`,
          "Choose a separate output folder, so a second run does not pick up its own results.",
          { path },
        );
      }
      // A second spelling of a folder must not multiply its exclusions.
      if (scanned.has(id)) continue;
      scanned.add(id);
      for (const item of await listFolder(path, accepts, omitted)) {
        rememberInput(found, await realpath(item).catch(() => item), item);
      }
      continue;
    }
    if (!info.isFile()) {
      rememberInput(found, path, path, "unsupported_type");
      continue;
    }
    if (!acceptsExt(accepts, extname(path).toLowerCase())) {
      rememberInput(found, path, path, "unsupported_type");
      continue;
    }
    // A file named twice, or listed beside its folder, runs once.
    rememberInput(found, await realpath(path).catch(() => path), path);
  }
  return found;
}

// Names depend only on the input's real path and the steps so far. Adding files or
// retrying one never renames another, and a different recipe never reuses a result.
function outputName(real, tools, ext) {
  const rawStem = parse(real).name.replace(/^\.+/, "") || "file";
  const stem = Buffer.from(rawStem).subarray(0, 80).toString().replace(/\uFFFD+$/, "");
  const recipe = tools.join(".");
  // Leave room for the temporary suffix that atomic writes add to a file name.
  const label = recipe.length <= 90 ? recipe : `${shortHash(recipe)}.${tools.at(-1)}`;
  return `${stem}-${shortHash(real)}.${label}${ext}`;
}

/**
 * Plan one chain of tools over many files. Reads the file system, writes nothing.
 * Outputs that already exist stay in the plan, so a runner can resume.
 * Returns [{ inputPath, steps: [{ tool, outputPath, format?, …its settings }] }] with
 * absolute paths. Each step after the first reads the outputPath of the step before it.
 */
export async function planBatch({ inputs, steps, outputDir, format, ...settings } = {}, omitted = { files: 0, folders: 0 }, previous = {}, queued) {
  const { chain, accepts } = planChain(steps, format, settings);
  const labels = chain.map((step) => step.label);
  if (!isText(outputDir)) throw inputError("outputDir must be a folder path.", "Pass the folder to save results in.");
  const folder = localPath(outputDir);
  await assertOutputFolder(folder);

  const found = await collectInputs(inputs, accepts, await statOrNull(folder), omitted);
  const plan = [...found].map(([real, { inputPath, issue }]) => {
    let prevExt = extname(inputPath).toLowerCase();
    return {
      inputPath,
      ...(issue && { issue }),
      steps: chain.map(({ ext: defaultExt, label, ...step }, i) => {
        const ext = step.tool === "remove-music" ? removeMusicExt(prevExt) : defaultExt;
        prevExt = ext;
        let filename = outputName(real, labels.slice(0, i + 1), ext);
        // Players pair plain subtitles with the media basename. Speaker captions
        // keep their tool label unless an older batch already owns the paired
        // name. Resume either spelling without accepting paths from a manifest.
        if (i > 0 && (ext === ".srt" || ext === ".vtt") && !Object.hasOwn(previous, filename)) {
          const paired = outputName(real, labels.slice(0, i), ext);
          const owner = Object.hasOwn(previous, paired) ? previous[paired]?.tool : "transcribe";
          if (owner === step.tool) filename = paired;
        }
        return { ...step, outputPath: join(folder, filename) };
      }),
    };
  });

  // Compare by device and inode, so symlinks and hard links count.
  const sources = new Set();
  for (const [real, { inputPath, issue }] of found) {
    // Snapshot the file behind the name used for this result. The supplied
    // path may point elsewhere by the time its turn comes.
    const info = await stat(real, { bigint: true }).catch(() => null);
    if (info) sources.add(fileId(info));
    if (!issue && info) queued?.set(inputPath, info);
  }
  for (const { outputPath } of plan.flatMap((item) => item.steps)) {
    const info = await stat(outputPath, { bigint: true }).catch(() => null);
    if (info?.isDirectory()) {
      throw inputError(`Output path is a directory: ${outputPath}`, "Move that folder or choose another output folder.", { path: outputPath });
    }
    if (info && sources.has(fileId(info))) {
      throw inputError(`An output would replace an input: ${basename(outputPath)}`, "Choose another output folder.", { path: outputPath });
    }
  }
  return plan;
}
