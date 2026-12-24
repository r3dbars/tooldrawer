// What you do in the open drawer before you choose: point at a tool, slide a finger over them, walk along with the keys.
// The one you are at is picked up, the lamp comes to it, and it has a very quiet note of its own.
// D is the drawer, see index.js.
import { clamp } from '../../engine/ease.js';

// How loud each note is. A low one needs more to sound the same.
const LOUD = [.14, .12, .09, .07, .06, .06, .055, .055];
// Nobody can point with a finger. So on a touch screen, the first time, the tools show by themselves what they do, one after the other.
// When that begins, how much later each next one starts, and how long it is held. In ms.
const FIRST = 1150, APART = 110, LONG = 1130;

export const makeHands = D => {
  const { drawer, links, tools } = D;
  let show = D.still || !matchMedia('(hover:none)').matches ? null : 0; // how far that show is, or null when it is over

  const hold = (i, on) => {
    if (!tools.hold(i, on)) return;
    D.tray.aim(on ? D.size.lamps[i] : undefined);
    if (on) D.sound.ui('note', { n: i, v: LOUD[i], pan: D.pan(i) });
    D.wake();
  };

  /* ---------- with the keyboard ---------- */
  // Goes to a tool. The browser may not scroll the page for it. In a very low window the tray itself scrolls.
  const reach = a => {
    if (!a) return;
    a.focus({ preventScroll: true });
    const { offsetTop: top, offsetHeight: high } = a.parentElement;
    drawer.scrollTop = clamp(drawer.scrollTop, top + high + 8 - drawer.clientHeight, top);
  };
  const KEYS = {
    ArrowRight: i => i + 1, ArrowLeft: i => i - 1, ArrowDown: i => i + D.size.cols, ArrowUp: i => i - D.size.cols,
    Home: () => 0, End: () => links.length - 1,
  };
  // All of these would scroll the page, and that shuts the drawer. Space opens a tool, like Enter.
  // The directory follows the animated slots in native tab order.
  const catalog = drawer.querySelector('.catalog');
  drawer.addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const i = links.indexOf(e.target), to = KEYS[e.key];
    if (e.key === 'Tab' && (e.shiftKey ? i === 0 : e.target === catalog)) {
      e.preventDefault();
      D.button.focus();
      return;
    }
    if (i < 0) return;
    if (!to && e.key !== ' ') return;
    e.preventDefault();
    if (to) reach(links[to(i)]); else if (!e.repeat) links[i]?.click();
  });

  /* ---------- with a mouse, a pen or a finger ---------- */
  // The tray comes out under the pointer that pressed "Open", or that just lies there. Nothing is picked up before that pointer has really moved.
  const same = e => D.far(e) < 4;
  links.forEach((a, i) => {
    for (const n of ['pointermove', 'pointerdown']) a.addEventListener(n, e => { if (!same(e)) hold(i, true); });
    a.addEventListener('pointerleave', () => hold(i, false));
    a.addEventListener('focus', () => { if (a.matches(':focus-visible')) hold(i, true); });
    a.addEventListener('blur', () => hold(i, false));
  });
  // A finger picks up one tool after the other, like a pointer. Browsers would tie it to the one it touched first.
  let pressedWith = ''; // a mouse, a finger or a pen. Safari doesn't say so with the click
  drawer.addEventListener('pointerdown', e => {
    pressedWith = e.pointerType;
    if (show !== null) { show = null; tools.letGo(); }
    if (e.target.hasPointerCapture(e.pointerId)) e.target.releasePointerCapture(e.pointerId);
  }, true);
  // Press again with a mouse that hasn't moved since "Open", and that means "Close".
  drawer.addEventListener('click', e => {
    if (!e.detail || pressedWith !== 'mouse' || !same(e)) return;
    e.preventDefault();
    e.stopPropagation();
    D.shut(e);
  }, true);

  return {
    reach,
    // The drawer shuts. If you have seen some of the show, it doesn't come back.
    letGo() {
      if (show !== null) show = show > FIRST ? null : 0;
      tools.letGo();
      D.tray.aim();
    },
    // One frame of the show. Returns whether it is still on.
    step(ms) {
      if (show === null || !D.open) return false;
      show += ms;
      links.forEach((_, i) => {
        const t = show - FIRST - i * APART, on = t > 0 && t < LONG;
        if (tools.hold(i, on) && on) D.tray.aim(D.size.lamps[i]);
      });
      if (show < FIRST + (links.length - 1) * APART + LONG) return true;
      show = null;
      D.tray.aim();
      return false;
    },
  };
};
