import { showResultExample } from "./result-examples.js";
// Keep the full guide available without JS. Fold the longer instructions below the tool once it loads.
function foldGuide(guide) {
  const heading = guide.querySelector(":scope > h2");
  if (!heading) return;
  const details = document.createElement("details");
  const summary = document.createElement("summary");
  summary.append(heading);
  details.append(summary, ...guide.childNodes);
  guide.append(details);
}

const footer = document.getElementById("standaloneBar");
const cache = footer.querySelector(".sb-left");
let help, dialog, storage;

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
      <form method="dialog"><button aria-label="Close" autofocus>×</button></form>
      <p>Clearing the cache removes downloaded files for all ToolDrawer tools. They’ll download again when needed.</p>`;
    help.onclick = () => dialog.showModal();
    footer.before(dialog);
  }
  footer.prepend(help);
  dialog.querySelector("form").after(guide);
  dialog.append(cache);
}

// Keep the original guide and cache controls, including their event handlers,
// when switching between tools or using browser history.
export function layoutGuide(id, guide) {
  showResultExample(id);
  if ((id === "transcribe" || id === "clean-audio") && !guide.hidden) {
    storage?.remove();
    showHelpButton(guide);
    return;
  }
  if (dialog?.contains(guide)) {
    dialog.close();
    dialog.before(guide);
    help.replaceWith(cache);
  }
  if (["voice", "youtube", "cutout", "upscale"].includes(id)) {
    foldGuide(guide);
    if (!storage) {
      storage = document.createElement("details");
      storage.innerHTML = "<summary>Storage</summary>";
    }
    storage.open = false;
    if (!storage.contains(cache)) {
      cache.replaceWith(storage);
      storage.append(cache);
    }
  } else if (storage?.contains(cache)) {
    storage.replaceWith(cache);
  }
}
