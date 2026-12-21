import { websiteApps } from "../website.js";
import { inEdition, directoryBuild } from "../edition.js";
import { DOWNLOAD_SIZE, DRAWERS, FORMER_NAMES } from "./drawers.js";
// Split website builds swap this import for registry-mounts-lazy.js.
import { mountFor, intentOf, loadTool } from "./registry-mounts.js";

/**
 * ToolDrawer tool registry.
 *
 * Each drawer is one local AI tool that runs entirely on the user's device.
 * The Tool Drawer picker, the header switcher, standalone routing, and document
 * titles all render from this file.
 */
export const TOOL_CATEGORIES = [
  { id: "all", label: "All" },
  { id: "audio", label: "Audio" },
  { id: "images", label: "Images" },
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
    size: DOWNLOAD_SIZE.voice,
    blurb: "Paste text, pick a voice and listen",
    shortDesc: "Read any text aloud in a natural voice (about 35 MB on CPU or 32 MB on WebGPU, cached once)",
    tags: ["read aloud", "tts", "voice", "speech", "narrate", "wav", "kokoro"],
    mount: mountFor({ id: "voice" }),
  },
  {
    id: "transcribe",
    mcpToolName: "transcribe_audio",
    label: "Speech to Text",
    title: "Speech to Text",
    aliases: FORMER_NAMES.transcribe,
    path: "/transcribe",
    category: "audio",
    model: "Moonshine Tiny",
    size: DOWNLOAD_SIZE.transcribe,
    blurb: "Turn a recording into text",
    shortDesc: "Transcribe a file or record English speech on this device",
    tags: ["transcript", "speech to text", "stt", "dictation", "record", "meeting", "voice memo", "moonshine"],
    mount: mountFor({ id: "transcribe" }),
  },
  ...DRAWERS.map(tool => ({
    ...tool, label: tool.name, title: tool.name, category: tool.category.toLowerCase(),
    blurb: tool.tagline.slice(0, -1), shortDesc: tool.description,
    mount: mountFor(tool),
  })),
].filter(t => inEdition(t.id));

if (typeof __SITE_BUILD__ !== "undefined") {
  for (const tool of TOOL_REGISTRY) {
    if (websiteApps[tool.id]) tool.label = websiteApps[tool.id];
  }
}

export function toolById(id) {
  return TOOL_REGISTRY.find((t) => t.id === id) || null;
}

// Keep the site order and skip panels unavailable in this chat build.
export const startingTools = directoryBuild ? TOOL_REGISTRY : Object.keys(websiteApps).map(toolById).filter(Boolean);

export function toolByPath(pathname) {
  const clean = String(pathname || "/").replace(/\/+$/, "").toLowerCase();
  return TOOL_REGISTRY.find((t) => t.path === clean) || null;
}

// The current label or a former name, already lowercased.
function namedAs(tool, name) {
  return tool.label.toLowerCase() === name || (tool.aliases || []).some(a => a.toLowerCase() === name);
}

/** Resolve a host payload hint (tool id, MCP tool name, or label) to a live tool. */
export function resolveTool(hint) {
  if (!hint) return null;
  const h = String(hint).trim().toLowerCase();
  return (
    TOOL_REGISTRY.find((t) => t.id === h || t.mcpToolName === h || namedAs(t, h)) || null
  );
}

/** True when a tool belongs under a category chip (its category or a matching tag). */
export function toolInCategory(tool, categoryId) {
  if (!categoryId || categoryId === "all") return true;
  return tool.category === categoryId || (tool.tags || []).includes(categoryId);
}

/** Match exact tool names, requested outcomes, or words in the tool listing. */
export function toolMatchesQuery(tool, query, intent = intentOf(query)) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return true;
  if (q === tool.id || q === tool.mcpToolName || namedAs(tool, q)) return true;
  const hay = [tool.label, tool.title, ...(tool.aliases || []), tool.blurb, tool.shortDesc, tool.model, tool.category, ...(tool.tags || [])]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return q.split(/\s+/).every((word) => hay.includes(word)) || intent === tool.id;
}

/** No-op in single-file chat builds; split website builds lazy-load tool modules. */
export { loadTool };
