// What he says. On a wide screen it is one sheet, standing in front of the open drawer. In a tall window it is two: the greeting over his head,
// and the letter, which comes up from below like the rest of the page while he stands still, and stops under the box.
// Going out, a sheet goes under the header (that is in style.css), and the greeting pops.
import { clamp, span } from '../../engine/ease.js';
import { dot, onChange, passed, within } from './page.js';
import { GROW, HELLO, LETTER } from './scene.js';

const TAIL = 60, AT = 105; // where the tail beside his mouth ends, in his pixels above the box, and the one over his head, from his left side: as in style.css
// The greeting goes in three steps when it gets to the header, and comes back when the page does. A step takes so many seconds, or fewer if the page has moved so many px.
const POPS = .07, AWAY = 16;
const PEEKS = 44; // so many px of the letter show under the box when he has said hi

export const makeSpeech = (S, c) => {
  const says = c.$('.says'), place = c.$('.place'), hello = c.$('.hello'), greeting = c.$('h2'), letter = c.$('.letter'), set = onChange();
  let left = 3; // steps of the greeting that are left

  // What he hasn't said yet can't be seen or clicked. But the words are there for the Tab key and for a screen reader.
  const say = (name, el, k) => {
    S.dissolve(el, Math.max(k, 1 / 32)); // at 0 it would hide them from everybody
    set(name, k > 0, on => {
      el.style.opacity = on ? '' : 0;
      el.style.pointerEvents = on ? '' : 'none';
    });
  };

  return {
    // The sheets and their tails start and end on whole pixels of the screen, or their steps have soft edges. (A transform can't do that: the browser rounds before it applies one.)
    // Where the window is so low that the one sheet would begin under the header, it stands lower, further in front of the drawer. side is his left side.
    sharpen(tall, roof, px, side) {
      const d = devicePixelRatio || 1, up = v => Math.ceil(v * d - .01) / d;
      for (const el of [says, hello, letter]) for (const name of ['margin', 'left', 'top', 'right', 'bottom', 'width', 'height']) el.style[name] = '';
      letter.style.translate = 'none';
      set('late', null, () => {}); // forget it, so that the next frame moves it to its place
      const lay = (el, lowest = 0) => {
        const r = within(c.pin, el), x = dot(r.x), y = dot(Math.max(r.y, lowest)), h = up(r.h);
        Object.assign(el.style, { left: x + 'px', top: y + 'px', right: 'auto', bottom: 'auto', width: up(r.w) + 'px', height: h + 'px' });
        return { x, right: x + r.w, low: y + h };
      };
      const box = within(c.pin, place);
      if (tall) {
        // The letter is in the flow of the page, and so is the strip that it goes under. So their parent is laid for both.
        const r = within(c.pin, letter), bubble = lay(hello);
        Object.assign(says.style, { margin: `${dot(r.y)}px 0 0 ${dot(r.x)}px`, width: up(r.w) + 'px' });
        letter.style.height = up(r.h) + 'px';
        hello.style.setProperty('--at', dot(Math.min(side + AT * px, bubble.right - 24 * px)) - bubble.x + 'px');
      } else says.style.setProperty('--low', lay(says, roof).low - dot(box.y - TAIL * px) + 'px');
    },

    // In a tall window: the letter is in its place at once.
    arrive() { letter.style.translate = 'none'; },

    // k: how far the scene is. past: how far the poster has moved up since it was let go. roof: the lower edge of the header. px: the size of one of his pixels. act: what a poke does to it.
    draw(f, { k, past, roof, px, tall, act }) {
      say('hello', greeting, span(k, ...HELLO));
      say('letter', letter, span(k, ...LETTER));

      // The last seven steps of a sheet go under the header at once: with less than that its upper and lower corners would cut into each other.
      const step = 3 * px, sheet = f.box(tall ? letter : says);
      set('gone', sheet.y + sheet.h - past < roof + 7 * step, on => { says.style.clipPath = on ? 'circle(0)' : ''; });

      if (tall) {
        const steps = f.dt / POPS + Math.abs(f.vel) * f.dt / AWAY;
        left = f.still ? 3 : clamp(left + (past > Math.max(0, f.box(hello).y + 12 - roof) ? -steps : steps), 0, 3);
        set('size', Math.min(passed(k, GROW), act.words, Math.ceil(left)), n => { says.dataset.size = n; });
        // While he stands still, the letter climbs from the lower edge of the window to its place. It shows a little from the start, so that you see there is more to come.
        set('late', dot(Math.max(0, S.vh - PEEKS - f.box(letter).y) * (1 - f.p)), y => { letter.style.translate = `0 ${y}px`; });
        return;
      }
      set('size', passed(k, GROW), n => { says.dataset.size = n; });
      // Which tail the one sheet has: to his mouth, down to the box while he is in it, or none, because its place is under the header.
      const mouth = f.box(place).y - TAIL * px - 4 * step - past;
      set('tail', mouth < roof + 3 * step ? 'none' : act.inside ? 'box' : 'mouth', to => { says.dataset.tail = to; });
    },
  };
};
