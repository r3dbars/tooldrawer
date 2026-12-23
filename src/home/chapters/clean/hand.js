// A hand on the brush: a mouse or a thumb anywhere on the wave, or the arrow keys. The brush goes where the hand is.
import { clamp, mix } from '../../engine/ease.js';

const MOVED = 5;   // px. Less is a tap, or a thumb that is about to scroll the page.
const FLICK = .8;  // px a millisecond. Let go this fast, and the brush flies on to the end.
const EDGE = 28;   // px at both sides of the screen that a hand can't be expected to reach

// grab(right) when a hand has moved far enough to mean it: does it go to the right? push(x) while it moves, 0 at the left side of the screen and 1 at the right one.
// letGo(flick) after that, where `flick` is 1 or -1 when it was thrown to the right or to the left. tap() for a hand that didn't move. keys(k) for the arrow keys: how much
// they want to be wiped, 0 to 1.
export const makeHand = (S, c, { grab, push, letGo, tap, keys }) => {
  const grip = c.$('.grip'), slider = c.$('.sr');
  let pointer = null, pushing = false, start = 0, high = 0, x = 0, time = 0, speed = 0; // where the pointer went down, its last place and when, and how fast it goes

  grip.addEventListener('pointerdown', e => {
    if (e.button || e.ctrlKey) return;
    pointer = e.pointerId; pushing = false; grip.setPointerCapture(pointer); start = x = e.clientX; high = e.clientY; time = e.timeStamp; speed = 0;
  });
  const up = e => {
    if (e.pointerId !== pointer) return; pointer = null; if (!pushing) return;
    // The browser takes a thumb back when it turns out to scroll the page. Then the brush stays where it is.
    letGo(e.type === 'pointerup' && e.timeStamp - time < 80 && Math.abs(speed) > FLICK ? Math.sign(speed) : 0);
  };
  grip.addEventListener('pointermove', e => {
    if (e.pointerId !== pointer) return;
    const mouse = e.pointerType === 'mouse'; if (mouse && !(e.buttons & 1)) return up(e); // it was let go outside the window
    if (!pushing) {
      const across = Math.abs(e.clientX - start), along = Math.abs(e.clientY - high); // up and down, a thumb scrolls the page. A mouse may pull the brush down from where it lies.
      if (mouse ? Math.max(across, along) < MOVED : across < MOVED || across < along) return;
      // A brush that is picked up where it lies, above the wave, comes from the right. So does one that is pulled straight down.
      pushing = true; grab(e.clientX > start && across * 2 > along && high > grip.getBoundingClientRect().top);
    }
    speed = mix(speed, (e.clientX - x) / Math.max(1, e.timeStamp - time), .4); x = e.clientX; time = e.timeStamp; push(clamp((x - EDGE) / (S.vw - 2 * EDGE)));
  });
  for (const over of ['pointerup', 'pointercancel', 'lostpointercapture']) grip.addEventListener(over, up);
  grip.addEventListener('click', () => { if (!pushing) tap(); });
  slider.addEventListener('input', () => keys(slider.value / 100));

  // The slider says how much is wiped, whoever has the brush.
  let value = -1;
  const tell = k => { const v = Math.round(k * 20) * 5; if (v === value) return; value = v; slider.value = v; slider.setAttribute('aria-valuetext', v + '%'); };
  return { tell, down: () => pointer !== null && pushing };
};
