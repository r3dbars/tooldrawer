// A mouse, a finger or a keyboard on the tag. Tells a press from a drag.
// down: something touches it. held: something drags it. x and y: where on the screen that is.
// press(x) is called for a press at x, and with null when it came from a keyboard. fling(v) is called when a drag ends, with its speed in px a second.
const RECENT = 80; // ms. Only the last bit of a drag counts for its speed. A finger that stood still for longer than this has none.

export const watchHand = (el, { press, fling }) => {
  const h = { down: false, held: false, x: 0, y: 0 };
  let id = null, startX = 0, startY = 0, trail = [], dragged = false;

  const follow = e => {
    h.x = e.clientX; h.y = e.clientY;
    trail.push({ x: h.x, t: e.timeStamp });
  };
  // A mouse may pull it any way. A finger has to go sideways first, because up and down is for scrolling.
  const pulls = e => {
    const x = Math.abs(h.x - startX), y = Math.abs(h.y - startY);
    return e.pointerType === 'mouse' ? Math.hypot(x, y) > 6 : x > Math.max(8, y);
  };
  const speed = now => {
    const recent = trail.filter(p => now - p.t < RECENT), first = recent[0], last = recent.at(-1);
    return recent.length > 1 ? (last.x - first.x) / Math.max(8, last.t - first.t) * 1000 : 0;
  };
  // Only lifting the finger or the button can throw it. When the browser takes the finger away to scroll, the tag swings back and that's all.
  const end = e => {
    if (e.pointerId !== id) return;
    if (h.held) fling(e.type === 'pointerup' ? speed(e.timeStamp) : 0);
    id = null; h.down = h.held = false;
  };

  el.addEventListener('pointerdown', e => {
    if (id !== null || e.button) return;
    id = e.pointerId; startX = e.clientX; startY = e.clientY; trail = []; dragged = false; h.down = true; follow(e);
    el.setPointerCapture(id); // from now on we hear everything it does, also when it lets go somewhere else
  });
  el.addEventListener('pointermove', e => {
    if (e.pointerId !== id) return;
    if (e.pointerType === 'mouse' && !e.buttons) return end(e); // it let go where we couldn't hear it, behind another window for example
    follow(e);
    if (pulls(e)) h.held = dragged = true;
  });
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(name, end);
  // What counts as a press is up to the browser: a finger that only stops a moving page doesn't, for example. A click without a count comes from a keyboard or a screen reader.
  el.addEventListener('click', e => {
    if (!e.detail) press(null);
    else if (!dragged) press(e.clientX);
  });
  return h;
};
