// Immediate, safe actions for the command menu: only real buttons that are
// visible and enabled in the active panel. Labels are fixed strings, never
// user text. File pickers require a separate explicit choice. No mic, send, share or reset.
const FIXED = [
  ["#v-playBtn", "Play or pause"],
  ["#tx-play", "Play recording"],
  ["#play", "Play voiceover"],
  ["#v-editBtn", "Edit text"],
  ["#tx-edit", "Edit text"],
  ["#tx-edit-cancel", "Cancel edit"],
  ["#v-wavBtn", "Save WAV"],
  ["#tx-readBtn", "Open in Text to Speech"],
  ["#tx-txtBtn", "Save TXT"],
];
const NEXT = { Redact: "Redact transcript", "Sort notes": "Sort notes" };
// Studio exports that only download a file.
const SAVE =
  /^Save ((?:clean|original|shortened|voice|music) WAV|with selected color|TXT|CSV|GIF|JSON|PDF|PNG|SRT|VTT|WAV|transparent PNG|timing TXT|video|clip|frame|all|all as ZIP|full audiobook)$/;
const BAD = /mic|send|share|delete|remove|clear|reset|undo|upload/i;

function usable(b, root) {
  if (!b || b.tagName !== "BUTTON" || !root.contains(b)) return false;
  if (b.disabled || b.getAttribute("aria-disabled") === "true" || b.getAttribute("aria-busy") === "true")
    return false;
  if (b.closest("[hidden],[inert],a,label,dialog:not([open])")) return false;
  if (BAD.test(b.id) || BAD.test(b.getAttribute("aria-label") || "")) return false;
  return b.getClientRects().length > 0 && getComputedStyle(b).visibility !== "hidden";
}

export function actionsFor(panel) {
  const root = panel?.closest?.("main") ? panel : panel?.querySelector?.("main");
  if (!root || root.closest("[hidden],[inert]")) return [];
  const out = [],
    seen = new Set();
  const add = (name, button) => {
    if (seen.has(name) || seen.has(button) || !usable(button, root)) return;
    seen.add(name);
    seen.add(button);
    out.push({ name, button });
  };
  for (const [sel, name] of FIXED) {
    const button = root.querySelector(sel);
    if (!button) continue;
    if (sel === "#tx-edit") add(button.textContent.trim(), button);
    else if (name === "Edit text" && button.textContent.trim() === "Done") add("Finish editing", button);
    else if (sel === "#tx-play" && button.getAttribute("aria-label") === "Pause recording")
      add("Pause recording", button);
    else add(name, button);
  }
  const pick = root.querySelector(".studio .intake button.pick");
  const draft = root.querySelector(".studio .intake textarea");
  if (!draft?.value && !root.querySelector(".studio .filename")?.textContent && pick)
    add(pick.getAttribute("aria-label") || (pick.dataset?.key ? "Choose file" : "Choose a file"), pick);
  if (root.querySelector("#tx-result")?.hidden) add("Choose file", root.querySelector("#tx-pickBtn"));
  for (const b of root.querySelectorAll(".tx-next > button")) {
    const name = NEXT[b.textContent.trim()];
    if (name) add(name, b);
  }
  for (const b of root.querySelectorAll("button.studio-btn, .output .td-keys button")) {
    const label = b.textContent.trim();
    if (SAVE.test(label)) add(label, b);
  }
  return out;
}
