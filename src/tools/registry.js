import { websiteApps } from "../website.js";
import { inEdition, directoryBuild } from "../edition.js";
import { DRAWERS, FORMER_NAMES } from "./drawers.js";
// Split website builds swap this import for registry-mounts-lazy.js.
import { mountFor, intentOf, loadTool } from "./registry-mounts.js";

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
 *   aliases      former names that still resolve (host payloads, saved prompts)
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
    size: "32–35 MB",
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
    size: "~50 MB",
    blurb: "Turn a recording into text",
    shortDesc: "Transcribe a file or record English speech on this device",
    tags: ["transcript", "speech to text", "stt", "dictation", "record", "meeting", "voice memo", "text", "privacy", "moonshine"],
    mount: mountFor({ id: "transcribe" }),
  },
  // Neither chat resource (the /mcp panel and the Claude directory panel) has
  // YouTube: it is dropped at bundle time (src/edition.js hostedMcpOmits).
  ...typeof __CHAT_RESOURCE__ !== "undefined" ? [] : [{
    id: "youtube",
    mcpToolName: "youtube_transcript",
    label: "YouTube Transcript",
    title: "YouTube Transcript",
    path: "/youtube",
    category: "text",
    model: "Public captions",
    size: "No model needed",
    blurb: "Get a transcript from a YouTube link",
    tags: ["youtube", "captions", "transcript", "timestamps", "video link"],
    mount: mountFor({ id: "youtube" }),
  }],
  ...DRAWERS.map(tool => ({
    ...tool, label: tool.name, title: tool.name, category: tool.category.toLowerCase(),
    blurb: tool.tagline.slice(0,-1), shortDesc: tool.description,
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

// Keep the site order and skip panels unavailable in this chat build. The
// directory edition has its own allowlist and cannot offer the same set.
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
