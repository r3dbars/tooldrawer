// Types the lines, letter by letter, behind an orange caret. The text is in the page from the start, so it can be read out, searched and copied. It just can't be seen yet.
const SWEEP = 900; // letters a second, when somebody presses or leaves and the rest has to be there at once

export const makeTypist = c => {
  const paper = c.$('.words'), caret = c.$('.caret'), range = document.createRange(); let count = 0;
  // `at` is how many letters are typed before this word, spaces included. `edges` is where each of its letters begins and the last one ends, in px from the corner of the lines.
  const words = c.$$('.words span').map(el => { const at = count, long = el.textContent.length; count += long + 1; return { el, at, long, edges: [], y: 0, shown: long }; });
  const me = { all: count - 1 }; let typed = 0, was = -1, busy = false;

  // Once for every size of the window, never in a frame.
  me.measure = () => {
    const corner = paper.getBoundingClientRect(); was = -1;
    for (const w of words) {
      const box = w.el.getBoundingClientRect(), letters = w.el.firstChild; w.y = box.top - corner.top; w.edges = [box.left - corner.left]; range.setStart(letters, 0);
      for (let i = 1; i <= w.long; i++) { range.setEnd(letters, i); w.edges.push(range.getBoundingClientRect().right - corner.left); }
    }
  };
  // `now`: without the sweep.
  me.show = (letters, dt, now) => {
    typed = now ? letters : Math.min(letters, typed + SWEEP * dt); const n = Math.floor(typed), typing = n !== was;
    if (typing !== busy) { busy = typing; caret.classList.toggle('busy', busy); }
    if (!typing) return; was = n;
    for (const w of words) {
      const shown = Math.max(0, Math.min(w.long, n - w.at)); if (n >= w.at && n <= w.at + w.long) caret.style.transform = `translate(${w.edges[shown].toFixed(1)}px,${w.y.toFixed(1)}px)`;
      if (shown === w.shown) continue; w.shown = shown;
      w.el.style.opacity = shown ? '' : 0; w.el.style.clipPath = shown && shown < w.long ? `inset(-9px ${(w.edges[w.long] - w.edges[shown]).toFixed(1)}px -9px -9px)` : '';
    }
  };
  return me;
};
