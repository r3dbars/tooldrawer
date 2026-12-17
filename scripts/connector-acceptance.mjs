import { randomInt } from "node:crypto";
import { HOSTED_MCP_URL, LIBRARY_PROMPT, firstRun } from "../src/connectors.js";

export const clients = { claude: "Claude", chatgpt: "ChatGPT", grokbot: "Grok Bot" };
export const surfaces = ["web", "mac", "windows", "iphone"];

export function target(client, surface) {
  if (!Object.hasOwn(clients, client) || !surfaces.includes(surface))
    throw Error("Choose claude, chatgpt or grokbot and web, mac, windows or iphone.");
  return { client, surface };
}

export async function interview(client, surface, ask) {
  const record = target(client, surface);
  const choose = async (question, options = ["yes", "no", "unknown"]) => {
    for (;;) {
      const answer = (await ask(question + " [" + options.join("/") + "] ")).trim().toLowerCase();
      if (options.includes(answer)) return answer;
    }
  };
  const panel = question => choose(question, ["inline", "browser", "failed", "blocked", "unknown"]);
  record.setup = await choose(`Use a fresh authorized ${clients[client]} connection on ${surface}. Is ${HOSTED_MCP_URL} connected?`,
    ["yes", "failed", "blocked", "unavailable"]);
  if (record.setup !== "yes") return record;
  const version = (await ask("Client or browser version number (blank if unknown) ")).trim();
  record.version = /^\d+(\.\d+){0,5}$/.test(version) && version.length <= 32 ? version : "unknown";
  record.discovery = await choose('In a fresh chat ask “Can you read a draft aloud?” Did it call ToolDrawer without naming it?');
  record.library = await panel(LIBRARY_PROMPT + " Where did the searchable drawer open?");
  const words = ["river", "garden", "kite", "train", "forest", "castle"];
  const phrase = "The " + words[randomInt(words.length)] + " is number " + randomInt(10, 99) + ".";
  record.voice = await panel('Ask ToolDrawer to read “' + phrase + '” aloud. Where did the player open?');
  if (["inline", "browser"].includes(record.voice)) {
    record.playback = await choose("Press Play. Did you hear the exact phrase including the number?");
    record.export = await choose("Save and reopen the WAV. Does it play the same phrase?");
  }
  record.transcribe = await panel(firstRun(client) + " Where did Transcribe open?");
  if (["inline", "browser"].includes(record.transcribe)) {
    const sample = await ask("Paste only the copied built-in sample transcript on one line, or leave blank to skip. ");
    record.sample = !sample.trim() ? "unknown" : /my fellow americans\b.*\byour country/i.test(sample) ? "yes" : "no";
    record.private = await choose("Did the transcript stay out of chat before explicit sharing?");
    record.repeat = await choose("In a second chat, did Transcribe open inline and copy the sample again?");
  }
  return record;
}

export function outcome(r) {
  if (r.setup !== "yes") return ["failed", "blocked", "unavailable"].includes(r.setup) ? r.setup : "pending";
  const panels = [r.library, r.voice, r.transcribe];
  const checks = [r.discovery, r.playback, r.export, r.sample, r.private, r.repeat];
  if (panels.includes("failed") || checks.includes("no")) return "failed";
  if (panels.includes("blocked")) return "blocked";
  if (panels.includes("browser")) return "fallback";
  return panels.every(p => p === "inline") && checks.every(c => c === "yes") ? "passed" : "partial";
}

export function latest(records, sha, client, surface) {
  return records.filter(r => r.method === "manual-v2" && r.sha === sha && r.client === client &&
    r.surface === surface && r.endpoint === HOSTED_MCP_URL && Number.isFinite(Date.parse(r.checkedAt)))
    .sort((a, b) => Date.parse(b.checkedAt) - Date.parse(a.checkedAt))[0];
}
