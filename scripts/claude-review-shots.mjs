import { directoryIds } from "../src/edition.js";

// A Claude review screenshot is <tool id>.png or <tool id>-<view>.png, and its
// tool must be in the focused edition. The longest id wins, so clean-audio.png
// would never read as a view of another tool.
export function shotTool(name, ids = directoryIds) {
  const id = [...ids].sort((a, b) => b.length - a.length).find(id => name === id || name.startsWith(id + "-"));
  if (!id) throw Error(`${name}.png shows a tool outside the Claude edition`);
  return id;
}

// Runs inside the captured frame. Report geometry only, never transcript text.
export function clippedReviewContent(main) {
  const view = main.ownerDocument.defaultView;
  return [main, ...main.querySelectorAll("*")].filter(el => {
    if (!el.checkVisibility() || el.clientHeight <= 1 || el.scrollHeight <= el.clientHeight + 2) return false;
    // Setting textarea.value does not change its initial textContent.
    const text = el.tagName === "TEXTAREA" ? el.value : el.textContent;
    return text.trim() && /auto|scroll|hidden/.test(view.getComputedStyle(el).overflowY);
  }).map(el => {
    const tag = el.tagName.toLowerCase() + (el.id ? "#" + el.id : "");
    return `${[tag, ...el.classList].join(".")} ${el.clientHeight}/${el.scrollHeight}`;
  });
}
