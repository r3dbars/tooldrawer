// Speech to Text. A recording lies on the page as rows of sound. An enormous pencil runs along them, and behind its point the sound is words.
// It begins by itself, and scrolling does the rest. Every line is a button: press one and you hear it, while the pencil writes it again.
import { clamp, damp, mix, span } from '../../engine/ease.js';
import { makePage } from './page.js';
import { makeRoute } from './route.js';
import { BACK, LANDED, makeHand } from './hand.js';
import { ALL, NOBODY, makeTalk } from './talk.js';

// The part of the chapter in which scrolling moves the pencil, in f.s. After it the finished page stands still.
const SCROLL = [.06, .8];
// How fast it writes by itself, and how fast that is undone when the chapter is left at the top, in letters a second.
const PACE = 17, UNDO = 70;
// How long a row takes to run back to sound when the recording starts, and when somebody only points at it, in seconds.
const REWIND = .3, LOOSEN = 1.1;

export default (S, c) => {
  const page = makePage(S, c), hand = makeHand(S, c), route = makeRoute(page, hand), voice = makeRoute(page, hand), talk = makeTalk(S, c), head = c.$('h2'), button = c.$('.hear'), hint = c.$('.or');
  let dirty = true, held = NOBODY, aim = 0, level = 0, offer = 0; c.onsize = () => { dirty = true; };
  const measure = f => { dirty = false; page.measure(f); route.measure(); hand.measure(f, page, f.box(head), f.box(button)); };
  S.dissolve(hint, .5); // The first one on a page makes its patterns, and that takes too long for the middle of a stroke.

  /* ---------- how far it has come by itself, in letters ---------- */
  // As soon as the pencil has landed it writes the first line and the start of the second, and waits there. When the recording was played, the whole page is
  // written, and the pencil goes home. There is nothing left to scroll for then, so the page is held still only a little longer. All of it lasts until the
  // chapter is left at the top.
  const HOLD = +c.el.style.getPropertyValue('--hold'), hold = screens => c.el.style.setProperty('--hold', screens);
  let wrote = 0, speed = 0, told = false, seen = -1;
  const byItself = f => {
    const jumped = f.t - seen > .3; seen = f.t;
    if (f.enter < LANDED) { if (told) hold(HOLD); told = false; speed = 0; return wrote = Math.max(0, wrote - UNDO * f.dt); }
    if (talk.said === ALL && !told) { told = true; wrote = route.done; hold(Math.min(HOLD, Math.max(0, S.scroll - c.top) / S.vh + .4)); }
    const goal = told ? route.all : route.wait; if (jumped && f.s > SCROLL[0]) return wrote = goal;
    speed = damp(speed, Math.min(PACE, (goal - wrote) * 4), 7, f.dt); return wrote = Math.min(goal, wrote + speed * f.dt);
  };

  /* ---------- how far a row is written ---------- */
  const cutAt = (at, i) => i < at.row ? page.rows[i].end : i === at.row ? at.cut : 0;
  // A row follows the page, the recording or the pointer. When that changes it first has to catch up: it runs back like a tape, or fills up again.
  const follow = (row, lead, cut, dt) => {
    if (row.lead !== lead) { row.late = !!row.lead; row.slow = lead === 'near' || row.lead === 'near' ? LOOSEN : REWIND; row.lead = lead; }
    if (!row.late) { row.cut = cut; return; }
    const step = (row.end - row.x) / row.slow * dt; row.cut += clamp(cut - row.cut, -step, step); row.late = Math.abs(cut - row.cut) > 1;
  };

  /* ---------- the sound of writing: three strokes where a line begins, a soft note after the last word ---------- */
  let line = null, before = 0, heard = 0;
  const scratch = (f, at, n) => {
    const now = n > 0 ? page.rows[at.cut > 0 ? at.row : at.row - 1].line : -1;
    if (line !== null && n > before) {
      // Someone who flicks through the page hears it once, not four times on top of each other.
      if (now === line + 1 && f.t - heard > .4) { heard = f.t; for (let i = 0; i < 3; i++) S.sound.ui('write', { v: .4, pan: i * .4 - .5, delay: i * .11 }); }
      if (before < route.done && n >= route.done) S.sound.ui('note', { n: 9, v: .08, pan: -.2 });
    }
    line = now; before = n;
  };

  return f => {
    if (!f.cell) return; // The very first frame comes before the stage knows its size.
    if (dirty || page.cell !== f.cell) measure(f);
    // With reduced motion the page stays written and the voice just talks.
    const n = f.still ? route.all : mix(byItself(f), route.all, span(f.s, ...SCROLL)), at = route.at(n), who = f.still ? NOBODY : talk.who, near = f.still ? NOBODY : talk.near, said = who === NOBODY ? null : voice.saying(talk.time);
    talk.follow(said && page.rows[said.row].line); if (!said) scratch(f, at, n);
    page.rows.forEach((row, i) => {
      const cut = cutAt(at, i);
      if (who === ALL || who === row.line) follow(row, 'voice', cutAt(said, i), f.dt);
      else if (talk.said === row.line) follow(row, 'said', row.end, f.dt);
      // Point at a finished line and its last word falls back into sound. The voice is still in there.
      else if (near === row.line && cut === row.end) follow(row, 'near', page.rows[i + 1]?.line === row.line ? row.end : row.words.at(-1).x, f.dt);
      else follow(row, 'page', cut, f.dt);
    });
    level = damp(level, said ? talk.loud : 0, 14, f.dt); page.draw(level);

    // At home it turns to the line you point at. And when it has nothing to do it leans with the scrolling. For one line of a finished page it stays as small as it is at home.
    if (who !== held) { hand.release(who === NOBODY ? BACK : undefined); held = who; }
    const idle = !said && at.away === 1; aim = damp(aim, idle && near !== NOBODY ? hand.look(near) : 0, 5, f.dt); if (said && who !== ALL) said.size = mix(hand.size, hand.home.size, at.away);
    const out = hand.move(f, said ?? at, page.em, aim + (idle || !said && f.s < SCROLL[0] ? f.lean * .05 : 0));
    // When every line is written and nobody talks, the hint offers them.
    offer = f.still ? 1 : damp(offer, (said ?? at).away, 9, f.dt); S.dissolve(hint, offer);

    // The lamp hangs over the barrel, and on a tall screen that is further down.
    if (out) S.lampTo(f.vw * .72, f.y0 + f.vh * (f.tall ? .5 : .3), 420 * f.u, out, 1.15);
  };
};
