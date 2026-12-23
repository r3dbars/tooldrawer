import { websiteApps, websiteIntros } from "../website.js";
import { TOOLS_CATALOG } from "./catalog.js";

// Keep discovery on the site independent of direct links and the MCP registry.
export const websiteCatalog = Object.keys(websiteApps).map(id => {
  const tool = TOOLS_CATALOG.find(t => t.id === id && t.status === "live");
  if (!tool) throw new Error("Missing website tool " + id);
  return tool;
});

// The catalog describes each tool as it runs in chat and in the terminal. The website's
// upscaler is a larger model, so the website has its own facts for it.
export const websiteFacts = {
  upscale: { model: "Real-ESRGAN General x4v3", size: "8 MB", tagline: websiteIntros.upscale },
};

export const siteTools = websiteCatalog.map(tool => {
  const { id, path, category, tagline, model } = { ...tool, ...websiteFacts[tool.id] };
  return { id, name: websiteApps[id], path, category, tagline, model };
});

// Both lists use the same decorative illustration next to the tool name.
export function toolIllustration(id) {
  return `<img src="/art/tools/${id}.svg" width="88" height="60" alt="" decoding="async">`;
}
