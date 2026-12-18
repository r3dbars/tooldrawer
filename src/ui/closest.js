// An event target is not always an element. Synthetic and assistive events can
// target a text node, the document or the window. Match from the nearest element.
export function closest(target, selector) {
  const el = typeof target?.closest === "function" ? target : target?.parentElement;
  return typeof el?.closest === "function" ? el.closest(selector) : null;
}
