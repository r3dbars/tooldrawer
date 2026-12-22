// What has been cut, and how to take it back. No page and no video in here.
import { keptRanges, keptLength } from "./cuts.js";

export function createEdits(pieces, length) {
  const done = [], undone = [];
  let group = 0, kept = keptRanges(pieces, length);
  const snapshot = () => pieces.map(piece => piece.cut || 0);

  // Returns how many words and pauses changed, or null when nothing did. Pieces
  // cut together share a number, so one click can put the whole run back.
  function change(test, value) {
    const before = snapshot();
    let words = 0, pauses = 0;
    pieces.forEach((piece, i) => {
      if (!!piece.cut === !!value || !test(piece, i)) return;
      piece.cut = value;
      if (piece.pause) pauses++;
      else words++;
    });
    if (!words && !pauses) return null;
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
    cut: (first, last = first) => change(between(first, last), ++group),
    putBack: (first, last = first) => change(between(first, last), 0),
    // Put back everything that was cut together around piece `i`.
    putBackRun(i) {
      const { cut } = pieces[i];
      let first = i, last = i;
      while (pieces[first - 1]?.cut === cut) first--;
      while (pieces[last + 1]?.cut === cut) last++;
      return change(between(first, last), 0);
    },
    removeFillers: () => change(piece => piece.filler, ++group),
    shortenPauses: () => change(piece => piece.pause && !piece.manual, ++group),
    undo: () => travel(done, undone),
    redo: () => travel(undone, done),
  };
}
