// Whoever looks into enough of the drawers has earned a note. It is in the first empty one from then on. Enough is four drawers without a label. On a
// phone only one of all of them is empty, so there every drawer counts, and the third one is enough.
const ENOUGH = 4, FEW = 3;

// `changed` is called when a drawer has something else in it than before.
export const makeNote = (c, drawers, changed) => {
  const note = c.$('[role=group]>.note'), seen = new Set();
  c.el.addEventListener('slot', e => {
    const d = drawers.find(d => d.el === e.target), few = drawers.filter(d => d.on && d.empty).length === 1;
    if (!d.open || d.label && !few || !note.hidden) return;
    seen.add(d);
    if (seen.size < (few ? FEW : ENOUGH) || !d.empty) return;
    note.hidden = false;
    d.tray.querySelector('.body').replaceChildren(note);
    d.find = note;
    changed();
  });
};
