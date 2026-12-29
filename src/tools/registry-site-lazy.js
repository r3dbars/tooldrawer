// Split website builds swap registry.js for this seeded lazy facade in the
// initial shell bundle (scripts/build-html.mjs). The current page's single tool
// is read synchronously from the server-rendered #td-tool-data JSON so adding
// tools never inflates existing pages; the full catalog chunk loads on first
// switcher interaction or cross-tool navigation.
import { loadTool } from "./registry-mounts-lazy.js";
import { categoriesFor, toolMatchesCategory } from "./categories.js";

export const TOOL_CATEGORIES = [
  { id: "all", label: "All" },
  { id: "audio", label: "Audio" },
  { id: "images", label: "Images" },
  { id: "video", label: "Video" },
];

function readSeed() {
  try {
    const raw = typeof document !== "undefined" && document.getElementById("td-tool-data")?.textContent;
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

const seed = readSeed();
const seededTool = seed
  ? {
      id: seed.id,
      mcpToolName: seed.mcpToolName,
      label: seed.label,
      title: seed.title,
      path: seed.path,
      category: seed.category,
      model: seed.model,
      size: seed.size,
      blurb: seed.blurb,
      shortDesc: seed.shortDesc,
      ...(seed.aliases ? { aliases: seed.aliases } : {}),
      ...(seed.accept ? { accept: seed.accept } : {}),
      ...(seed.pick ? { pick: seed.pick } : {}),
      ...(seed.formats ? { formats: seed.formats } : {}),
      ...(seed.multiple ? { multiple: true } : {}),
      mount: null,
    }
  : null;

export const TOOL_REGISTRY = seededTool ? [seededTool] : [];
export const startingTools = seededTool && seed.websiteApp ? [seededTool] : [];

let fullCatalog = null;
let catalogPromise = null;

// A stale shared chunk can break both a tool and the drawer's catalog. The
// server-rendered directory still has the public names and routes. These rows
// let someone choose a destination for recovery without discarding a draft.
async function recoverDirectory() {
  if (!seed || startingTools.length >= seed.total) return;
  const response = await fetch("/tools");
  if (!response.ok) return;
  const doc = new DOMParser().parseFromString(await response.text(), "text/html");
  for (const link of doc.querySelectorAll("#tools a.tool:not([data-dir-beta])")) {
    const { tool: id, category } = link.dataset;
    const label = link.querySelector("h2")?.textContent.trim();
    if (!label || !/^[a-z0-9-]+$/.test(id) || link.getAttribute("href") !== "/" + id || toolById(id)) continue;
    const row = { id, label, category, path: "/" + id, directoryOnly: true };
    startingTools.push(row);
    TOOL_REGISTRY.push(row);
  }
}

export function ensureCatalog() {
  if (fullCatalog) return Promise.resolve();
  if (!catalogPromise) {
    catalogPromise = import("./registry.js").then((mod) => {
      const prevMounts = new Map(TOOL_REGISTRY.filter(t => t.mount).map(t => [t.id, t.mount]));
      TOOL_REGISTRY.splice(0, TOOL_REGISTRY.length, ...mod.TOOL_REGISTRY);
      for (const t of TOOL_REGISTRY) {
        if (!t.mount && prevMounts.has(t.id)) t.mount = prevMounts.get(t.id);
      }
      startingTools.splice(0, startingTools.length, ...mod.startingTools);
      fullCatalog = mod;
    }, async (err) => {
      await recoverDirectory().catch(() => {});
      catalogPromise = null;
      throw err;
    });
  }
  return catalogPromise;
}

export function catalogReady() {
  return !!fullCatalog;
}

export function startingToolsCount() {
  return fullCatalog ? startingTools.length : (seed?.total || startingTools.length);
}

export function isWebsiteApp(id) {
  return fullCatalog ? fullCatalog.isWebsiteApp(id) : (!!seed && seed.id === id && !!seed.websiteApp);
}

export function websiteIntroFor(id) {
  return fullCatalog ? fullCatalog.websiteIntroFor(id) : (seed && seed.id === id ? seed.websiteIntro : undefined);
}

export function loadNeed(id) {
  if (fullCatalog) return fullCatalog.loadNeed(id);
  if (seed && seed.id === id && seed.needChunk) return import(seed.needChunk);
  return ensureCatalog().then(() => fullCatalog.loadNeed(id));
}

export function toolById(id) {
  return TOOL_REGISTRY.find((t) => t.id === id) || null;
}

export function toolByPath(pathname) {
  const clean = String(pathname || "/").replace(/\/+$/, "").toLowerCase();
  return TOOL_REGISTRY.find((t) => t.path === clean) || null;
}

function namedAs(tool, name) {
  return tool.label.toLowerCase() === name || (tool.aliases || []).some(a => a.toLowerCase() === name);
}

export function resolveTool(hint) {
  if (!hint) return null;
  const h = String(hint).trim().toLowerCase();
  return TOOL_REGISTRY.find((t) => t.id === h || t.mcpToolName === h) ||
    TOOL_REGISTRY.find((t) => namedAs(t, h)) || null;
}

export function toolInCategory(tool, categoryId) {
  return toolMatchesCategory(tool, categoryId);
}

export { categoriesFor, loadTool };
