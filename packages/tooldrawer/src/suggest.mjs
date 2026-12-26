// "Did you mean" hints for unknown commands. Suggestions never run anything:
// an unknown name still fails with invalid_input, and the hint names the command.
import { LOCAL_TOOLS } from "./catalog.mjs";
import { fold, OTHER_NAMES } from "./shared/tool-names.js";

export const UTILITY_COMMANDS = Object.freeze(["batch", "install", "mcp", "list", "schema", "cache", "doctor", "help", "version"]);

// Other names for the commands that are not tools. The tools' are in shared/tool-names.js.
const UTILITY_NAMES = {
  batch: ["run-batch"],
  install: ["setup", "add", "configure"],
  mcp: ["server", "serve", "stdio", "mcp-server"],
  list: ["ls", "tools"],
  schema: ["capabilities"],
  cache: ["models", "download", "prepare"],
  doctor: ["health", "check", "diagnose", "diagnostics", "status", "selftest"],
};

// Specific command shorthands that are unambiguous even when generic verb prefixes are blocked.
const EXTRA_TOOL_NAMES = {
  "reframe-video": ["reframe"],
};

const CANONICAL_UTILITY_ALIASES = new Set(["run-batch", "capabilities"]);
const NEGATION_TOKENS = new Set(["no", "non", "not"]);

const tokenize = (text) => String(text ?? "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const digitsOf = (text) => text.replace(/\D+/g, "");
const sameStart = (a, b) =>
  a[0] === b[0] || (a.length === b.length && a.length >= 2 && a[0] === b[1] && a[1] === b[0]);

function isRepeatedCharDrop(shorter, longer) {
  if (longer.length !== shorter.length + 1) return false;
  for (let i = 0; i < longer.length - 1; i++) {
    if (longer[i] === longer[i + 1] && longer.slice(0, i) + longer.slice(i + 1) === shorter) return true;
  }
  return false;
}

// Every known name, folded, and its command. Exact live CLI/MCP tool names always take
// precedence over legacy synonyms in OTHER_NAMES so new tools cannot be hijacked.
const ENTRIES = new Map();
function addEntry(raw, command, canonical) {
  const key = fold(raw);
  if (!key) return;
  const existing = ENTRIES.get(key);
  if (existing && existing.canonical && !canonical) return;
  ENTRIES.set(key, {
    key,
    command,
    canonical: canonical || Boolean(existing?.canonical && existing.command === command),
    tokens: tokenize(raw),
    digits: digitsOf(key),
  });
}

for (const name of UTILITY_COMMANDS) addEntry(name, name, true);
for (const [command, names] of Object.entries(UTILITY_NAMES)) {
  for (const name of names) addEntry(name, command, CANONICAL_UTILITY_ALIASES.has(name));
}
for (const [id, names] of Object.entries(OTHER_NAMES)) {
  // One tool's command is not its catalog id.
  const command = id === "voice" ? "speak" : id;
  addEntry(id, command, true);
  for (const name of names) addEntry(name, command, false);
}
for (const [command, names] of Object.entries(EXTRA_TOOL_NAMES)) {
  for (const name of names) addEntry(name, command, true);
}
for (const tool of LOCAL_TOOLS) {
  for (const name of [tool.cliName, tool.id, tool.mcpName]) addEntry(name, tool.cliName, true);
}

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
  const id = ENTRIES.get(fold(query))?.command;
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

// Optimal String Alignment (Damerau-Levenshtein) distance so adjacent transpositions cost 1.
function editDistance(a, b) {
  const m = a.length;
  const n = b.length;
  let prev2 = null;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const curr = new Array(n + 1);
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, prev2[j - 2] + 1);
      }
      curr[j] = best;
    }
    prev2 = prev;
    prev = curr;
  }
  return prev[n];
}

function tokenDistance(a, b) {
  if (a === b) return 0;
  const maxLen = Math.max(a.length, b.length);
  const minLen = Math.min(a.length, b.length);
  if (maxLen <= 2) return Infinity;
  const limit = minLen <= 7 ? 1 : 2;
  if (Math.abs(a.length - b.length) > limit) return Infinity;
  if (maxLen === 3) {
    if (a.length !== b.length) return isRepeatedCharDrop(a, b) || isRepeatedCharDrop(b, a) ? 1 : Infinity;
    return a[0] === b[0] && a[1] === b[2] && a[2] === b[1] ? 1 : Infinity;
  }
  if (!sameStart(a, b)) return Infinity;
  const distance = editDistance(a, b);
  return distance <= limit ? distance : Infinity;
}

function fuzzyDistance(typed, typedTokens, typedDigits, entry) {
  const { key: name, tokens, canonical, digits } = entry;
  // Short aliases (stdio, serve, clean, scnet, check, ...) match exactly, not by edit distance.
  if (!canonical && name.length <= 6) return Infinity;
  // Preserve numeric targets such as 9:16 so 16:9 never maps to a vertical-only tool.
  if (digits && typedDigits !== digits) return Infinity;
  // Never map a negated request (uninstall, no captions, unclean) to the positive command.
  if (typedTokens.length > 1 && NEGATION_TOKENS.has(typedTokens[0]) && !NEGATION_TOKENS.has(tokens[0])) return Infinity;
  if (typed === `no${name}` || typed === `non${name}`) return Infinity;
  if (
    typed.startsWith("un") &&
    !name.startsWith("un") &&
    Math.abs(typed.length - 2 - name.length) <= 1 &&
    editDistance(typed.slice(2), name) <= 1
  ) {
    return Infinity;
  }

  // Compare multi-word inputs token by token so a generic verb cannot subsidize an unrelated object.
  if (typedTokens.length > 1 && typedTokens.length === tokens.length) {
    let total = 0;
    for (let i = 0; i < typedTokens.length; i++) {
      const distance = tokenDistance(typedTokens[i], tokens[i]);
      if (distance === Infinity) return Infinity;
      total += distance;
      if (total > 2) return Infinity;
    }
    return total;
  }

  const maxLen = Math.max(typed.length, name.length);
  const minLen = Math.min(typed.length, name.length);
  if (maxLen === 3) {
    return typed.length === 3 && name.length === 3 && typed[0] === name[0] && typed[1] === name[2] && typed[2] === name[1]
      ? 1
      : Infinity;
  }
  const limit = minLen < (canonical ? 8 : 9) ? 1 : 2;
  if (Math.abs(typed.length - name.length) > limit) return Infinity;
  if (!sameStart(typed, name)) return Infinity;
  const distance = editDistance(typed, name);
  return distance <= limit ? distance : Infinity;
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

  const exact = ENTRIES.get(typed) ?? ENTRIES.get(typed.replace(/s$/, ""));
  if (exact) return allowed.has(exact.command) ? exact.command : null;

  // Typos: nearest known name within a small distance, unique winner only.
  if (typed.length >= 3) {
    const typedTokens = tokenize(query);
    const typedDigits = digitsOf(typed);
    let best = null;
    let bestDistance = Infinity;
    let tie = false;
    for (const entry of ENTRIES.values()) {
      if (!allowed.has(entry.command)) continue;
      const distance = fuzzyDistance(typed, typedTokens, typedDigits, entry);
      if (distance < bestDistance) {
        best = entry.command;
        bestDistance = distance;
        tie = false;
      } else if (distance === bestDistance && entry.command !== best) {
        tie = true;
      }
    }
    if (best && bestDistance < Infinity && !tie) return best;
  }

  // A unique prefix of at least four letters covering at least half the command,
  // and crossing past the first word of a hyphenated command (so generic verbs
  // such as "remove", "find" or "edit" never guess one tool).
  if (typed.length >= 4) {
    const matches = [...allowed].filter((name) => {
      const folded = fold(name);
      if (!folded.startsWith(typed) || typed.length * 2 < folded.length) return false;
      const firstWord = name.split("-")[0];
      return !name.includes("-") || typed.length > firstWord.length;
    });
    if (matches.length === 1) return matches[0];
  }
  return null;
}
