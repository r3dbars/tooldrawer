// Opens a question level with the key that was pressed. A chat card is as tall as its content, so
// the middle of the card is often outside the part of the chat a person can see. The website keeps
// its questions in the middle of the screen.
let pressed;
if (typeof __SITE_BUILD__ === "undefined") for (const type of ["pointerdown", "keydown"])
  globalThis.document?.addEventListener?.(type, event => { pressed = type === "keydown" ? null : event.target; }, { capture: true, passive: true });

export function showBeside(dialog) {
  // The website's own build leaves out everything after this line.
  if (typeof __SITE_BUILD__ !== "undefined") return dialog.showModal();
  if (document.body.classList?.contains?.("standalone") || !globalThis.IntersectionObserver || !globalThis.ResizeObserver)
    return dialog.showModal();
  const from = (pressed?.isConnected ? pressed : document.activeElement)?.closest?.("button, a, input, select, textarea, summary");
  // Safari does not focus a key on press. Focus goes back to it when the question closes.
  if (document.activeElement === document.body) from?.focus({ preventScroll: true });
  const EDGE = 8, safe = side => parseFloat(getComputedStyle(dialog).getPropertyValue("--safe-" + side)) || 0;
  let key = from?.getBoundingClientRect(), seen, view;
  dialog.showModal();
  if (!key?.height) return;
  const place = () => {
    // The host can cover the edges of the card, so stay clear of those too.
    const low = Math.max(seen.top + EDGE, safe("top")), high = Math.min(seen.bottom - EDGE, innerHeight - safe("bottom"));
    dialog.style.maxHeight = high - low + "px";
    const height = Math.min(dialog.getBoundingClientRect().height, high - low);
    // Its box already starts below what the host covers at the top.
    dialog.style.margin = Math.max(low, Math.min(key.top + key.height / 2 - height / 2, high - height)) - safe("top") + "px auto auto";
  };
  // The card cannot ask where it is on the screen, but it can ask which part of it shows.
  // The page inside can be shorter than the card, so a see-through sheet over all of it is measured.
  const sheet = document.createElement("div");
  sheet.style.cssText = "position:fixed;inset:0;visibility:hidden;pointer-events:none";
  const measure = () => {
    seen = { top: 0, bottom: innerHeight };
    place();
    view?.disconnect();
    view = new IntersectionObserver(([entry]) => {
      view.disconnect();
      sheet.remove();
      const { top, bottom } = entry.intersectionRect;
      if (bottom - top > 160) { seen = { top, bottom }; place(); }
    });
    dialog.append(sheet);
    view.observe(sheet);
  };
  measure();
  // Turning or unfolding a phone gives the card another size and moves the key.
  const turned = () => {
    const box = from.getBoundingClientRect();
    if (box.height) key = box;
    measure();
  };
  const size = new ResizeObserver(place);
  size.observe(dialog);
  addEventListener("resize", turned);
  dialog.addEventListener("close", () => {
    removeEventListener("resize", turned);
    size.disconnect();
    view.disconnect();
    sheet.remove();
  }, { once: true });
}
