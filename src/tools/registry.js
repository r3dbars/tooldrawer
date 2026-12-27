import { imageGenerator } from "./image-generator-meta.js";
import { websiteApps, websiteIntros } from "../website.js";
import { inEdition } from "../edition.js";
import { DOWNLOAD_SIZE, DRAWERS, FORMER_NAMES } from "./drawers.js";
import { categoriesFor, toolMatchesCategory } from "./categories.js";
// Split website builds swap this import for registry-mounts-lazy.js.
import { mountFor, loadTool } from "./registry-mounts.js";
import { loadNeed } from "./registry-site-needs.js";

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
  { id: "video", label: "Video" },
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
  if ((typeof __FLUX_DEV__ !== "undefined" && __FLUX_DEV__) ||
      (typeof __FLUX_BETA__ !== "undefined" && __FLUX_BETA__)) {
    TOOL_REGISTRY.push({
      ...imageGenerator, label: imageGenerator.name, title: imageGenerator.name, category: "images",
      blurb: imageGenerator.tagline, shortDesc: imageGenerator.tagline, tags: ["text to image", "flux"],
    });
  }
  for (const tool of TOOL_REGISTRY) {
    if (websiteApps[tool.id]) tool.label = websiteApps[tool.id];
  }
}

export function toolById(id) {
  return TOOL_REGISTRY.find((t) => t.id === id) || null;
}

// Keep the site order and skip panels unavailable in this chat build.
export const startingTools = Object.keys(websiteApps).map(toolById).filter(Boolean);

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
  // Exact live ID or MCP call name always takes precedence over labels and aliases.
  return (
    TOOL_REGISTRY.find((t) => t.id === h || t.mcpToolName === h) ||
    TOOL_REGISTRY.find((t) => namedAs(t, h)) ||
    null
  );
}

/** True when a tool belongs under a category chip (its category or a matching tag). */
export function toolInCategory(tool, categoryId) {
  return toolMatchesCategory(tool, categoryId);
}

export { categoriesFor };

/** No-op in single-file chat builds; split website builds lazy-load tool modules. */
export { loadTool };

export function ensureCatalog() {
  return Promise.resolve();
}

export function catalogReady() {
  return true;
}

export function startingToolsCount() {
  return startingTools.length;
}

export function isWebsiteApp(id) {
  return typeof __SITE_BUILD__ !== "undefined" && Object.hasOwn(websiteApps, id);
}

export function websiteIntroFor(id) {
  return typeof __SITE_BUILD__ !== "undefined" ? websiteIntros[id] : undefined;
}

export { loadNeed };
