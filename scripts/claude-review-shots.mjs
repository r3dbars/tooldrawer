import { directoryIds } from "../src/edition.js";

// A Claude review screenshot is <tool id>.png or <tool id>-<view>.png, and its
// tool must be in the focused edition. The longest id wins, so clean-audio.png
// would never read as a view of another tool.
export function shotTool(name, ids = directoryIds) {
  const id = [...ids].sort((a, b) => b.length - a.length).find(id => name === id || name.startsWith(id + "-"));
  if (!id) throw Error(`${name}.png shows a tool outside the Claude edition`);
  return id;
}
