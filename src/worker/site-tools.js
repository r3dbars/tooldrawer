import { websiteApps } from "../website.js";
import { TOOLS_CATALOG } from "./catalog.js";

export const siteTools = TOOLS_CATALOG.filter(t => t.status === "live").map(
  ({id, name, path, category, tagline, tags, model, mcpToolName}) => ({
    id, name:websiteApps[id] || name, path, category, tagline, tags: [...tags, model, mcpToolName],
  }),
);
