// Small pieces of the turn list and the speaker cards: a speaker the model missed, two
// speakers with one name, and the stop mark on the playing turn.
// No default exports.
import { button, el } from "../controls.js";
import { control } from "../../ui/metrics.js";
import { SPEAKER_PALETTE } from "./core.js";
import { SAMPLE_MARK } from "./view.js";

export const SOMEONE_ELSE = "someone-else";

/**
 * A speaker the model missed, for one turn. Takes the next free number and colour, and joins
 * both sets of rows, so words added later keep them. One added before and left without a turn
 * is used again. Returns new `rows`, so Undo can put the old ones back.
 */
export function withSomeoneElse(rows, { renames, merges }, speakers) {
  const edited = new Set([...Object.keys(renames), ...Object.entries(merges).flat()]);
  const known = [...rows.detected.speakers, ...rows.shown.speakers];
  const taken = (id, label) => edited.has(id) || known.some((s) => s.id === id && !s.added) ||
    speakers.some((s) => s.id === id || s.label === label);
  let n = 1;
  while (taken(`speaker_${n}`, `Speaker ${n}`)) n++;
  const id = `speaker_${n}`;
  const color = SPEAKER_PALETTE.find((c) => !speakers.some((s) => s.color === c)) ?? SPEAKER_PALETTE[0];
  const join = (result) => ({
    ...result,
    speakers: [...result.speakers.filter((s) => s.id !== id), { id, label: `Speaker ${n}`, color, added: true }],
  });
  return { id, rows: { detected: join(rows.detected), shown: join(rows.shown) } };
}

// The first speakers who share a name, or []. Capitals and outer spaces do not count.
export function sameName(speakers) {
  const key = (s) => s.label.trim().toLowerCase();
  for (const first of speakers) {
    const same = speakers.filter((s) => key(s) === key(first));
    if (same.length > 1) return same;
  }
  return [];
}

// Resolves once no finger or mouse button is down and `busy` is over. A press that began
// on a key must also end on it, so nothing may move in between.
let pressed = false;
if (typeof document !== "undefined") {
  const on = (type, fn) => document.addEventListener?.(type, fn, true);
  on("pointerdown", () => { pressed = true; });
  for (const end of ["pointerup", "pointercancel", "change"]) on(end, () => { pressed = false; });
  // An open menu can keep the release to itself.
  on("pointermove", (e) => { if (!e.buttons) pressed = false; });
}
export async function afterPress(busy = () => false, signal) {
  do await new Promise((done) => setTimeout(done, 60));
  while (!signal?.aborted && (pressed || busy()));
}

/** The line under the speaker cards when two share a name. `merge` gets them, first one first. */
export function sameNameRow(ctx, merge) {
  const row = el("div", "is-same");
  const text = el("span");
  text.setAttribute("role", "status");
  let same = [];
  const key = button("Merge them", () => {
    if (same.length < 2) return;
    control("studio.merge_same", { tool: ctx.tool?.id });
    merge(same);
  });
  row.append(text, key);
  const sync = (speakers) => {
    same = sameName(speakers);
    row.hidden = !same.length;
    const words = same.length ? `${same.length === 2 ? "Two" : same.length} speakers are called ${same[0].label}.` : "";
    if (text.textContent !== words) text.textContent = words;
  };
  return { row, key, sync };
}

/** The playing turn wears the same stop mark as a speaker's sample. Its row takes the tap. */
export function stopMark(turnsContainer) {
  const mark = el("span", "is-turn-stop");
  mark.innerHTML = SAMPLE_MARK;
  mark.setAttribute("aria-hidden", "true");
  let row = null;
  let play = null;
  const playLabel = (btn) => {
    const label = `${btn === play ? "Stop" : "Play"} ${btn.dataset.speaker} at ${btn.dataset.startClock || ""}`;
    if (btn.getAttribute("aria-label") !== label) btn.setAttribute("aria-label", label);
  };
  // `turnId` is the turn that is playing, or null.
  const sync = (turnId) => {
    if (!row || row.dataset.turnId !== turnId || !turnsContainer.contains(row)) {
      const next = turnId ? [...turnsContainer.querySelectorAll(".is-turn")].find((r) => r.dataset.turnId === turnId) ?? null : null;
      if (next) next.append(mark);
      else if (row) mark.remove();
      row = next;
    }
    const last = play;
    play = row?.querySelector(".is-turn-play") ?? null;
    for (const btn of new Set([last, play])) if (btn) playLabel(btn);
  };
  return { sync, playLabel };
}
