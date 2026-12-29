// The header's bar is the front of a drawer. "Open" slides it down, and the tray with the eight tools comes out above it.
// This file opens it and shuts it. slide.js moves it, fit.js lays the tray out, tray.js paints its walls, tools.js moves the tools, hands.js picks
// them up, card.js shows the one you chose, and page.js makes the header suit the page. S is null when there is no 3D. Nothing here needs it.
import { clamp } from '../../engine/ease.js';
import { makeCard } from './card.js';
import { layOut } from './fit.js';
import { makeHands } from './hands.js';
import { leadHome, makeRoom, suitPage } from './page.js';
import { makeSlide } from './slide.js';
import { makeTools } from './tools.js';
import { makeTray, paintPull } from './tray.js';

const $ = id => document.getElementById(id);
const SCROLL = 40; // px. Scroll that far, and the drawer shuts

export default ({ S, sound, still, dissolve, tell }) => {
  const hd = $('hd'), button = $('pull'), drawer = $('drawer'), shade = $('shade'), grab = $('grab');
  const links = [...drawer.querySelectorAll('li a')];

  // The drawer, as hands.js sees it.
  const D = { button, drawer, links, sound, open: false, still, size: null, tray: null };
  D.pan = i => (i % D.size.cols / (D.size.cols - 1) - .5) * 1.2; // how far left or right a slot sounds
  D.tools = makeTools(links, (i, hard) => sound.ui('tok', { v: .02 + .05 * hard, k: 1.4 + i * .05, pan: D.pan(i) }));
  D.wake = () => slide.wake();
  D.shut = e => pushIn(e);
  const { tools } = D, hands = makeHands(D), card = makeCard({ still, dissolve }), room = makeRoom(dissolve), suit = suitPage(hd, dissolve, still);

  /* ---------- where everything is ---------- */
  let down = 0, out = 0; // how far down the bar is, in px, and how far out the drawer is, from 0 to 1
  const slide = makeSlide({
    still,
    show(y) {
      const dot = window.devicePixelRatio || 1;
      down = Math.round(y * dot) / dot;
      out = clamp(y / D.size.deep);
      S?.wake();
      hd.style.translate = down ? `0 ${down}px` : '';
      dissolve(shade, out);
      dissolve(grab, clamp(y / 60)); // the pull is there after the first 60px
      room.show(out);
    },
    frame(ms, kick) {
      const showing = hands.step(ms), loose = tools.step(ms / 1000, kick, D.open && !slide.moving()), lit = D.tray.step(ms / 1000);
      return D.open && (showing || loose || lit);
    },
    rest() {
      if (!D.open) { tools.rest(); hd.classList.remove('open'); }
      S?.redraw?.(); // without movement the stage draws only when it is asked to
    },
  });

  let measured = '';
  const measure = () => {
    const now = [drawer.clientWidth, innerHeight, window.devicePixelRatio].join();
    if (now === measured) return;
    measured = now;
    D.size = layOut(hd, drawer, links);
    D.tray = makeTray($('walls'), $('lip'), D.size.walls);
    tools.size(D.size.cell, D.size.wide);
    // Where the tray has nothing to scroll, a swipe over it scrolls the page, and that shuts it.
    drawer.style.overscrollBehavior = D.size.scrolls ? 'contain' : 'auto';
    if (D.open) room.find(D.size.deep + D.size.bar);
    slide.size(D.size.deep, D.open);
  };
  let scheduled = false;
  const measureSoon = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => { scheduled = false; if (D.open) measure(); });
  };

  /* ---------- open and shut ---------- */
  const say = () => {
    button.setAttribute('aria-expanded', D.open);
    button.setAttribute('aria-label', D.open ? 'Close the tool drawer' : 'Tools. Open the tool drawer');
    drawer.inert = !D.open;
    shade.style.pointerEvents = D.open ? '' : 'none';
    suit({ open: D.open, deep: D.size?.rows > 1 });
  };

  // A press that opens or shuts the drawer moves everything under the pointer. What follows right after it in the same place is the second half
  // of a double click or a double tap, and must not hit something nobody chose.
  let press = { x: 0, y: 0, at: -9999 };
  const remember = e => { press = { x: e.clientX, y: e.clientY, at: performance.now() }; };
  D.far = e => Math.hypot(e.clientX - press.x, e.clientY - press.y);
  document.addEventListener('click', e => {
    if (!e.detail || performance.now() - press.at > 500 || D.far(e) > 30) return;
    e.preventDefault();
    e.stopPropagation();
  }, true);

  // A tool that is out on the page is not in the drawer: its slot is empty, and its name still works. A chapter tells which one it has by the link in
  // its foot. The one about video has three feet and shows one at a time. The other two are clear, but there.
  const shown = foot => foot.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) ?? true;
  const address = a => a.__far ?? a.href; // on a phone main.js leads the video tools to their place on this page, and keeps the real address there
  const outOnThePage = () => {
    const now = (S?.chapters ?? []).filter(c => c.group.visible && c.f.enter > .72 && c.f.leave < .28);
    return now.flatMap(c => {
      const all = [...c.el.querySelectorAll('.foot .go')];
      return all.filter(a => all.length === 1 || shown(a.closest('.foot'))).map(address);
    });
  };

  let from = 0; // where the page was scrolled to
  const pullOut = e => {
    remember(e);
    dispatchEvent(new Event('wheel')); // a page that still glides somewhere would shut the drawer again. Any wheel stops it, see main.js
    from = scrollY;
    measure();
    room.find(D.size.deep + D.size.bar);
    const gone = outOnThePage();
    links.forEach((a, i) => tools.away(i, gone.includes(address(a))));
    D.open = true;
    card.drop();
    hd.classList.add('open');
    say();
    slide.out();
    sound.ui('open', { v: 1.5 });
    if (D.size.scrolls) drawer.scrollTop = drawer.scrollHeight; // of a tray that is too deep for the window you see the front, as with a real one
    if (!e.detail) hands.reach(links[0]); // opened with a key
  };
  // e is the press that shuts it, if it was one.
  const pushIn = e => {
    if (!D.open) return;
    if (e) remember(e);
    const inside = drawer.contains(document.activeElement);
    D.open = false;
    hands.letGo();
    say();
    if (inside) button.focus({ preventScroll: true });
    slide.shut();
    sound.ui('shut', { v: .6, delay: .055 });
  };
  // The tool you chose comes along. With a key held down it opens in a new tab, and then nothing has to happen here.
  // Nor when its link leads to a place on this page: the page goes there, and the tool is waiting.
  const choose = (a, e) => {
    const i = links.indexOf(a);
    if (i < 0 || a.hash || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    const box = a.querySelector('.tool').getBoundingClientRect(), name = a.querySelector('span').textContent;
    card.take(i, name, { x: box.left + box.width / 2, y: box.top + box.height / 2, wide: D.size.wide, sheet: D.size.sheet, at: tools.at(i) });
    tools.away(i, true);
    tell('Opening ' + name);
  };

  button.addEventListener('click', e => { if (D.open) pushIn(e); else pullOut(e); });
  shade.addEventListener('click', pushIn);
  hd.addEventListener('click', e => { const a = e.target.closest('a'); if (a) { choose(a, e); pushIn(e); } });
  hd.addEventListener('keydown', e => { if (e.key === 'Enter' && e.repeat) e.preventDefault(); }); // held down, a key presses once
  const leave = () => { pushIn(); card.drop(); };
  addEventListener('keydown', e => { if (e.key === 'Escape') leave(); });
  addEventListener('scroll', () => { from ??= scrollY; if (Math.abs(scrollY - from) > SCROLL) leave(); }, { passive: true });
  document.addEventListener('focusin', e => { if (!hd.contains(e.target)) pushIn(); });
  addEventListener('resize', () => {
    if (S) S.home.y -= down; // main.js has just measured the logo where it is now, and that is lower than where it belongs
    from = null; // turn a phone and the page moves too, but nobody has scrolled
    if (D.open) measureSoon();
  });

  /* ---------- the pull: take hold of it and move the drawer yourself ---------- */
  grab.addEventListener('pointerdown', e => {
    if (!D.open || e.button) return;
    grab.setPointerCapture(e.pointerId);
    slide.take(e.clientY);
  });
  grab.addEventListener('pointermove', e => slide.drag(e.clientY));
  for (const n of ['pointerup', 'pointercancel']) grab.addEventListener(n, e => { if (slide.drop()) pushIn(e); });

  leadHome(hd, new URL('/', links[0].href).href);
  paintPull(grab.firstElementChild);
  for (const el of [shade, grab]) dissolve(el, 0);
  say();
  if (!still) (window.requestIdleCallback ?? setTimeout)(measure);

  // While the drawer is out the lamp over the page goes down, and the T in the logo opens with it.
  // First in the list, because main.js reads S.homeOpen in the same frame.
  S?.always.unshift(() => {
    if (!out) return;
    S.exposure(1 - .4 * out);
    S.homeOpen = Math.max(S.homeOpen, .45 * out);
  });
};
