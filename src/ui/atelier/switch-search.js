// Loaded only when opening the standalone switcher. Chat keeps its own edition.
import { siteTools } from "../../worker/site-tools.js";
import { rank } from "./rank.client.js";
// Ids in rank order; suggested is true when they are loose matches for a longer request.
export const findTools = query => {
  const found = rank(siteTools, query, { suggest: true });
  return Object.assign(found.map(t => t.id), { suggested: !!found.suggested });
};
