// "Did you mean" hints for unknown commands. Suggestions never run anything:
// an unknown name still fails with invalid_input, and the hint names the command.
import { LOCAL_TOOLS } from "./catalog.mjs";
import { fold, OTHER_NAMES } from "./shared/tool-names.js";

export const UTILITY_COMMANDS = Object.freeze(["batch", "install", "mcp", "list", "schema", "cache", "doctor", "help", "version"]);

// Other names for the commands that are not tools. The tools' are in shared/tool-names.js.
const UTILITY_NAMES = {
  install: ["setup", "add", "configure"],
  mcp: ["server", "serve", "stdio", "mcp-server"],
  list: ["ls", "tools"],
  cache: ["models", "download", "prepare"],
  doctor: ["health", "check", "diagnose", "diagnostics", "status", "selftest"],
};

// Every known name, folded, and its command. Exact live CLI/MCP tool names always take
// precedence over legacy synonyms in OTHER_NAMES so new tools cannot be hijacked.
const LIVE_COMMAND_FOR = new Map(
  LOCAL_TOOLS.flatMap((tool) => [tool.cliName, tool.id, tool.mcpName].map((name) => [fold(name), tool.cliName])),
);
const COMMAND_FOR = new Map([
  ...UTILITY_COMMANDS.map((name) => [name, name]),
  ...Object.entries(UTILITY_NAMES).flatMap(([command, names]) => names.map((name) => [fold(name), command])),
  ...Object.entries(OTHER_NAMES).flatMap(([id, names]) => {
    // One tool's command is not its catalog id.
    const command = id === "voice" ? "speak" : id;
    return [id, ...names].map((name) => [fold(name), command]);
  }),
  ...LIVE_COMMAND_FOR,
]);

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

/** The page of a tool that only the website has, such as Add Captions, or null. */
export function websiteOnly(query) {
  const id = COMMAND_FOR.get(fold(query));
  const local = UTILITY_COMMANDS.includes(id) || LOCAL_TOOLS.some((tool) => tool.cliName === id);
  return id && !local ? `https://tooldrawer.app/${id}` : null;
}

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
  const typed = fold(query);
  if (!typed) return null;
  const tools = LOCAL_TOOLS.map((tool) => tool.cliName);
  const allowed = new Set(toolsOnly ? tools : [...tools, ...UTILITY_COMMANDS]);

  const exact = COMMAND_FOR.get(typed) ?? COMMAND_FOR.get(typed.replace(/s$/, ""));
  if (exact) return allowed.has(exact) ? exact : null;

  // Typos: nearest known name within a small distance, unique winner only.
  const limit = typed.length <= 4 ? 1 : 2;
  let best = null;
  let bestDistance = Infinity;
  let tie = false;
  for (const [name, command] of COMMAND_FOR) {
    if (!allowed.has(command) || (name.length < 5 && name !== command)) continue;
    const distance = editDistance(typed, name);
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
  if (typed.length >= 3) {
    const matches = [...allowed].filter((name) => fold(name).startsWith(typed));
    if (matches.length === 1) return matches[0];
  }
  return null;
}
