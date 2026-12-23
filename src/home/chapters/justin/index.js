// The chat box asks who made this. The drawer opens, he pops up, says hi and waves. Then it is quiet, and you read.
// On the way out the header is a ceiling: he waves goodbye, looks up, ducks, and the drawer shuts over his hair.
import { back, clamp, hump, span } from '../../engine/ease.js';
import { makeDrawer } from './drawer.js';
import { ROWS, makeHim, pop } from './him.js';
import { dot, onChange, within } from './page.js';
import { makePoke } from './poke.js';
import { END, GROW, JUMP, LAND, OPEN, POP, SEND, makeScene } from './scene.js';
import { makeSpeech } from './speech.js';
import { makeWave } from './wave.js';

const HAIR = 20; // px of his hair that go into the shade under the header. It is dark enough for that.
const BYE = 120; // so many px before the header touches him, he starts to wave goodbye

export default (S, c) => {
  const place = c.$('.place'), box = c.$('.box'), caret = c.$('.caret'), send = c.$('.send'), hole = c.$('.hole'), set = onChange();
  const scene = makeScene(S, c), poke = makePoke(S), him = makeHim(S, c), wave = makeWave(), speech = makeSpeech(S, c);
  let tall = false, roof = 0;         // which of the two posters it is, and where the shade under the header ends
  let px = 3, left = 0;               // the size of one of his pixels, and his left side
  let off = 0, base = 0;              // how far that is from where the layout has it, and the lower edge of the hole in the layout
  let drawer = null, size = '', k = 0; // k: how far the scene is
  let stands = false;                  // he is all the way up and has said everything

  c.onsize = f => {
    const css = getComputedStyle(c.el), number = name => parseFloat(css.getPropertyValue(name)), d = devicePixelRatio || 1;
    const high = parseFloat(getComputedStyle(c.pin).minHeight); // 100svh, so that nothing changes when a phone folds up its address bar
    tall = number('--tall') > 0;
    roof = number('--roof');

    // One pixel of the drawing is a whole number of real pixels, so that he is never blurred. In a tall window everything down to the box has to fit:
    // try it with pixels that are much too big, and take off what sticks out.
    let want = Math.min(S.vw / 100, high * .016) / 4.8, fits = 9;
    if (tall) {
      want = clamp(Math.min(S.vw * .0054, high * .00345), 1.6, 3.4) - .12;
      c.el.style.setProperty('--px', fits + 'px');
      fits -= (place.offsetTop + place.offsetHeight - high) / number('--rows');
    }
    px = Math.max(1, Math.min(Math.floor(want * d + .67), Math.floor(fits * d))) / d;
    c.el.style.setProperty('--px', px + 'px');

    // He starts on a whole pixel, and what he says does too.
    hole.style.translate = 'none';
    const r = within(c.pin, hole);
    left = dot(r.x);
    off = left - r.x;
    base = r.y + r.h;
    set('foot', null, () => {}); // forget it, so that the next frame moves him to his place
    speech.sharpen(tall, roof, px, left);

    const b = f.box(place), now = b.w + ' ' + b.h, curve = parseFloat(getComputedStyle(box).borderTopLeftRadius);
    hole.style.setProperty('--flat', px * Math.ceil((b.x + curve - left) / px + 1) + 'px');
    if (now === size) return;
    size = now;
    if (drawer) c.group.remove(drawer.g);
    drawer?.dispose();
    drawer = makeDrawer(b.w, b.h, curve, (tall ? 3.3 : 2.9) * b.h);
    c.group.add(drawer.g);
  };
  c.onsize(c.f);

  // Send asks the question. Asked again, he goes away and comes back to answer it again.
  send.addEventListener('click', () => {
    if (scene.play()) return S.tell('Justin pops up out of the drawer, says hi and waves.');
    poke.start(false);
    S.tell('He goes down, the drawer shuts, and he comes back up and waves.');
  });
  // The whole box sends it: a thumb doesn't have to find the button.
  box.addEventListener('click', e => { if (!send.contains(e.target)) send.click(); });
  const button = c.$('.poke'), greet = () => { if (stands) wave.start(); };
  button.addEventListener('click', () => {
    poke.start(true);
    S.tell('He ducks and the drawer shuts. A moment later he looks out, comes back up and waves.');
  });
  // Point at him and he waves. That takes a pointer that moves, because the page may also bring him to one that lies still, and that stays for a moment: one on its way to a link greets nobody.
  let pointed = 0;
  button.addEventListener('pointermove', e => { if (!pointed && e.pointerType !== 'touch') pointed = setTimeout(greet, 150); });
  button.addEventListener('pointerleave', () => { clearTimeout(pointed); pointed = 0; });
  button.addEventListener('focus', () => { if (button.matches(':focus-visible')) greet(); });
  // Come with the Tab key and you see at once what you are on. In a tall window the letter climbs more slowly than the page scrolls,
  // so the browser would miss a link in it by half a screen. There the letter is put in its place first.
  c.el.addEventListener('focusin', e => {
    if (!e.target.matches(':focus-visible')) return;
    scene.finish();
    if (!tall || c.f.p === 1 || !e.target.closest('.letter')) return;
    scrollTo({ top: c.top + c.run, behavior: 'instant' });
    speech.arrive();
    e.target.scrollIntoView({ block: 'center', behavior: 'instant' });
  });

  return f => {
    const b = f.box(place), bottom = b.y + b.h, past = f.scroll - f.y0; // past is how far the poster has moved up since it was let go
    const was = k, rises = POP[0] + .04;
    k = scene.step(f, bottom - past <= S.vh);
    if (was < rises && k >= rises && k - was < .2) S.sound.ui('tok', { v: .5, pan: -.3 }); // but not when somebody jumps into the middle
    if (f.enter < .02 || f.leave > .98) poke.stop();
    const act = poke.step(f);

    // The box gives a little when he pushes himself up from it, when he lands and when the drawer shuts. A knock comes from below.
    const push = 2 * hump(span(k, ...JUMP)) + hump(span(k, ...LAND)) + act.knock - 2 * scene.knock();
    drawer.place(b.cx, bottom + push * px, S.ch / 2 + past, S.D);
    // The drawer opens as far as there is room for it under the header.
    const fits = f.still ? 9 : Math.max(0, (drawer.lip(1) - past - roof) / drawer.inside(1));
    const open = Math.min(back(span(k, ...OPEN), 1.7) * act.open, fits);
    drawer.open(open);
    S.print(f, box, drawer.face, b.w);

    // The stage is drawn in cells, and a cell that the white front only touches is white. The first of those is where he is cut off.
    // On a display of 125% the page can rest on half a pixel. There he reaches one pixel further down, or a line of the tray would show under him.
    const d = devicePixelRatio || 1, touched = S.quality ? .85 : .5;
    const foot = Math.ceil((drawer.lip(open) - past) / f.cell - touched) * f.cell + past + (d % 1 && 1 / d);
    set('foot', foot, y => { hole.style.translate = `${off}px ${y - base}px`; });

    // over: his rows that there is no room for. The header is in the way, or the drawer isn't open far enough. When it has to shut, he is gone before it does.
    const room = Math.min(foot - past - roof + HAIR, (fits < 1 ? 2 : 7) * (drawer.inside(open) - 4));
    const over = f.still ? 0 : ROWS - room / px;
    // He waves whenever he has come up, from wherever he was, and has said hi. And again just before the page pushes him down. If it stops on the way and goes on, so does he.
    const up = k >= POP[1] && !act.busy;
    set('stands', up && k >= END && over <= pop(1), on => { stands = on; if (on) wave.start(); });
    set('leaves', up && f.vel > 20 && Math.max(0, c.top + c.run - f.scroll) - over * px < BYE, on => { if (on) wave.start(); });

    // His mouth opens with every step of the bubble. He is warned just before the header touches his hair. While he is pushed down there is less room to wave.
    him.draw(f, {
      down: pop(span(k, ...POP)) + act.down, over, foot, px, left, act, hand: wave.step(f, up, over < 12 ? 2 : 1),
      greets: k < END, talks: GROW.some(t => k > t && k < t + .06), warned: past > 8 && over > -12 && over < 50,
    });
    speech.draw(f, { k, past, roof, px, tall, act });

    set('press', Math.round(20 * hump(span(k, ...SEND))), n => { send.style.scale = n ? 1 - n * .007 : ''; });
    set('caret', k < SEND[1], on => { caret.style.visibility = on ? '' : 'hidden'; });
    if (f.enter > .5 && f.leave < .5) S.lampTo(b.cx - .2 * b.w, f.y0 + b.y - 2 * b.h, 3.2 * b.h, 1, 1.05);
  };
};
