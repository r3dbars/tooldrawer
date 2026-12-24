import { inspectWav, parseWav } from "./voice-wav.mjs";
import { createHash, randomInt } from "node:crypto";
import { HOSTED_MCP_URL, LIBRARY_PROMPT, firstRun } from "../src/connectors.js";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";

export const clients = { claude: "Claude", chatgpt: "ChatGPT", grokbot: "Grok Bot" };
export const surfaces = ["web", "mac", "windows", "iphone"];
// The mark on the address keeps a tester's calls out of the usage numbers.
export const AUDIT_MCP_URL = HOSTED_MCP_URL + "?td_probe=audit";
export const METHOD = "manual-v5";
export const live = TOOLS_CATALOG.filter(t => t.status === "live");

// Each observation is scoped to one tool, including tools with the same file format.
export const tasks = {
  voice: ["WAV", "Press Play. Did you hear the exact phrase and number?", "plays the same phrase and number"],
  transcribe: ["TXT", "Does the sample transcript follow the recording?", "contains the complete copied transcript"],
  cutout: ["PNG", "Is the subject intact against light and dark backgrounds?", "has transparent space around the subject"],
  "clean-audio": ["WAV", "Compare noisy speech with Cleaned. Is noise lower with clear speech?", "plays the cleaned take through the last word"],
  upscale: ["PNG", "Enlarge a small image. Is detail sharper without tile seams?", "has the chosen larger dimensions and detail"],
  "edit-video": ["video", "Remove a filler and shorten a pause. Does playback skip both cuts?", "plays both cuts in sync through the end"],
  "add-captions": ["video", "Correct a caption and change style. Does the preview show both?", "shows both changes and the last caption in sync"],
  "reframe-video": ["video", "Reframe a wide clip. Does the crop follow the moving subject?", "is vertical 9:16 with the subject visible throughout"],
  "find-moments": ["PNG", "Search for a known scene. Does the selected timestamp seek to it?", "shows that scene from Save frame"],
  "identify-speakers": ["JSON", "Check a two-person recording. Do speaker changes match playback?", "has both speaker labels and matching turn times"],
  "remove-music": ["WAV", "Compare Original and Voice on mixed speech. Is the backing quieter?", "plays the voice stem with speech intact, not the original or music"],
};

const transcript = text => text.toLowerCase().replace(/[^a-z]+/g, " ").trim().replace(/^(and so |and |so )/, "");
const expected = "my fellow americans ask not what your country can do for you ask what you can do for your country";

export function inspectExport(id, bytes) {
  const [format] = tasks[id];
  let seconds;
  if (format === "WAV") {
    const wav = parseWav(bytes);
    if (wav.problems.length || !(wav.duration_s > 0) || wav.fmt.channels !== (id === "remove-music" ? 2 : 1)) return;
    seconds = wav.duration_s;
    if (id !== "remove-music") {
      const { checks } = inspectWav(bytes);
      if (!checks.tool_format || !checks.audible || !checks.clipping) return;
    }
  } else if (format === "TXT") {
    if (transcript(bytes.toString()) !== expected) return;
  } else if (format === "JSON") {
    let data;
    try { data = JSON.parse(bytes.toString()); } catch { return; }
    if (data?.speakerCount !== 2 || !Array.isArray(data.turns) ||
        !data.turns.every(t => t?.speakerId && Number.isFinite(t.start) && t.start >= 0 && Number.isFinite(t.end) && t.end > t.start) ||
        new Set(data.turns.map(t => t.speakerId)).size !== 2) return;
  } else if (format === "PNG") {
    if (bytes.length < 45 || bytes.toString("hex", 0, 8) !== "89504e470d0a1a0a" ||
        bytes.toString("latin1", 12, 16) !== "IHDR" || bytes.subarray(-8, -4).toString("latin1") !== "IEND") return;
  } else if (bytes.length < 32 || (bytes.toString("latin1", 4, 8) !== "ftyp" &&
      bytes.toString("hex", 0, 4) !== "1a45dfa3")) return;
  return { id, format, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), seconds };
}

export function target(client, surface) {
  if (!Object.hasOwn(clients, client) || !surfaces.includes(surface))
    throw Error("Choose claude, chatgpt or grokbot and web, mac, windows or iphone.");
  return { client, surface };
}

const versionNumber = value => typeof value === "string" && /^\d+(\.\d+){0,5}$/.test(value) && value.length <= 32;

export async function interview(client, surface, ask, readExport) {
  const record = target(client, surface);
  const choose = async (question, options = ["yes", "no", "unknown"]) => {
    for (;;) {
      const answer = (await ask(question + " [" + options.join("/") + "] ")).trim().toLowerCase();
      if (options.includes(answer)) return answer;
    }
  };
  const panel = question => choose(question, ["inline", "browser", "failed", "blocked", "unknown"]);
  record.setup = await choose(`Use a fresh authorized ${clients[client]} connection on ${surface}. Is ${AUDIT_MCP_URL} connected?`,
    ["yes", "failed", "blocked", "unavailable"]);
  if (record.setup !== "yes") return record;
  record.isolated = await choose("Are MCP calls, panel reports and browser handoffs isolated from usage analytics?");
  if (record.isolated !== "yes") return record;
  const version = (await ask("Client or browser version number (blank if unknown) ")).trim();
  record.version = versionNumber(version) ? version : "unknown";
  record.discovery = await choose('In a fresh chat ask “Can you read a draft aloud?” Did it call ToolDrawer without naming it?');
  record.library = await panel(LIBRARY_PROMPT + " Where did the searchable drawer open?");
  const words = ["river", "garden", "kite", "train", "forest", "castle"];
  const phrase = "The " + words[randomInt(words.length)] + " is number " + randomInt(10, 99) + ".";
  record.phrase = phrase; // Generated here, never supplied by the tester.
  record.tools = {};
  for (const { id, name } of live) {
    const [format, success, saved] = tasks[id];
    const prompt = id === "voice" ? 'Ask ToolDrawer to read “' + phrase + '” aloud.' :
      id === "transcribe" ? firstRun(client) : "Ask ToolDrawer to open " + name + ". Use a short synthetic example.";
    const row = record.tools[id] = { panel: await panel(prompt + " Where did it open?") };
    if (!["inline", "browser"].includes(row.panel)) continue;
    row.result = await choose(success);
    if (row.result !== "yes") continue;
    if (id === "transcribe") {
      const sample = await ask("Paste only the copied built-in sample transcript on one line, or leave blank to skip. ");
      record.sample = !sample.trim() ? "unknown" : transcript(sample) === expected ? "yes" : "no";
      record.private = await choose("Did the transcript stay out of chat before explicit sharing?");
    }
    row.route = await choose("Where did Save deliver the " + format + "?", ["host", "browser", "unavailable", "unknown", "failed"]);
    if (["host", "browser"].includes(row.route)) {
      row.reopened = await choose("Reopen the saved " + format + ". Confirm it " + saved + "?");
      if (row.reopened === "yes") {
        const path = (await ask("Local path to this test export (blank for unverified) ")).trim();
        if (path) {
          const bytes = await readExport(path);
          if (bytes) {
            row.file = inspectExport(id, bytes);
            row.fileCheck = row.file ? "valid" : "invalid";
          } else row.fileCheck = "unreadable";
        }
      }
    }
    row.recovery = await choose(id === "voice"
      ? "Clear the script. Is empty playback prevented and can you play the phrase again after restoring it?"
      : "Try an unreadable " + name + " input. Is it rejected without false success and can you retry with valid input?");
    if (id === "transcribe")
      record.repeat = await choose("In a second chat, did Transcribe open inline and copy the sample again?");
  }
  return record;
}

export function toolOutcome(r, id) {
  const row = r.tools?.[id];
  if (!row) return "pending";
  const checks = [row.result, row.reopened, row.recovery];
  if (id === "transcribe") checks.push(r.sample, r.private, r.repeat);
  if (row.fileCheck === "invalid" || row.panel === "failed" || row.route === "failed" || checks.includes("no")) return "failed";
  if (row.panel === "blocked" || row.route === "unavailable") return "blocked";
  if (row.panel === "browser" || row.route === "browser") return "fallback";
  const file = row.file;
  if (row.panel !== "inline" || row.route !== "host" || !checks.every(c => c === "yes") ||
      row.fileCheck !== "valid" || file?.id !== id || file.format !== tasks[id][0] || typeof file.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(file.sha256) || !Number.isSafeInteger(file.bytes) || file.bytes <= 44 ||
      (file.format === "WAV" && (!Number.isFinite(file.seconds) || file.seconds <= 0)) ||
      (id === "voice" && !/^The (river|garden|kite|train|forest|castle) is number [1-9][0-9]\.$/.test(r.phrase))) return "partial";
  if (live.some(t => t.id !== id && r.tools[t.id]?.file?.sha256 === file.sha256)) return "partial";
  return "passed";
}

export function outcome(r) {
  if (r.setup !== "yes") return ["failed", "blocked", "unavailable"].includes(r.setup) ? r.setup : "pending";
  if (["no", "unknown"].includes(r.isolated)) return "blocked";
  const states = live.map(({ id }) => toolOutcome(r, id));
  if (r.discovery === "no" || r.library === "failed" || states.includes("failed")) return "failed";
  if (r.library === "blocked" || states.includes("blocked")) return "blocked";
  if (r.library === "browser" || states.includes("fallback")) return "fallback";
  if (r.isolated !== "yes" || !versionNumber(r.version) || r.discovery !== "yes" || r.library !== "inline" ||
      !states.every(s => s === "passed")) return "partial";
  return "passed";
}

export function latest(records, sha, client, surface) {
  return records.filter(r => r?.method === METHOD && r.sha === sha && r.client === client &&
    r.surface === surface && r.endpoint === AUDIT_MCP_URL &&
    typeof r.checkedAt === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(r.checkedAt) &&
    Date.parse(r.checkedAt) <= Date.now())
    .sort((a, b) => Date.parse(b.checkedAt) - Date.parse(a.checkedAt))[0];
}
