import { sheetOpened } from "../sheet-back.js";

export const cross = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
const footer = document.getElementById("standaloneBar");
const cache = footer.querySelector(".sb-left");
let help, dialog, closed, loadSteps;

// A task has its own article. Fetch the separate tool instructions only
// when someone asks for them, whether from the footer or the Actions menu.
export function openHelp() {
  loadSteps?.();
  loadSteps = null;
  dialog.showModal();
  closed = sheetOpened(() => dialog.close());
}

function showHelpButton(guide) {
  if (!dialog) {
    help = document.createElement("button");
    help.type = "button";
    help.className = "sb-link";
    help.textContent = "How it works";
    help.setAttribute("aria-haspopup", "dialog");
    dialog = document.createElement("dialog");
    dialog.id = "tx-help";
    dialog.setAttribute("aria-label", help.textContent);
    dialog.setAttribute("closedby", "any");
    dialog.innerHTML = `
      <form method="dialog"><button class="x-btn" aria-label="Close" autofocus>${cross}</button></form>`;
    help.onclick = () => {
      // A click may leave focus elsewhere. Give the dialog its return target for Escape.
      help.focus({ preventScroll: true });
      openHelp();
    };
    dialog.addEventListener("close", () => closed?.());
    // The first heading sits beside Close. Once it has gone, Close gets a strip that text passes under.
    dialog.addEventListener("scroll", () => dialog.classList.toggle("scrolled", dialog.scrollTop > 24), { passive: true });
    footer.before(dialog);
  }
  if (dialog.contains(guide)) return;
  // Moving it would drop the keyboard's place.
  if (footer.firstElementChild !== help) footer.prepend(help);
  dialog.querySelector("form").after(guide);
  dialog.append(cache);
}

// Keep the original guide and cache controls, including their event handlers,
// when switching between tools or using browser history.
export function layoutGuide(id, guide, load) {
  loadSteps = load;
  if (["voice", "transcribe", "clean-audio", "cutout", "upscale", "edit-video", "add-captions", "reframe-video", "find-moments", "identify-speakers", "remove-music"].includes(id) && !guide.hidden) {
    showHelpButton(guide);
    return;
  }
  if (dialog?.contains(guide)) {
    dialog.close();
    dialog.before(guide);
    help.replaceWith(cache);
  }
}
