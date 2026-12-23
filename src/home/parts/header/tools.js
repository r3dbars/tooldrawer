// The eight tools in the tray. They are loose: when the drawer moves they lag, slide and rock, like cutlery. Point at one and it is
// picked up and does its job, small. Each is a strip of pictures of the real 3D tool, so every position is drawn in the pattern and the
// browser never has to turn or blur anything. Lengths are in cells of that pattern.
import { Spring, clamp } from '../../engine/ease.js';
import { JOB, LIFT, LYING, OUTLINE, ROCK } from './sheet.js';

const FPS = 24;
const BACK = -4.7, FRONT = 3.3; // how far a tool can slide before it knocks against the wall
const APART = .12; // seconds between two knocks. Eight at once would be a bang
// How each one takes a jolt: how stiffly it is held, how far it slides, how much and which way it turns.
// The lens rolls, the scissors swing round, the pencil just slides.
const FEEL = [[90, 14, .9], [170, 21, .5], [70, 8, -1.3], [120, 18, .7], [150, 25, -.45], [60, 6, 1.5], [100, 12, 1.1], [80, 19, -.6]];

// How far along a tool is while it is held: up it goes, through its job, and there it stays with what came of it. card.js uses these too.
const DONE = LIFT + JOB;
export const hold = (at, dt) => Math.min(DONE, at + dt * FPS);
export const isDone = at => at === DONE;
export const picture = at => ROCK - 1 + Math.ceil(at);

// Let go. A job that has begun is finished, only faster, and then the tool is put down.
const putDown = (at, dt) => {
  if (at > LIFT && at < DONE) return Math.min(DONE, at + dt * FPS * 2.4);
  return Math.max(0, Math.min(at, LIFT) - dt * FPS * 1.3);
};

// knock(i, strength) is called when tool i slides into a wall.
export const makeTools = (links, knock) => {
  const all = links.map((a, i) => {
    const [stiff, grip, twist] = FEEL[i];
    return { el: a.querySelector('.tool'), slide: new Spring(0, stiff, 6), rock: new Spring(0, stiff * 1.2, 4.5), grip, twist, held: false, away: false, at: 0 };
  });
  let cell = 3, wide = 0, quiet = 0;

  const show = o => {
    const rocking = clamp(LYING + Math.round(o.rock.x / 2), 0, ROCK - 1), column = o.away ? OUTLINE : o.at > 0 ? picture(o.at) : rocking;
    const y = o.away ? 0 : Math.round(o.slide.x);
    if (column !== o.column) { o.column = column; o.el.style.backgroundPositionX = -column * wide + 'px'; }
    if (y !== o.y) { o.y = y; o.el.style.translate = `0 ${y * cell}px`; }
  };
  // The drawer sets off or stops. The tool stays behind, and the wall stops it. Returns how hard it hits.
  const jolt = (o, kick, dt) => {
    const { slide, rock } = o;
    slide.v -= kick * o.grip;
    rock.v += kick * o.grip * o.twist;
    slide.to(0, dt);
    rock.to(0, dt);
    if (slide.x > BACK && slide.x < FRONT) return 0;
    const speed = Math.abs(slide.v);
    slide.x = clamp(slide.x, BACK, FRONT);
    slide.v *= -.25;
    return speed > 12 && !o.away ? clamp(speed / 90) : 0;
  };
  const loose = ({ slide, rock }) => Math.abs(slide.x) + Math.abs(slide.v) * .05 + Math.abs(rock.x) + Math.abs(rock.v) * .05 > .4;

  return {
    at: i => all[i].at,
    size(px, picture) { cell = px; wide = picture; for (const o of all) { o.column = o.y = null; show(o); } },
    // Returns whether that is news.
    hold(i, on) { const was = all[i].held; all[i].held = on; return was !== on; },
    letGo() { for (const o of all) o.held = false; },
    away(i, on) { all[i].away = on; show(all[i]); },
    // The drawer is shut and nobody can see it: everything lies still again.
    rest() { for (const o of all) { o.slide.x = o.slide.v = o.rock.x = o.rock.v = o.at = 0; show(o); } },
    // kick: how much the drawer's speed changed since the last frame, in drawers per second. ready: false while the drawer is on its way.
    // Returns whether anything still moves.
    step(dt, kick, ready) {
      let busy = false, hardest = 0, hits = 0;
      all.forEach((o, i) => {
        const hit = jolt(o, kick, dt), was = o.at;
        if (hit > hardest) { hardest = hit; hits = i; }
        if (ready) o.at = o.held ? hold(was, dt) : putDown(was, dt);
        if (was && !o.at) { o.rock.v -= 60 * o.twist; o.slide.v += 24; } // put down, it rocks once more
        if (o.at !== was || o.held && !ready || loose(o)) busy = true;
        show(o);
      });
      quiet -= dt;
      if (hardest && quiet <= 0) { quiet = APART; knock(hits, hardest); }
      return busy;
    },
  };
};
