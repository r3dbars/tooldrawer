import { websiteApps } from "../website.js";
import { TOOLS_CATALOG } from "./catalog.js";

// Keep discovery on the site independent of direct links and the MCP registry.
export const websiteCatalog = Object.keys(websiteApps).map(id => {
  const tool = TOOLS_CATALOG.find(t => t.id === id && t.status === "live");
  if (!tool) throw new Error("Missing website tool " + id);
  return tool;
});

export const siteTools = websiteCatalog.map(
  ({id, path, category, tagline, tags, model, mcpToolName}) => ({
    id, name: websiteApps[id], path, category, tagline, tags: [...tags, model, mcpToolName],
  }),
);
