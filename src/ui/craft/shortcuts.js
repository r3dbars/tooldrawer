// Shortcuts the active panel's own handlers support. The parent adds the shared ⌘K and Esc.
const TEXT = [["Esc", "Cancel transcript edits"], ["⌘ or Ctrl Enter", "Save transcript edits"]];
const MAP = {
  voice: [
    ["Space", "Play or pause"],
    ["← →", "Back or forward 5 seconds"],
    ["⌘ or Ctrl Enter", "Play edited text"],
    ["Esc", "Done editing text"],
    ["← → Home End", "Choose a voice"],
    ["Enter", "Play from a sentence"],
  ],
  youtube: TEXT,
};

export function shortcutsFor(panel) {
  return (MAP[panel] || []).map(([keys, label]) => [keys, label]);
}

// A key hint as aria-keyshortcuts: "⌘ K" -> "Meta+K", "Ctrl K" -> "Control+K".
export const ariaKeys = (keys) =>
  keys.split(" ").map((k) => ({ "⌘": "Meta", Ctrl: "Control", "⇧": "Shift" })[k] || k).join("+");
