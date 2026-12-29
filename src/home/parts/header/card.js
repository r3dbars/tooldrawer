// You chose a tool. It comes out of the drawer toward you, the page goes dark behind it, and it does its job until the next page is there.
// On its way it is the strip from the tray at a bigger cell. Once it is there it turns sharp: dots as small as those of the page.
// These are pictures too, so this works without 3D.
import { clamp, easeOut, mix } from '../../engine/ease.js';
import { BIG, LIFT, SHEETS, use } from './sheet.js';
import { hold, isDone, picture } from './tools.js';

const [FLYING] = SHEETS;
const ABOVE = 16; // the tool stands that many cells above the middle of the window, and its name under it
const FLIGHT = 380, REST = 560, LEAVE = 260; // ms: on its way, still before it does its job again, and going away
const DARK = 100, WORDS = [200, 300]; // ms: how fast the page goes dark, when the words come, and how fast
const HASTY = 900; // ms: a second press before that is impatience, and not a change of mind
const LONG = 9000; // ms: after that the next page isn't coming

export const makeCard = ({ still, dissolve }) => {
  const card = document.getElementById('card'), [dark, text, tool] = card.children;
  // t counts from the press, gone from the moment the card has to leave, rest from the end of a job. `at` is how far the tool is, as in tools.js.
  let on = false, running = false, t = 0, gone = 0, rest = 0, at = 0, last = 0, since = 0, timer = 0, from = null, to = null, sheet = null;

  const show = (page, words, picture) => { dissolve(dark, page); dissolve(text, words); dissolve(tool, picture); };
  const snap = (v, way = Math.round) => { const dot = window.devicePixelRatio || 1; return way(v * dot) / dot; }; // to whole pixels of the screen
  // Where the tool goes: the middle of the window. Its cell is the page's own, or a multiple of it on an upright tablet. Only a very low window gets a smaller one.
  const aim = () => {
    const page = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--cell'));
    const room = Math.min(innerHeight * .47 / BIG.high, innerWidth * .62 / BIG.wide), cell = room < page ? snap(room, Math.floor) : snap(Math.floor(room / page) * page);
    to = { x: innerWidth / 2, y: innerHeight / 2 - ABOVE * cell, cell };
    card.style.setProperty('--cell', cell + 'px');
  };
  const place = () => {
    const k = easeOut(t / FLIGHT, 2.6), sharp = !still && t >= FLIGHT && at >= LIFT, best = still ? from.sheet : sharp ? BIG : FLYING;
    if (sheet !== best) use(card, sheet = best);
    const cell = sharp ? to.cell : snap(mix(from.cell, to.cell * BIG.wide / best.wide, k)), column = sharp ? Math.ceil(at) - LIFT : picture(at);
    tool.style.setProperty('--cell', cell + 'px');
    tool.style.backgroundPositionX = -column * sheet.wide * cell + 'px';
    tool.style.translate = `${snap(mix(from.x, to.x, k) - sheet.wide * cell / 2)}px ${snap(mix(from.y, to.y, k) - sheet.high * cell / 2)}px`;
  };
  const frame = now => {
    const ms = Math.min(now - last, 50);
    last = now;
    t += ms;
    if (!on) gone += ms;
    if (!isDone(at)) at = hold(at, ms / 1000);
    else if ((rest += ms) > REST) { rest = 0; at = LIFT; }
    const left = 1 - clamp(gone / LEAVE);
    place();
    show(Math.min(left, t / DARK), Math.min(left, (t - WORDS[0]) / WORDS[1]), left);
    if (left) requestAnimationFrame(frame); else running = false;
  };
  const drop = () => {
    on = false;
    clearTimeout(timer);
    if (still) show(0, 0, 0);
  };

  dark.addEventListener('click', () => { if (performance.now() - since > HASTY) drop(); });
  addEventListener('resize', () => { if (on) { aim(); place(); } });
  // Someone comes back with the back button: the page is as they left it.
  addEventListener('pageshow', e => { if (e.persisted) { drop(); gone = LEAVE; show(0, 0, 0); } });
  show(0, 0, 0);
  card.hidden = false;

  return {
    drop,
    // n: which tool. start: the middle of it in the window, how wide its picture is, and how far it is picked up.
    take(n, name, start) {
      drop();
      on = true;
      since = performance.now();
      timer = setTimeout(drop, LONG);
      t = gone = rest = 0;
      at = start.at;
      from = { sheet: start.sheet, x: start.x, y: start.y, cell: start.wide / FLYING.wide };
      aim();
      text.firstElementChild.textContent = name;
      tool.style.setProperty('--n', n);
      if (still) { t = FLIGHT; at = hold(0, 9); place(); show(1, 1, 1); return; }
      last = performance.now();
      if (!running) { running = true; requestAnimationFrame(frame); }
    },
  };
};
