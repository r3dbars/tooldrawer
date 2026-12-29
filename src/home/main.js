// Starts the stage, hands each chapter its place on the page, and runs the header and the first visit.
import { mountCards } from './chapters/justin/cards.js';
import { mountMascot } from './chapters/justin/mascot.js';
import { createSound } from './engine/sound.js';
import { clamp } from './engine/ease.js';
import { appear, dissolve, watchIn, wipe } from './engine/dither.js';
import setUpHeader from './parts/header/index.js';
import setUpSlots from './parts/slots.js';
import setUpCopy from './parts/copy.js';
import chapters, { styles, sections, createStage, introScore, showScore } from 'chapters'; // supplied by scripts/build-home.mjs

const skin = document.createElement('style');
skin.textContent = styles;
document.head.append(skin);
const setup = document.getElementById('setup-links');
setup.insertAdjacentHTML('afterend', sections);
// A slow download must not remove the link under a finger or keyboard focus.
const usingSetup = setup.contains(document.activeElement) || setup.matches(':active') ||
  (scrollY > 0 && setup.getBoundingClientRect().top < innerHeight);
if (usingSetup) {
  setup.querySelector('strong').removeAttribute('id');
} else setup.remove();
document.documentElement.classList.add('js');
// Restore links into sections which did not exist on the first paint.
const restore = () => {
  const el = document.getElementById(location.hash.slice(1));
  if (!el || el.classList.contains('slot')) return;
  if (el.id === 'drawer') {
    const pull = document.getElementById('pull');
    if (pull.getAttribute('aria-expanded') !== 'true') pull.click();
  } else el.scrollIntoView({ behavior: 'instant' });
};

const $ = (q, r = document) => r.querySelector(q), $$ = (q, r = document) => [...r.querySelectorAll(q)], root = document.documentElement;
const still = !createStage || matchMedia('(prefers-reduced-motion:reduce)').matches, sound = createSound();
if (createStage) { sound.add('intro', introScore()); sound.add('show', showScore()); }
// The portrait and the cards also work when the browser cannot start WebGL.
mountCards($('#justin'), still ? null : mountMascot($('#justin'), sound), sound, still);
let S = null;
if (!createStage) {
  root.classList.add('flat');
  // The full tour remains available by choice, including on a metered connection.
  const replay = $('#again');
  replay.removeAttribute('data-live');
  replay.textContent = 'Load interactive demos';
  const showTour = () => {
    history.scrollRestoration = 'manual';
    history.replaceState(null, '', '#first');
    location.reload();
  };
  replay.addEventListener('click', showTour);
  const name = $('#open .name');
  name.setAttribute('aria-label', 'ToolDrawer. Load interactive demos.');
  name.addEventListener('click', showTour);
} else try { S = createStage({ back: $('#stage'), front: $('#over'), still }); } catch (e) { console.warn('No 3D here, showing the plain page.', e); root.classList.add('flat'); }

// Says something to people who listen to the page instead of looking at it.
const tell = text => { $('#tell').textContent = text; };

/* ---------- moving around the page ---------- */
// The browser's own smooth scroll rushes past everything. This one takes its time, so you can watch the drawer open. Any wheel, touch or key stops it.
const glide = (to, section) => {
  const from = scrollY, way = to() - from, ms = Math.min(1700, 500 + Math.abs(way) * 1.3), t0 = performance.now(); let stop = false;
  const controller = new AbortController();
  for (const k of ['wheel', 'touchstart', 'keydown']) addEventListener(k, () => { stop = true; controller.abort(); }, { signal: controller.signal, passive: true });
  // A section can start moving into view on focus. Stop following it as
  // soon as focus leaves, even when there was no intervening key press.
  const follow = section.contains(document.activeElement);
  const go = now => {
    if (stop || (follow && !section.contains(document.activeElement))) return controller.abort();
    const k = clamp((now - t0) / ms);
    scrollTo({ top: from + (to() - from) * (k < .5 ? 2 * k * k : 1 - (2 - 2 * k) ** 2 / 2), behavior: 'instant' });
    if (k < 1) requestAnimationFrame(go); else controller.abort();
  };
  requestAnimationFrame(go);
};
const goTo = async (el, focus) => {
  const at = () => Math.max(0, el.getBoundingClientRect().top + scrollY - (parseFloat(getComputedStyle(el).scrollMarginTop) || 0)), y = at(), far = Math.abs(y - scrollY) > innerHeight * 3.2;
  if (still || !S) scrollTo({ top: y, behavior: 'instant' }); else if (far) await wipe(() => { scrollTo({ top: y, behavior: 'instant' }); S?.settle(); }); else glide(at, el); // worked out again on the way, because a part can change its height meanwhile
  if (focus) { el.tabIndex = -1; el.focus({ preventScroll: true }); }
};
document.addEventListener('click', e => { const a = e.target.closest('a[href^="#"]'); if (!a) return; const id = a.getAttribute('href').slice(1), el = id === 'top' ? document.body : document.getElementById(id); if (!el) return; e.preventDefault(); if (location.hash !== '#' + id) try { history.pushState(null, '', '#' + id); } catch {} goTo(el, e.detail === 0); });
addEventListener('popstate', () => S?.settle()); // Back returns to where you were, and the browser scrolls there itself
// The three video tools can't run on a phone. There, their links lead to the demo on this page, where you can send yourself the link.
const small = matchMedia('(max-width:699px),(max-height:519px) and (min-aspect-ratio:1/1) and (hover:none)'), away = { 'edit-video': 'fillers', 'add-captions': 'captions', 'reframe-video': 'reframe' }, lead = () => { for (const a of $$('a[href]')) { const id = away[(a.__far ?? a.href).split('/').pop()]; if (!id || a.closest('#video') || !document.getElementById(id)) continue; a.__far ??= a.href; a.setAttribute('href', small.matches ? '#' + id : a.__far); } }; lead(); small.addEventListener('change', lead);

/* ---------- header ---------- */
const hd = $('#hd'), mark = $('.mark svg'), T = $('.mark .initial'), handle = $('.mark .td-handle'), snd = $('#snd'), waves = $$('#snd .w1,#snd .w2');
const bigNames = $$('.name'), watch = new IntersectionObserver(l => { for (const e of l) e.target.__seen = e.isIntersecting; hd.classList.toggle('on', !bigNames.some(n => n.__seen)); }, { rootMargin: '-60px 0px 0px 0px' }); bigNames.forEach(n => watch.observe(n)); if (!bigNames.length) hd.classList.add('on');
sound.onchange(on => { snd.setAttribute('aria-pressed', on); $('#quiet').textContent = (on || !sound.hasChoice) ? 'Mute' : 'Unmute'; });
// While a recording plays, a press here always means silence.
snd.addEventListener('click', () => { if (sound.talking) { sound.quiet(); if (sound.on) sound.set(false); return; } sound.set(!sound.on); setTimeout(() => sound.ui('note', { n: 9 }), 60); }); $('#quiet').addEventListener('click', () => {
  sound.set(sound.hasChoice && !sound.on);
  if (sound.on && I?.on && I.state !== 'wait' && !I.clock) begin(true);
});
document.addEventListener('pointerdown', e => { if (e.target.closest('.btn,.pill')) sound.ui('tok', { v: .5 }); });

if (S) {
  S.sound = sound; S.dissolve = dissolve; S.appear = appear; S.goTo = goTo; S.tell = tell; S.letters = $$('.spelling path', mark).map(p => p.getAttribute('d')); window.__S = S;
  const at = () => { const r = mark.getBoundingClientRect(); S.home.x = r.left + r.width * 84 / 1336; S.home.y = r.top + r.height * 21.5 / 170; }; at(); addEventListener('resize', at);
  // The bar of the little T is a drawer front. It slides down over the stem and shows the orange inside: all the way
  // (S.homeOpen 1, about 5px) while a tool passes, a crack for as long as one is out on the page.
  const bar = (tag, d, more) => { const p = document.createElementNS('http://www.w3.org/2000/svg', tag); if (d) p.setAttribute('d', d); for (const [k, v] of Object.entries(more)) p.setAttribute(k, v); return p; };
  const inside = bar('path', 'M-74 1H74Q81 1 81 8V38H-81V8Q-81 1 -74 1Z', { fill: 'var(--hot)', visibility: 'hidden' }), front = bar('g', '', {}); front.append(bar('path', 'M-75 0H75Q82 0 82 7V32Q82 39 75 39H-75Q-82 39 -82 32V7Q-82 0 -75 0Z', {}), handle); T.append(inside, front);
  // The big name slides away under the header, so the shade there comes on in time. Not while the last chapter shows the name again.
  // Reuse the opening's measured box. Reading layout after chapter updates
  // forced a style flush on every frame, even many screens past the headline.
  S.always.push(() => {
    const opening = S.chapters[0];
    const name = S.scroll < opening.h && opening.f.box(bigNames[0]);
    hd.classList.toggle('under', !!name && name.y - S.scroll < Math.min(S.phone ? 80 : 120, name.y) && name.y + name.h > S.scroll);
  });
  // Somebody who leaves a chapter doesn't want to hear it any more, however they left.
  let from = null; S.always.push(() => { if (!sound.talking) { from = null; return; } from ??= S.chapters.find(c => c.top <= S.scroll + S.vh * .5 && S.scroll + S.vh * .5 < c.top + c.h) ?? null; if (from && !from.group.visible) sound.quiet(); });
  let was = -1; S.always.push(() => { const k = Math.round(Math.min(1, S.homeOpen) * 40) / 40; if (k === was) return; if (k > .5 && was <= .5 && was >= 0) sound.ui('tok', { v: .28, pan: -.8, k: 1.25 }); was = k; inside.setAttribute('visibility', k > .02 ? 'visible' : 'hidden'); front.setAttribute('transform', `translate(0 ${k * 44})`); });
  // The speaker's two waves follow whatever is playing, also when the page's own sounds are off.
  let heard = -1; S.always.push(() => { const l = sound.talking ? Math.round(sound.level * 8) / 8 : -1; if (l === heard) return; heard = l; waves.forEach((w, i) => { w.style.opacity = l < 0 ? '' : clamp((l - i * .4) * 2.4, .12, 1); }); });
  for (const [id, make] of Object.entries(chapters)) { const el = document.getElementById(id); if (el) S.chapter(el, make); }
  S.chapters.sort((a, b) => a.el.compareDocumentPosition(b.el) & 4 ? -1 : 1);
  S.build(S.chapters[0]); S.start();
  // Prepare only chapters approaching the viewport. A quick jump still builds
  // synchronously in S.frame. Never compile an entire chapter behind the intro.
  const nearby = new Set();
  const idle = window.requestIdleCallback ?? (fn => setTimeout(fn, 60));
  let pending = false;
  const prepare = () => {
    if (pending || document.hidden || S.lost || !nearby.size) return;
    pending = true;
    idle(async () => {
      const chapter = nearby.values().next().value;
      if (chapter && !document.hidden && !S.lost && !S.intro?.on) {
        nearby.delete(chapter);
        if (!chapter.update) {
          S.build(chapter);
          await S.warm(chapter.group);
        }
      }
      pending = false;
      if (!S.intro?.on) prepare();
    });
  };
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const c = S.chapters.find(item => item.el === entry.target);
      if (c.update) observer.unobserve(c.el);
      if (entry.isIntersecting && !c.update) nearby.add(c);
      else nearby.delete(c);
    }
    prepare();
  }, { rootMargin: Math.ceil(innerHeight * 1.25) + 'px 0px' });
  S.chapters.slice(1).forEach(c => observer.observe(c.el));
  document.addEventListener('visibilitychange', prepare);
  S.prepare = prepare;
}
if (S) {
  watchIn();
  // CSS cursors should only tick while the typing is on screen.
  const typing = new IntersectionObserver(entries => {
    for (const entry of entries) entry.target.classList.toggle('typing-visible', entry.isIntersecting);
  });
  for (const el of $$('#voice, #ask')) typing.observe(el);
}
// A fault in one of these must not take the others down, or the first visit.
for (const [setUp, tools] of [[setUpHeader, { S, sound, goTo, still, dissolve, appear, tell }], [setUpSlots, { sound, goTo }], [setUpCopy, { sound, tell }]]) try { setUp(tools); } catch (e) { console.error(e); }
// Focus marks that only make sense for people using the keyboard.
addEventListener('keydown', e => { if (e.key === 'Tab' || e.target.closest?.('#gate')) root.classList.add('keys'); });
addEventListener('pointerdown', () => root.classList.remove('keys'));

// On a short screen a sticky poster can be taller than the window. Tab
// scrolls the page but sometimes leaves the focused control pinned below it.
document.addEventListener('focusin', ({ target }) => {
  if (innerHeight >= 520 || !target.matches(':focus-visible')) return;
  const pin = target.closest('.ch > .pin');
  if (!pin || pin.offsetHeight <= innerHeight || getComputedStyle(pin).position !== 'sticky') return;
  requestAnimationFrame(() => {
    if (document.activeElement !== target) return;
    const box = target.getBoundingClientRect();
    const bar = hd.offsetHeight;
    if ((box.top >= bar && box.bottom <= innerHeight) || box.height > innerHeight - bar) return;
    // A pinned control moves again only past the start or end of its section.
    const poster = pin.getBoundingClientRect(), chapter = pin.parentElement.getBoundingClientRect();
    const offset = box.top - poster.top - (innerHeight + bar - box.height) / 2;
    const edge = offset < 0 ? chapter.top : chapter.bottom - poster.height;
    window.scrollBy({ top: edge + offset, behavior: 'instant' });
  });
});

/* ---------- the first visit ---------- */
// A click starts picture and sound together, because browsers keep a page silent until someone clicks.
const seen = { get: () => { try { return localStorage.getItem('td-intro'); } catch { return null; } }, set: () => { try { localStorage.setItem('td-intro', '1'); } catch {} } }, hint = $('#hint'), invite = hint.innerHTML, I = S?.intro; let auto = 0, started = 0;
// Somebody who only looks gets the film too, without sound.
const wait = () => { clearTimeout(auto); auto = setTimeout(() => (document.hidden ? wait() : I.state === 'wait' && begin(false)), 6000); };
const first = () => {
  if (!I || still || I.on || S.lost) return; scrollTo({ top: 0, behavior: 'instant' }); root.classList.add('intro', 'lock'); root.classList.remove('playing', 'hush'); hint.innerHTML = invite; appear(hint, { delay: 300 });
  I.begin({
    land: () => {
      // Links work from this frame. Someone can leave before the film's last frame.
      seen.set();
      const keyboard = root.classList.contains('keys') && $('#gate').contains(document.activeElement);
      root.classList.remove('intro', 'playing', 'hush', 'lock');
      if (keyboard) $('#pull').focus({ preventScroll: true });
      ['.pitch h1', '.pitch p', '.pitch .row'].forEach((q, i) => appear($(q), { delay: 150 + i * 160, ms: 460 }));
    },
    end: () => { root.classList.remove('lock'); S.prepare(); },
  });
  wait(); $('#enter').focus({ preventScroll: true });
};
const begin = async loud => {
  clearTimeout(auto); if (!I?.on) return;
  // Only an explicit start can enable first-visit sound. A saved mute wins.
  if (loud && !sound.hasChoice) sound.set(true);
  loud = loud && sound.on;
  if (I.state === 'wait') {
    started = performance.now(); root.classList.add('playing');
    if (loud) { const c = await sound.score('intro', 0); if (I.state !== 'wait') { sound.stop(.05); return; } I.go(); I.clock = c; }
    else { I.go(); if (sound.hasChoice && !sound.on) return; hint.textContent = `${matchMedia('(hover:none)').matches ? 'Tap' : 'Click'} for sound`; root.classList.add('hush'); }
  }
  else if (loud && !I.clock) { root.classList.remove('hush'); I.clock = await sound.score('intro', () => I.t); }
};
$('#enter').addEventListener('pointerdown', () => { if (I) I.over = true; }); $('#enter').addEventListener('click', () => begin(true));
// Skipping without ever opening the drawer leaves the sound as it was.
const skip = () => { if (!I?.on) return; clearTimeout(auto); sound.stop(.3); I.skip(); };
// Scrolling at the closed drawer means "go on": it opens. Scrolling again during the film means "I want the page".
let moved = 0; const onward = () => { if (!I?.on) return; const now = performance.now(), fresh = now - moved > 260; moved = now; if (I.state === 'wait') begin(false); else if (fresh && now - started > 1300) skip(); };
addEventListener('wheel', onward, { passive: true }); addEventListener('touchmove', onward, { passive: true }); addEventListener('keydown', e => { if (['ArrowDown', 'PageDown', 'End'].includes(e.key)) onward(); }); $('#skip').addEventListener('click', skip); addEventListener('keydown', e => { if (e.key === 'Escape') skip(); });
$('#enter').addEventListener('pointermove', e => { if (I) I.over = Math.hypot((e.clientX - innerWidth / 2) / (innerWidth * .22), (e.clientY - innerHeight * .62) / (innerHeight * .24)) < 1; });
if (I && !still) $('#again')?.addEventListener('click', () => (scrollY > innerHeight ? wipe(() => { scrollTo({ top: 0, behavior: 'instant' }); first(); }) : first()));
if (!I || still) root.classList.remove('intro', 'lock');
const engaged = document.getElementById('tour').dataset.engaged;
const replayRequested = location.hash === '#first';
if (replayRequested) history.replaceState(history.state, '', location.pathname + location.search);
// A late download must not cover text that has already been readable for seconds.
if (!engaged && (replayRequested || (performance.now() < 2500 && !seen.get() && !scrollY && !navigator.connection?.saveData && !location.hash))) first();

if (location.hash && !(usingSetup && location.hash === '#ask')) requestAnimationFrame(restore);
addEventListener('hashchange', restore);
