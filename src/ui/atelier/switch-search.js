// Loaded only when opening the standalone switcher. Chat keeps its own edition.
import { siteTools } from "../../worker/site-tools.js";
import { rank } from "./rank.client.js";
export const findTools = query => rank(siteTools, query).map(t => t.id);
