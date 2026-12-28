// The page around this poster. The footer is its bottom edge, the headline holds on to its place, and only this file moves the page.
import { clamp, easeInOut, mix } from '../../engine/ease.js';

const PULL = .55; // seconds the drawer takes to pull the page back
const GIVE = 6; // px the headline may be pushed up before it goes, and FADE the seconds that takes
const FADE = .2;

export const makePage = (S, c) => {
  const head = c.$('h2'), line = c.$('.line'), todo = c.$('.do'), logo = c.$('.logo'), footer = document.querySelector('.ft');
  let foot = -1, wide = innerWidth, room = 0; // the height of the footer, and how far it can push before the headline has to move
  let held = false, there = 1, pull = null;

  // Dissolved to nothing they would be gone for a screen reader and the Tab key too. So they stop just before that, see .off in style.css.
  const show = (el, k) => {
    S.dissolve(el, Math.max(k, .04));
    el.classList.toggle('off', !k);
  };

  const page = {
    seen: -9, // when this chapter was last on the screen
    ended: S.still, // the show is over and the words are there. index.js says when
    // Where the page is when the poster fills the screen.
    get end() { return c.top + c.run; },
    toEnd(behavior) { scrollTo({ top: page.end, behavior }); },
    // On a phone the footer has pushed the poster half off the screen. Then the drawer pulls the page back down with it, or nobody would
    // see what came out.
    pullBack() { pull = page.pushed ? { from: scrollY, k: 0 } : null; },
    // The footer has pushed the poster up. A few px are only the rounding of the browser.
    get pushed() { return scrollY > page.end + 4; },

    // said: how much of the words is there, 0 to 1. empty: nothing stands under the headline.
    step(f, said, empty) {
      page.seen = f.t;
      // As long as nothing stands under the headline it holds on to its place (.held in style.css). With tools under it, it has to move
      // along with them. While the page is pulled back it keeps holding, or it would jump.
      const hold = empty || (held && Boolean(pull));
      if (hold !== held) {
        held = hold;
        c.el.classList.toggle('held', held);
        if (page.pushed) there = 0; // now it is somewhere else, so it comes back in dots
      }
      // Under a short window even the footer needs its place. Before the header cuts it in half, it goes.
      const squeezed = held && f.scroll - page.end > room + GIVE;
      there = clamp(there + (squeezed ? -f.dt : f.dt) / FADE);
      show(head, Math.min(said, there));
      show(todo, todo.matches(':focus-within') ? 1 : said);
      logo.classList.toggle('off', !said);
      if (!pull) return;
      pull.k += f.dt / PULL;
      const top = mix(pull.from, page.end, easeInOut(pull.k));
      // Between two frames, so that the page and the stage are always in the same place.
      setTimeout(() => scrollTo({ top, behavior: 'instant' }));
      if (pull.k >= 1) pull = null;
    },
  };

  c.onsize = () => {
    // The picture leaves room for the footer, so it can slide in underneath and nothing moves. On a phone it is too tall for that.
    const high = footer?.getBoundingClientRect().height ?? 0, fits = high < innerHeight * .15 ? high : 0;
    if (fits !== foot) {
      foot = fits;
      c.el.style.setProperty('--foot', fits + 'px');
    }
    room = line.offsetHeight - parseFloat(getComputedStyle(head).marginTop) - head.offsetHeight;
    // Turn a phone on its side, and every chapter above gets another height. Whoever is at the end stays at the end.
    const here = page.ended && S.t - page.seen < .3;
    if (wide !== innerWidth && here && !S.still) page.toEnd('instant');
    wide = innerWidth;
  };
  c.onsize();

  // Whoever scrolls gets their page back.
  for (const n of ['wheel', 'touchmove', 'keydown']) addEventListener(n, () => { pull = null; }, { passive: true });
  return page;
};
