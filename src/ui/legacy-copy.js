// Copy through a hidden text box, for pages where the browser blocks the
// clipboard API, such as a chat host's frame. Only works during a tap or key
// press. Says whether the browser took the text.
export function legacyCopy(text) {
  const before = document.activeElement, box = document.createElement("textarea");
  box.value = text;
  box.setAttribute("readonly", "");
  box.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none";
  document.body.append(box);
  try {
    box.focus({ preventScroll: true });
    box.select();
    box.setSelectionRange(0, text.length);
    // A dialog can make the box inert while clipboard permission is pending.
    // Copy would then use the selection inside the dialog.
    if (document.activeElement !== box) return false;
    return document.execCommand("copy");
  } finally {
    box.remove();
    before?.focus?.({ preventScroll: true });
  }
}
