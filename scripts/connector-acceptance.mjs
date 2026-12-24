import { inspectWav } from "./voice-wav.mjs";
import { randomInt } from "node:crypto";
import { HOSTED_MCP_URL, LIBRARY_PROMPT, firstRun } from "../src/connectors.js";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";

export const clients = { claude: "Claude", chatgpt: "ChatGPT", grokbot: "Grok Bot" };
export const surfaces = ["web", "mac", "windows", "iphone"];
// The mark on the address keeps a tester's calls out of the usage numbers.
export const AUDIT_MCP_URL = HOSTED_MCP_URL + "?td_probe=audit";
export const METHOD = "manual-v4";
// A result says nothing about these. The interview opens the library and the other two tools only.
export const NOT_TRIED = TOOLS_CATALOG.filter(t => t.status === "live" && !["voice", "transcribe"].includes(t.id)).map(t => t.name);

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
  record.voice = await panel('Ask ToolDrawer to read “' + phrase + '” aloud. Where did the player open?');
  if (["inline", "browser"].includes(record.voice)) {
    record.playback = await choose("Press Play. Did you hear the exact phrase including the number?");
    record.route = await choose("Where did Save deliver the WAV?", ["host", "browser", "unavailable", "unknown"]);
    if (["host", "browser"].includes(record.route)) {
      record.export = await choose("Reopen the saved WAV. Does it play the exact phrase and number?");
      if (record.export === "yes") {
        const path = (await ask("Local path to that synthetic WAV (blank for unverified) ")).trim();
        if (path) {
          const bytes = await readExport(path);
          const { checks, format, sha256 } = inspectWav(bytes);
          if (checks.header && checks.tool_format && checks.audible && checks.clipping)
            record.wav = { sha256: sha256.file, bytes: bytes.length, seconds: format.duration_s };
          else record.export = "no";
        }
      }
    }
  }
  record.transcribe = await panel(firstRun(client) + " Where did Transcribe open?");
  if (["inline", "browser"].includes(record.transcribe)) {
    const sample = await ask("Paste only the copied built-in sample transcript on one line, or leave blank to skip. ");
    const words = sample.toLowerCase().replace(/[^a-z]+/g, " ").trim();
    const expected = "my fellow americans ask not what your country can do for you ask what you can do for your country";
    record.sample = !sample.trim() ? "unknown" : words.replace(/^(and so |and |so )/, "") === expected ? "yes" : "no";
    record.private = await choose("Did the transcript stay out of chat before explicit sharing?");
    record.repeat = await choose("In a second chat, did Transcribe open inline and copy the sample again?");
  }
  return record;
}

export function outcome(r) {
  if (r.setup !== "yes") return ["failed", "blocked", "unavailable"].includes(r.setup) ? r.setup : "pending";
  if (["no", "unknown"].includes(r.isolated)) return "blocked";
  const panels = [r.library, r.voice, r.transcribe];
  const checks = [r.discovery, r.playback, r.export, r.sample, r.private, r.repeat];
  if (panels.includes("failed") || checks.includes("no")) return "failed";
  if (panels.includes("blocked")) return "blocked";
  if (panels.includes("browser") || r.route === "browser") return "fallback";
  if (r.route === "unavailable") return "blocked";
  if (r.isolated !== "yes" || !versionNumber(r.version) || r.route !== "host" || !/^[a-f0-9]{64}$/.test(r.wav?.sha256) ||
      !Number.isInteger(r.wav.bytes) || r.wav.bytes <= 44 || !Number.isFinite(r.wav.seconds) || r.wav.seconds <= 0)
    return "partial";
  return panels.every(p => p === "inline") && checks.every(c => c === "yes") ? "passed" : "partial";
}

export function latest(records, sha, client, surface) {
  return records.filter(r => r?.method === METHOD && r.sha === sha && r.client === client &&
    r.surface === surface && r.endpoint === AUDIT_MCP_URL && Date.parse(r.checkedAt) <= Date.now())
    .sort((a, b) => Date.parse(b.checkedAt) - Date.parse(a.checkedAt))[0];
}
