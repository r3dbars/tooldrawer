const footer = document.getElementById("standaloneBar");
const cache = footer.querySelector(".sb-left");
let help, dialog;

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
