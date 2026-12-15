// Home demo waveform on touch: tap seeks, sideways drag scrubs, vertical
// swipe scrolls without seeking. Mouse and keyboard stay native.
export function installSeek(doc = document) {
  let g = null,
    own = 0;
  const fire = (t) => {
    own = 1;
    g.el.dispatchEvent(new Event(t, { bubbles: true }));
    own = 0;
  };
  const set = (x) => {
    const el = g.el,
      r = el.getBoundingClientRect();
    if (!r.width) return;
    const lo = +el.min || 0,
      hi = +el.max || 100;
    const p = Math.min(1, Math.max(0, (x - r.left) / r.width));
    g.v = el.value = String(Math.round(lo + p * (hi - lo)));
    fire("input");
  };
  // Swallow native range events mid-gesture.
  const block = (e) => {
    if (!g || own || e.target !== g.el) return;
    e.stopImmediatePropagation();
    g.el.value = g.v;
  };
  const down = (e) => {
    const el =
      e.pointerType !== "mouse" && e.isPrimary && e.target.closest?.("#demo .track input[type=range]");
    if (el && !el.disabled)
      g = { el, id: e.pointerId, x: e.clientX, y: e.clientY, v: el.value, drag: 0, skip: 0 };
  };
  const move = (e) => {
    if (!g || e.pointerId !== g.id || g.skip) return;
    const dx = Math.abs(e.clientX - g.x),
      dy = Math.abs(e.clientY - g.y);
    if (!g.drag) {
      if (dx > 8 && dx > dy) g.drag = 1;
      else return void (dy > 8 && (g.skip = 1));
    }
    set(e.clientX);
  };
  const end = (e) => {
    if (!g || e.pointerId !== g.id) return;
    if (e.type === "pointerup" && !g.skip) {
      if (!g.drag) set(e.clientX);
      fire("change");
    } else g.el.value = g.v;
    const was = g;
    // Native events can trail pointerup; keep blocking for one task.
    setTimeout(() => g === was && (g = null));
  };
  const on = [
    ["pointerdown", down],
    ["pointermove", move],
    ["pointerup", end],
    ["pointercancel", end],
    ["input", block],
    ["change", block],
  ];
  on.forEach(([t, f]) => doc.addEventListener(t, f, true));
  return () => on.forEach(([t, f]) => doc.removeEventListener(t, f, true));
}
