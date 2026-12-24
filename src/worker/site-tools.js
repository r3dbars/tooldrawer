import { websiteApps, websiteFacts } from "../website.js";
import { TOOLS_CATALOG } from "./catalog.js";

// Keep discovery on the site independent of direct links and the MCP registry.
export const websiteCatalog = Object.keys(websiteApps).map(id => {
  const tool = TOOLS_CATALOG.find(t => t.id === id && t.status === "live");
  if (!tool) throw new Error("Missing website tool " + id);
  return tool;
});

export const siteTools = websiteCatalog.map(tool => {
  const { id, path, category, tagline, model } = { ...tool, ...websiteFacts[tool.id] };
  return { id, name: websiteApps[id], path, category, tagline, model };
});

// Both lists use the same decorative illustration next to the tool name.
export function toolIllustration(id, { lazy = false } = {}) {
  return `<img src="/art/tools/${id}.svg" width="88" height="60" alt=""${lazy ? ' loading="lazy"' : ""} decoding="async">`;
}
