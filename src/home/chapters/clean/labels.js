// What stands under the wave: one label for the noise, one for what is clean, and between them a line that says that the brush is yours.
import { toward } from './moves.js';

export const makeLabels = (S, c) => {
  const tags = c.$('.tags'), before = c.$('.before'), after = c.$('.after'), tip = c.$('.tip'), shown = { before: 0, after: 0, tip: 0 };
  S.dissolve(after, .5); // the first one on a page takes 50 ms or more to make its patterns, and the middle of a stroke is no moment for that
  let turned = false, was = 0;
  // share: how much of the voice is clean. right: is that the left part of it, because the brush goes to the right? free: does the brush lie there for somebody to take it?
  return (share, right, free, dt) => {
    // Each label stands on the side that it talks about. When they change places, they appear there anew.
    if (right !== turned) { tags.classList.toggle('turned', turned = right); shown.before = shown.after = 0; }
    const back = was - share > dt * 2; was = share; // the noise rolls back in. Then nothing will be clean in a moment.
    const show = (name, el, on, time) => S.dissolve(el, shown[name] = toward(shown[name], on ? 1 : 0, dt / time));
    show('before', before, share < .9, .2); show('after', after, share > .3 && !back, .2); show('tip', tip, free, .25);
  };
};
