// Pressing, shutting, and walking along the wall. Every press ends up on the button of a drawer, and parts/slots.js does the rest:
// one open at a time, aria-expanded and the sound. On a screen that is too low for the wall none of this is needed.
import { covers } from './open.js';
import { hasWall, holds } from './wall.js';

const WAYS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

export const makeHands = (S, { el: root, pin }, drawers) => {
  const hands = {
    open: drawers.find(d => d.open) ?? null, // the drawer that is open
    held: null, // the one the keyboard is on
    over: null, // the one whose button the pointer is on
    moved: false, // has the pointer moved yet
  };
  const press = d => d?.front.click(), ownerOf = button => drawers.find(d => d.front === button);
  // Hair that sticks out of a drawer is in front of the drawer above it.
  const under = (x, y) => drawers.find(d => d.hair?.(x, y)) ?? drawers.find(d => holds(d, x, y, S.cell * 2));
  let from = null; // where the page was when it opened

  root.addEventListener('slot', e => {
    const d = drawers.find(d => d.el === e.target);
    d.open = e.detail.open;
    hands.open = drawers.find(d => d.open) ?? null;
    from = null;
    // Somebody may have been on a link in there. If that went away with the drawer, the arrow keys would start from nowhere.
    if (!d.open && d.tray.contains(document.activeElement)) d.front.focus({ preventScroll: true });
    if (S.still) requestAnimationFrame(() => S.redraw?.()); // nothing moves by itself then
  });

  /* ---------- pointer ---------- */
  root.addEventListener('pointerover', e => { hands.over = ownerOf(e.target.closest('.front')) ?? null; });
  root.addEventListener('pointerleave', () => { hands.over = null; });
  // A mouse can select an answer, also when it lets go next to the card. A thumb puts the answer away.
  let onCard = false;
  pin.addEventListener('pointerdown', e => { onCard = !!hands.open?.answer && hands.open.card.contains(e.target); }, true);
  // The label is the button, but the whole front works. While you are reading something, a press anywhere but on another label only shuts it.
  pin.addEventListener('click', e => {
    if (!hasWall() || !e.detail || e.target.closest('a')) return; // a key, or a press from in here, or a link
    const { open } = hands;
    if (open && onCard && !(S.mouse.touch && getSelection().isCollapsed)) return;
    const r = pin.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    const target = ownerOf(e.target.closest('.front')), onOpen = open && covers(open, x, y);
    if (target && (target === open || target.answer && !onOpen)) return; // slots.js has it
    const wanted = open && (onOpen || open.calm) ? open : under(x, y);
    if (!wanted || wanted === target) return;
    e.stopPropagation();
    press(wanted);
  }, true);

  /* ---------- keyboard ---------- */
  root.addEventListener('focusin', e => {
    const d = ownerOf(e.target);
    hands.held = d && e.target.matches(':focus-visible') ? d : null;
    if (!hasWall() || !hands.held) return;
    if (hands.open && hands.open !== d) press(hands.open);
    // Tab gets to the first label while half of the wall is still below the screen. Then all of it comes in.
    const { top, bottom } = root.getBoundingClientRect();
    if ((top > 1 || bottom < innerHeight - 1) && !d.tray.contains(e.relatedTarget)) S.goTo(root);
  });
  root.addEventListener('focusout', () => { hands.held = null; });
  root.addEventListener('keydown', e => {
    const d = ownerOf(e.target), way = WAYS[e.key];
    if (!hasWall() || !d || !way || e.altKey || e.ctrlKey || e.metaKey) return;
    const col = way[0] > 0 ? d.col + d.many : d.col + way[0], row = d.row + way[1];
    const next = drawers.find(q => q.on && q.row === row && col >= q.col && col < q.col + q.many);
    if (!next) return;
    e.preventDefault();
    next.front.focus({ preventScroll: true });
  });
  addEventListener('keydown', e => { if (e.key === 'Escape') press(hands.open); });

  /* ---------- scrolling on, or away ---------- */
  // Nobody comes back to a drawer they left open. A link can open one before the wall is on the screen, so it has to have been there first.
  let met = false;
  new IntersectionObserver(entries => {
    const here = entries.at(-1).isIntersecting;
    if (met && !here && hasWall()) press(hands.open);
    met = here;
  }).observe(root);

  const was = { x: -1, y: -1, scroll: 0 };
  // Once a frame, before anything moves.
  hands.look = (f, jump) => {
    const { x, y, touch } = S.mouse;
    if (jump) { // a pointer that was already lying there is not a hand
      hands.moved = false;
      was.x = x;
      was.y = y;
    }
    if (!touch && f.enter > .7 && Math.abs(x - was.x) + Math.abs(y - was.y) > 1) { // the torch is yours as soon as your hand moves
      hands.moved = true;
      hands.held = null;
    }
    was.x = x;
    was.y = y;
    // The count starts when the wall has arrived, for the same reason as above. It starts again when the page jumps, because nobody scrolls
    // half a screen in one frame.
    if (Math.abs(f.scroll - was.scroll) > f.vh / 2) from = null;
    was.scroll = f.scroll;
    if (from === null && f.enter === 1 && f.leave === 0) from = f.scroll;
    const passed = from !== null && Math.abs(f.scroll - from) > f.vh * .14 || f.leave > .3 && f.vel > 20;
    if (hands.open && (passed && !f.still || !hands.open.on)) press(hands.open); // `on` is false when the screen was turned and it has no place now
  };
  // The drawer that slides out a little because somebody is about to press it.
  hands.near = f => {
    const { open, held, moved } = hands, { x, y } = f.mouse;
    if (held) return held;
    return moved && !(open && (open.calm || covers(open, x, y))) ? under(x, y) : null;
  };
  return hands;
};
