// "Did you mean" hints for unknown commands. Suggestions never run anything:
// an unknown name still fails with invalid_input, and the hint names the command.
import { LOCAL_TOOLS } from "./catalog.mjs";

export const UTILITY_COMMANDS = Object.freeze(["install", "mcp", "list", "schema", "cache", "doctor", "help", "version"]);

// Names people bring from the website, hosted MCP tools and other apps.
const COMMON_NAMES = Object.freeze({
  speak: [
    "voice", "voices", "tts", "text-to-speech", "read-aloud", "say", "narrate",
    "narration", "voiceover", "voice-over", "speech", "kokoro",
  ],
  transcribe: [
    "stt", "speech-to-text", "transcribe-audio", "transcript", "transcription", "dictate",
    "dictation", "subtitles", "subtitle", "moonshine",
  ],
  upscale: ["image-upscaler", "photo-upscaler", "upscaler", "upscale-image", "enlarge", "super-resolution"],
  cutout: [
    "background-remover", "background-removal", "remove-background", "remove-bg",
    "bg-remove", "bg-remover", "cut-out", "no-bg",
  ],
  "clean-audio": [
    "audio-enhancer", "enhance-audio", "enhance", "denoise", "noise-reduction", "noise-removal",
    "remove-noise", "clean", "cleanup", "clean-up", "clean-up-audio", "audio-cleaner", "cleanaudio", "rnnoise",
  ],
  install: ["setup", "add", "configure"],
  mcp: ["server", "serve", "stdio", "mcp-server"],
  list: ["ls", "tools"],
  cache: ["models", "download", "prepare"],
  doctor: ["health", "check", "diagnose", "diagnostics", "status", "selftest", "self-test"],
});

// Commands that left after 0.6.0, by CLI name. MCP names differ for three.
const RETIRED = ["ocr", "redact", "convert-image", "image-info", "youtube"];
const RETIRED_AS = { "youtube-transcript": "youtube" };

/** One sentence for a command that was removed, or null. */
export function retiredCommand(query) {
  const raw = normalize(query);
  const name = RETIRED_AS[raw] ?? raw;
  if (!RETIRED.includes(name)) return null;
  return `"${query}" was removed after ToolDrawer 0.6.0, and 0.6.0 still has it: \`npx -y tooldrawer@0.6.0 ${name}\`.`;
}

const ALIAS_TO_COMMAND = new Map(
  Object.entries(COMMON_NAMES).flatMap(([command, names]) => names.map((name) => [name, command])),
);

function normalize(query) {
  return String(query ?? "")
    .trim()
    .toLowerCase()
    .replace(/^-+/, "")
    .replace(/[\s_]+/g, "-");
}

function editDistance(a, b) {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const up = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = up;
    }
  }
  return prev[b.length];
}

/**
 * Suggest the command someone most likely meant, or null.
 * @param {string} query What they typed.
 * @param {{ toolsOnly?: boolean }} [options] Only suggest tool commands.
 * @returns {string | null} A CLI command name such as "speak".
 */
export function suggestCommand(query, { toolsOnly = false } = {}) {
  const raw = normalize(query);
  if (!raw) return null;
  const tools = LOCAL_TOOLS.map((tool) => tool.cliName);
  const allowed = new Set(toolsOnly ? tools : [...tools, ...UTILITY_COMMANDS]);
  const pick = (name) => (name && allowed.has(name) ? name : null);

  const exact = LOCAL_TOOLS.find((tool) => tool.mcpName.replaceAll("_", "-") === raw);
  if (exact) return pick(exact.cliName);
  const alias = ALIAS_TO_COMMAND.get(raw) ?? ALIAS_TO_COMMAND.get(raw.replace(/s$/, ""));
  if (alias) return pick(alias);

  // Typos: nearest known name within a small distance, unique winner only.
  const candidates = [
    ...[...allowed].map((name) => [name, name]),
    ...[...ALIAS_TO_COMMAND].filter(([name, command]) => name.length >= 5 && allowed.has(command)),
  ];
  const limit = raw.length <= 4 ? 1 : 2;
  let best = null;
  let bestDistance = Infinity;
  let tie = false;
  for (const [name, command] of candidates) {
    const distance = editDistance(raw, name);
    if (distance < bestDistance) {
      best = command;
      bestDistance = distance;
      tie = false;
    } else if (distance === bestDistance && command !== best) {
      tie = true;
    }
  }
  if (best && bestDistance <= limit && !tie) return best;

  // A unique prefix of three or more letters, such as "trans" or "conv".
  if (raw.length >= 3) {
    const matches = [...allowed].filter((name) => name.startsWith(raw));
    if (matches.length === 1) return matches[0];
  }
  return null;
}
