// What has been cut, and how to take it back. No page and no video in here.
import { keptRanges, keptLength } from "./cuts.js";

export function createEdits(pieces, length) {
  const done = [], undone = [];
  let group = 0, kept = keptRanges(pieces, length);
  const snapshot = () => pieces.map(piece => piece.cut || 0);

  // Returns how many words and pauses changed, or null when nothing did. Pieces
  // cut together share a number, so one click can put the whole run back.
  // Pieces already cut keep theirs unless `joins` picks them.
  function change(test, value, joins) {
    const before = snapshot();
    let words = 0, pauses = 0;
    pieces.forEach((piece, i) => {
      if (!!piece.cut === !!value || !test(piece, i)) return;
      piece.cut = value;
      if (piece.pause) pauses++;
      else words++;
    });
    if (!words && !pauses) return null;
    if (joins) pieces.forEach((piece, i) => { if (piece.cut && joins(piece, i)) piece.cut = value; });
    done.push(before);
    undone.length = 0;
    kept = keptRanges(pieces, length);
    return { words, pauses };
  }
  function travel(from, to) {
    if (!from.length) return false;
    to.push(snapshot());
    from.pop().forEach((cut, i) => { pieces[i].cut = cut; });
    kept = keptRanges(pieces, length);
    return true;
  }
  const between = (first, last) => (_, i) => i >= first && i <= last;
  // The neighbours cut together with piece `i`, as [first, last].
  function run(i) {
    const { cut } = pieces[i];
    let first = i, last = i;
    while (pieces[first - 1]?.cut === cut) first--;
    while (pieces[last + 1]?.cut === cut) last++;
    return [first, last];
  }
  // Pieces `i` and `i + 1` went together, and so did the margin of a pause between them.
  const tied = i => !!pieces[i]?.cut && pieces[i].cut === pieces[i + 1]?.cut && !!(pieces[i].pause || pieces[i + 1].pause);

  const removeFillers = () => change(piece => piece.filler, ++group);
  const shortenPauses = () => change(piece => piece.pause && !piece.manual, ++group);

  return {
    pieces, length,
    get kept() { return kept; },
    get now() { return keptLength(kept); },
    get canUndo() { return done.length > 0; },
    get canRedo() { return undone.length > 0; },
    get changed() { return pieces.some(piece => piece.cut); },
    // Slivers of room tone can outlive every word. That is not a video to save.
    get empty() { return !kept.length || !pieces.some(piece => !piece.pause && !piece.cut); },
    fillers: () => pieces.filter(piece => piece.filler),
    // A pause where the picture changes waits for a person to decide.
    pauses: () => pieces.filter(piece => piece.pause && !piece.manual),
    isCut: (first, last = first) => pieces.slice(first, last + 1).every(piece => piece.cut),
    // One selection is one cut, including any fillers and pauses in it that were
    // already gone. Otherwise their margins would stay behind as flashes. An earlier
    // cut that reaches past the selection joins whole, so its own margins stay gone.
    cut(first, last = first) {
      const from = tied(first - 1) ? run(first)[0] : first, to = tied(last) ? run(last)[1] : last;
      return change(between(first, last), ++group, between(from, to));
    },
    putBack: (first, last = first) => change(between(first, last), 0),
    // Put back everything that was cut together around piece `i`.
    putBackRun: i => change(between(...run(i)), 0),
    removeFillers, shortenPauses,
    // Both cleanups as one undo step. They stay two cuts, so the beat between an um
    // and the pause beside it survives, exactly as when they are made one by one.
    cleanUp() {
      const fillers = removeFillers(), pauses = shortenPauses();
      if (fillers && pauses) done.pop();
      return fillers && pauses ? { words: fillers.words + pauses.words, pauses: fillers.pauses + pauses.pauses } : fillers ?? pauses;
    },
    undo: () => travel(done, undone),
    redo: () => travel(undone, done),
  };
}

// Every edit a command asked for, on fresh `edits`. `cuts` holds the [first, last]
// positions somebody chose. They go last, so one that covers an um or a pause
// already cut takes the margins between them too, as it does in the editor.
export function applyEdits(edits, { removeFillers, shortenPauses, cuts = [] }) {
  const { words: fillerCuts, pauses: pauseCuts } = (removeFillers && shortenPauses ? edits.cleanUp()
    : removeFillers ? edits.removeFillers()
    : shortenPauses ? edits.shortenPauses() : null) ?? { words: 0, pauses: 0 };
  let chosenWords = 0;
  for (const [first, last] of cuts) chosenWords += edits.cut(first, last)?.words ?? 0;
  return { fillerCuts, pauseCuts, chosenWords };
}
