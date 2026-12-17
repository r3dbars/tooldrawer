import { reportError } from "./metrics.js";

export async function copySetupText(text, scope) {
  try {
    if (navigator.clipboard && isSecureContext) return await navigator.clipboard.writeText(text);
  } catch (err) {
    // Try the selection fallback before asking for a manual copy.
    reportError("output", err);
  }
  const active = document.activeElement;
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.cssText = "position:fixed;top:-1000px;opacity:0";
  scope.appendChild(ta);
  try {
    ta.select();
    if (!document.execCommand("copy")) throw new Error("copy failed");
  } catch (err) {
    reportError("output", err);
    throw err;
  } finally {
    ta.remove();
    active?.focus?.({ preventScroll: true });
  }
}
