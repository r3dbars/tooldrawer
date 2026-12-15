import { inEdition } from "../edition.js";
import { DRAWERS } from "./drawers.js";
import { intentFor } from "./intent.js";
import { mountDrawer } from "./studio.js";
import { createVoiceTool } from "./voice.js";
import { createTranscribeTool } from "./transcribe.js";

/**
 * ToolDrawer tool registry.
 *
 * Each drawer is one local AI tool that runs entirely on the user's device.
 * Adding a new tool (background remover, privacy blur, upscaler) is one file in
 * src/tools/ plus one entry here. The Tool Drawer picker, the header switcher,
 * standalone routing, and document titles all render from this file.
 *
 * Live tool fields:
 *   id           stable key, also the `tab` value hosts send in tool payloads
 *   mcpToolName  MCP tool that opens this drawer in a chat host
 *   label        short name for the switcher button and drawer row
 *   title        document title for the standalone route
 *   path         clean standalone URL (tooldrawer.app/voice)
 *   category     one of TOOL_CATEGORIES ids (drives the drawer filter chips)
 *   model        on-device model shown in the drawer row
 *   size         one-time download, cached locally
 *   blurb        one line for the drawer row
 *   shortDesc    longer description (kept for listings and docs)
 *   tags         extra search words; a tag matching a category id also files
 *                the tool under that chip
 *   mount        factory that builds the tool panel
 */
export const TOOL_CATEGORIES = [
  { id: "all", label: "All" },
  { id: "audio", label: "Audio" },
  { id: "images", label: "Images" },
  { id: "text", label: "Text" },
  { id: "privacy", label: "Privacy" },
];

export const TOOL_REGISTRY = [
  {
    id: "voice",
    mcpToolName: "read_aloud",
    label: "Text to Speech",
    title: "Text to Speech",
    path: "/voice",
    category: "audio",
    model: "Kokoro 82M",
    size: "92 / 326 MB",
    blurb: "Paste text, pick a voice and listen",
    shortDesc: "Read any text aloud in a natural voice (about 92 MB on CPU or 326 MB on WebGPU, cached once)",
    tags: ["read aloud", "tts", "voice", "speech", "narrate", "wav", "kokoro"],
    mount: createVoiceTool,
  },
  {
    id: "transcribe",
    mcpToolName: "transcribe_audio",
    label: "Transcribe",
    title: "Transcribe audio",
    path: "/transcribe",
    category: "audio",
    model: "Moonshine Tiny",
    size: "~50 MB",
    blurb: "Transcribe audio or get YouTube captions",
    shortDesc: "Transcribe files locally or look up public YouTube captions online",
    tags: ["youtube", "transcript", "speech to text", "stt", "dictation", "record", "meeting", "voice memo", "text", "privacy", "moonshine"],
    mount: createTranscribeTool,
  },
  ...DRAWERS.map(tool => ({
    ...tool, label: tool.name, title: tool.name, category: tool.category.toLowerCase(),
    blurb: tool.tagline.slice(0,-1), shortDesc: tool.description,
    mount: options => mountDrawer(tool, options),
  })),
].filter(t => inEdition(t.id));

const TOOL_BY_ID = new Map();
const TOOL_BY_PATH = new Map();
const TOOL_BY_HINT = new Map();
const TOOL_SEARCH = new WeakMap();

for (let i = 0; i < TOOL_REGISTRY.length; i++) {
  const t = TOOL_REGISTRY[i];
  if (!TOOL_BY_ID.has(t.id)) TOOL_BY_ID.set(t.id, t);
  if (!TOOL_BY_PATH.has(t.path)) TOOL_BY_PATH.set(t.path, t);
  const idLower = t.id.toLowerCase();
  if (t.id === idLower && !TOOL_BY_HINT.has(t.id)) TOOL_BY_HINT.set(t.id, t);
  if (t.mcpToolName && t.mcpToolName === t.mcpToolName.toLowerCase() && !TOOL_BY_HINT.has(t.mcpToolName)) {
    TOOL_BY_HINT.set(t.mcpToolName, t);
  }
  const labelLower = t.label.toLowerCase();
  if (!TOOL_BY_HINT.has(labelLower)) TOOL_BY_HINT.set(labelLower, t);
  const hay = [t.label, t.title, t.blurb, t.shortDesc, t.model, t.category, ...(t.tags || [])]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  TOOL_SEARCH.set(t, hay);
}

export function toolById(id) {
  return TOOL_BY_ID.get(id) || null;
}

export function toolByPath(pathname) {
  if (typeof pathname === "string" && pathname.length > 0) {
    const direct = TOOL_BY_PATH.get(pathname);
    if (direct) return direct;
    let end = pathname.length;
    while (end > 0 && pathname.charCodeAt(end - 1) === 47) end--;
    if (end === 0) return TOOL_BY_PATH.get("") || null;
    const trimmed = end === pathname.length ? pathname : pathname.slice(0, end);
    return TOOL_BY_PATH.get(trimmed) || TOOL_BY_PATH.get(trimmed.toLowerCase()) || null;
  }
  const s = String(pathname || "/");
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 47) end--;
  if (end === 0) return TOOL_BY_PATH.get("") || null;
  return TOOL_BY_PATH.get((end === s.length ? s : s.slice(0, end)).toLowerCase()) || null;
}

/** Resolve a host payload hint (tool id, MCP tool name, or label) to a live tool. */
export function resolveTool(hint) {
  if (!hint) return null;
  if (typeof hint === "string") {
    const direct = TOOL_BY_HINT.get(hint);
    if (direct) return direct;
    const h = hint.trim().toLowerCase();
    return h ? TOOL_BY_HINT.get(h) || null : null;
  }
  const h = String(hint).trim().toLowerCase();
  return h ? TOOL_BY_HINT.get(h) || null : null;
}

/** True when a tool belongs under a category chip (its category or a matching tag). */
export function toolInCategory(tool, categoryId) {
  if (!categoryId || categoryId === "all" || tool.category === categoryId) return true;
  const tags = tool.tags;
  if (!tags) return false;
  for (let i = 0; i < tags.length; i++) if (tags[i] === categoryId) return true;
  return false;
}

const RE_WS = /\s+/;
const UNSET = Symbol();
let lastQueryRaw;
let lastQueryNorm = "";
let lastQueryWords = null;
let lastQuerySingle = true;
let lastQueryExact = null;
let lastQueryIntent = UNSET;

/** Match exact tool names, requested outcomes, or words in the tool listing. */
export function toolMatchesQuery(tool, query, intent = undefined) {
  let q, words, single, exact;
  const isStr = typeof query === "string";
  if (isStr && query === lastQueryRaw) {
    q = lastQueryNorm;
    words = lastQueryWords;
    single = lastQuerySingle;
    exact = lastQueryExact;
  } else {
    q = (isStr ? query : String(query || "")).trim().toLowerCase();
    if (!q) {
      words = null;
      single = true;
      exact = null;
    } else {
      exact = TOOL_BY_HINT.get(q) || null;
      if (q.indexOf(" ") === -1 && !RE_WS.test(q)) {
        words = null;
        single = true;
      } else {
        words = q.split(RE_WS);
        single = false;
      }
    }
    if (isStr) {
      lastQueryRaw = query;
      lastQueryNorm = q;
      lastQueryWords = words;
      lastQuerySingle = single;
      lastQueryExact = exact;
      lastQueryIntent = UNSET;
    }
  }
  if (!q) return true;
  if (intent !== undefined && intent === tool.id) return true;

  let hay = TOOL_SEARCH.get(tool);
  if (hay !== undefined) {
    if (exact !== null && (exact === tool || q === tool.id || q === tool.mcpToolName || q === tool.label.toLowerCase())) {
      return true;
    }
  } else {
    if (q === tool.id || q === tool.mcpToolName || q === tool.label.toLowerCase()) return true;
    hay = [tool.label, tool.title, tool.blurb, tool.shortDesc, tool.model, tool.category, ...(tool.tags || [])]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
  }

  if (single) {
    if (hay.indexOf(q) !== -1) return true;
  } else {
    let ok = true;
    for (let i = 0; i < words.length; i++) {
      if (hay.indexOf(words[i]) === -1) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }

  if (intent !== undefined) return false;
  if (isStr && query === lastQueryRaw) {
    if (lastQueryIntent === UNSET) lastQueryIntent = intentFor(query);
    return lastQueryIntent === tool.id;
  }
  return intentFor(query) === tool.id;
}
