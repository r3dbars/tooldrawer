// A native timeline follows the same scroll position as the page, even when
// the browser delivers scroll events later. Older webviews use the frame loop.
let cachedCtor, cachedSource, cachedTimeline;
export function pageTimeline() {
  const Ctor = window.ScrollTimeline;
  if (!Ctor || !("rangeStart" in Animation.prototype)) return null;
  const source = document.scrollingElement;
  if (cachedTimeline && cachedCtor === Ctor && cachedSource === source) return cachedTimeline;
  try {
    cachedCtor = Ctor;
    cachedSource = source;
    return (cachedTimeline = new Ctor({ source }));
  } catch {
    return null;
  }
}
