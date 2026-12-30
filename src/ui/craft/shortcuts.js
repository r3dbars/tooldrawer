// Shortcuts the active panel supports. The parent adds the shared ⌘K and Esc.
const PLAY = ["Space", "Play or pause"];
const MAP = {
  voice: [
    PLAY,
    ["← →", "Back or forward 5 seconds"],
    ["⌘ or Ctrl Enter", "Play edited text"],
    ["Esc", "Done editing text"],
    ["← → Home End", "Choose a voice"],
    ["Enter", "Play from a sentence"],
  ],
};
for (const id of ["transcribe", "clean-audio", "edit-video", "add-captions", "reframe-video", "find-moments", "identify-speakers", "remove-music"])
  MAP[id] = [PLAY];

export function shortcutsFor(panel) {
  return MAP[panel] || [];
}

// A key hint as aria-keyshortcuts: "⌘ K" -> "Meta+K", "Ctrl K" -> "Control+K".
export const ariaKeys = (keys) =>
  keys.split(" ").map((k) => ({ "⌘": "Meta", Ctrl: "Control", "⇧": "Shift" })[k] || k).join("+");
