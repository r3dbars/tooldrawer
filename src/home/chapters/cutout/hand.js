// The part you can play with. A mouse that brushes past pushes the headphones and a press takes hold of them.
// A finger takes hold by pulling sideways, so that scrolling still works, and a tap is a push. On the keyboard there is a button.
const SIDEWAYS = 8;                                       // px a finger moves before it counts as a pull

// el: what listens. at(e): where the pointer is, in px from the hook. on(p, slack): is that on the headphones. ready(): can they be played with yet.
export const makeHand = ({ el, swing, at, on, ready, redraw }) => {
  const hand = { x: 0, y: 0 };
  let holds = null;                                       // the pointer that has hold of them
  let waits = null;                                       // a finger that is on them, and may still turn out to be scrolling
  let lastX = null;                                       // where the mouse was a moment ago, while it was on them

  const look = cursor => { if (el.style.cursor !== cursor) el.style.cursor = cursor; };
  const take = e => {
    holds = e.pointerId;
    waits = null;
    el.setPointerCapture(holds);
    swing.grab(hand.x, hand.y);
    look('grabbing');
  };
  const letGo = () => {
    if (holds === null) return;
    holds = null;
    swing.drop();
    look('');
    redraw();
  };

  el.addEventListener('pointerdown', e => {
    if (e.button || holds !== null || !ready()) return;
    const finger = e.pointerType === 'touch';
    Object.assign(hand, at(e));
    if (!on(hand, finger ? 20 : 3)) return;
    if (finger) waits = { id: e.pointerId, x: e.clientX };
    else { e.preventDefault(); take(e); }
  });
  el.addEventListener('pointermove', e => {
    if (holds !== null && e.pointerId !== holds) return;
    Object.assign(hand, at(e));
    if (holds !== null) { redraw(); return; }
    if (e.pointerType === 'touch') {
      if (waits?.id === e.pointerId && Math.abs(e.clientX - waits.x) > SIDEWAYS) take(e);
      return;
    }
    const touching = ready() && on(hand, 3);
    look(touching ? 'grab' : '');
    if (touching && lastX !== null) swing.brush(hand.x - lastX, hand.y);
    lastX = touching ? hand.x : null;
  });
  el.addEventListener('pointerup', e => {
    if (waits?.id === e.pointerId) { waits = null; swing.push(hand.x < 0 ? -1.3 : 1.3); }
    letGo();
  });
  el.addEventListener('pointercancel', () => { waits = null; letGo(); });
  // A finger belongs to the picture until we take it over, so the picture losing it doesn't count.
  el.addEventListener('lostpointercapture', e => { if (e.target === el) { waits = null; letGo(); } });
  el.addEventListener('pointerleave', () => { lastX = null; if (holds === null) look(''); });
  return { hand, letGo };
};
