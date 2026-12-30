// A fast failure can finish before the browser blurs an inert control.
// Leave a new choice and a background chat panel alone.
export function focusIfLost(target, previous, options) {
  const active = document.activeElement;
  if (target && (active === document.body || previous && active === previous) && document.hasFocus()) target.focus(options);
}

// Back may recreate the document. Keep only the public tool ID on the entry
// we are leaving, never the search or the position of a possibly reordered row.
export function rememberReturnTool(id) {
  try {
    const { tdReturnTool, ...state } = history.state ?? {};
    if (id) state.tdReturnTool = id;
    else if (!tdReturnTool) return;
    history.replaceState(state, "");
  } catch {}
}

export function restoreToolFocus(cards, { traversal, previous }) {
  const id = history.state?.tdReturnTool;
  // A cached page keeps the navigation timing of its original load.
  if (!id) return;
  try {
    if (!traversal && performance.getEntriesByType("navigation")[0]?.type === "reload") return;
  } catch { /* Missing navigation timing must not interrupt startup. */ }
  const card = [...cards].find(el => el.dataset.tool === id);
  if (!card) return;
  requestAnimationFrame(() => {
    if (!card.hidden && history.state?.tdReturnTool === id) focusIfLost(card, previous);
  });
}
