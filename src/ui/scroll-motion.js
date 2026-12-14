// A native timeline follows the same scroll position as the page, even when
// the browser delivers scroll events later. Older webviews use the frame loop.
export function pageTimeline() {
  if (!window.ScrollTimeline || !("rangeStart" in Animation.prototype)) return null;
  try {
    return new ScrollTimeline({ source: document.scrollingElement });
  } catch {
    return null;
  }
}
