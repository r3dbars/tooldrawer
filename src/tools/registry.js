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
 *   icon         icon key rendered by the UI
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
    label: "Voice",
    title: "Read aloud",
    path: "/voice",
    category: "audio",
    model: "Kokoro 82M",
    size: "92 / 326 MB",
    blurb: "Read any text aloud in a natural voice",
    shortDesc: "Read any text aloud in a natural voice (about 92 MB on CPU or 326 MB on WebGPU, cached once)",
    tags: ["read aloud", "tts", "text to speech", "speech", "narrate", "wav", "kokoro"],
    icon: "voice",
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
    blurb: "Turn recordings into text, privately",
    shortDesc: "Turn audio into text privately on your device (about 50 MB, cached once)",
    tags: ["speech to text", "stt", "dictation", "record", "meeting", "voice memo", "text", "privacy", "moonshine"],
    icon: "transcribe",
    mount: createTranscribeTool,
  },
];

/**
 * Tools on the way. Rendered muted with a Soon badge in the Tool Drawer so the
 * picker already shows where the drawer is headed. Promote one by moving it
 * into TOOL_REGISTRY with a path, model, size, and mount.
 */
export const UPCOMING_TOOLS = [
  {
    id: "cutout",
    label: "Background Cutout",
    category: "images",
    blurb: "Lift the subject out of any photo as a clean PNG",
    tags: ["remove background", "background remover", "transparent", "png", "photo", "segment"],
    icon: "cutout",
  },
  {
    id: "ocr",
    label: "Screenshot OCR",
    category: "images",
    blurb: "Pull copyable text out of screenshots and scans",
    tags: ["ocr", "extract text", "scan", "screenshot", "read image", "text"],
    icon: "ocr",
  },
  {
    id: "scrub",
    label: "Privacy Scrubber",
    category: "privacy",
    blurb: "Redact names, emails, and numbers before you share",
    tags: ["redact", "pii", "anonymize", "blur", "sensitive", "text"],
    icon: "scrub",
  },
  {
    id: "denoise",
    label: "Voice Cleaner",
    category: "audio",
    blurb: "Strip hum, hiss, and room noise from recordings",
    tags: ["denoise", "noise removal", "clean audio", "podcast", "enhance", "voice"],
    icon: "denoise",
  },
  {
    id: "upscale",
    label: "Photo Upscaler",
    category: "images",
    blurb: "Enlarge small photos with sharper detail",
    tags: ["upscale", "enhance", "super resolution", "enlarge", "sharpen", "photo"],
    icon: "upscale",
  },
  {
    id: "cluster",
    label: "Note Sorter",
    category: "text",
    blurb: "Group a pile of notes into clear themes",
    tags: ["cluster", "organize", "group", "themes", "notes", "sort"],
    icon: "cluster",
  },
];

export function toolById(id) {
  return TOOL_REGISTRY.find((t) => t.id === id) || null;
}

export function toolByPath(pathname) {
  const clean = String(pathname || "/").replace(/\/+$/, "").toLowerCase();
  return TOOL_REGISTRY.find((t) => t.path === clean) || null;
}

/** Resolve a host payload hint (tool id, MCP tool name, or label) to a live tool. */
export function resolveTool(hint) {
  if (!hint) return null;
  const h = String(hint).trim().toLowerCase();
  return (
    TOOL_REGISTRY.find((t) => t.id === h || t.mcpToolName === h || t.label.toLowerCase() === h) || null
  );
}

/** True when a tool belongs under a category chip (its category or a matching tag). */
export function toolInCategory(tool, categoryId) {
  if (!categoryId || categoryId === "all") return true;
  return tool.category === categoryId || (tool.tags || []).includes(categoryId);
}

/** Live search across name, blurb, description, model, category, and tags. */
export function toolMatchesQuery(tool, query) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return true;
  const hay = [tool.label, tool.title, tool.blurb, tool.shortDesc, tool.model, tool.category, ...(tool.tags || [])]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return q.split(/\s+/).every((word) => hay.includes(word));
}
