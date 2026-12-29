// A chest of drawers whose top drawer is a chat box. A request types itself into it, the box tips open, and the right tool comes up out of it.
// Under it are three drawers that say how to add the tools to a chat of your own.
import { clamp, damp, mix, span, Spring } from '../../engine/ease.js';
import { makeBox } from './box.js';
import { makeChest } from './chest.js';
import { createClock } from './clock.js';
import { makeDrawers } from './drawers.js';
import { makeFiles, LANDS } from './files.js';
import { CUES, film, POSTER, YOURS } from './film.js';
import { makeLight } from './light.js';
import { makeLook } from './look.js';
import { standing } from './tools.js';

// These tools have no shape of their own yet, so the nearest one in the kit stands up for them.
const STANDS_IN = { music: 'clean', speakers: 'transcribe', moments: 'fillers' };
const DROP = .5; // Somebody's own request is answered, and this many seconds later the file for it drops in.

export default (S, c) => {
  const g = c.group, title = c.$('h2'), tools = standing(g), files = makeFiles(g), look = makeLook(tools.all.upscale, files.all.photo.bird), chest = makeChest(g), drawers = makeDrawers(S, c), light = makeLight(S);
  const clock = createClock(+c.el.style.getPropertyValue('--hold'));
  // Levels from 0 to 1. While the film runs they are exactly what it says. While a visitor uses the box, and just after, they are springs.
  const springs = list => Object.fromEntries(list.map(id => [id, new Spring(0, 170, 17)])), up = springs(tools.ids), there = springs(files.kinds), lid = new Spring(0, 130, 15);
  const follow = (s, target) => (free && !S.still ? s.to(target, S.dt) : (s.v = 0, s.x = target));
  // free: how long the springs still have. opened: a visitor's request has opened the drawer. away: the page has moved on, or another drawer is open.
  // q, was: where the film is, and where it was. fresh: how much of its words is back after a jump. held, raised: what was last written to the page.
  let free = 0, opened = false, away = false, q = 0, was = 0, fresh = 1, hush = 1, held = clock.hold, raised = '';
  const spots = {}; // where each file stood last, and which tool it was for: { dx, size, by }

  const box = makeBox(S, c, {
    send() {
      const now = film(q, box.letters); if (now.over || now.answer) return false;
      clock.play(q); return true;
    },
    reply({ tool: named }) {
      const tool = STANDS_IN[named] ?? named;
      opened = true; S.sound.ui('tick', { v: .5 }); if (lid.x < .5) S.sound.ui('open', { v: .4 });
      if (tool) { S.sound.ui('tok', { v: .35, delay: .24 }); S.sound.ui('paper', { v: .4, pan: tools.all[tool].file.dx < 0 ? -.3 : .3, delay: DROP + .45 }); }
    },
  });
  c.onsize = drawers.measure; drawers.measure(); // The rest of the page was measured before this part was built.

  return f => {
    const { v, tall, dt, t, still } = f, b = f.box('.place'), h2 = f.box('h2'), own = box.own, mine = !!own.state; chest.fit(b, f); drawers.fit(f);
    const { cw = S.vw, ch = S.vh } = S; // The size of the picture. In the very first frame there isn't one yet.
    const eye = { x: cw / 2 - c.x, y: ch / 2 + S.scroll - f.y0 };

    /* ---------- where the film is ---------- */
    q = still ? POSTER : clock.step(f, box.busy, box.near && f.mouse.idle < 4); const now = film(q, box.letters);
    if (held !== clock.hold) { held = clock.hold; c.el.style.setProperty('--hold', held.toFixed(4)); }
    if (q > was && q - was < .06 && !mine) for (const [at, name, how] of CUES) if (was < at && q >= at) S.sound.ui(name, how);
    if (was < YOURS && q >= YOURS) drawers.present(); // Now it's their turn too.
    fresh = still ? 1 : Math.abs(q - was) > .06 ? 0 : Math.min(1, fresh + dt / .35); was = q;
    // When the page moves on, or one of the drawers under it comes out, this one shuts.
    drawers.follow(f, b, eye); const gone = !still && (drawers.open || (!mine && f.scroll - c.top - c.run > .04 * f.vh));
    if (gone !== away) { away = gone; free = 1; if (gone === lid.x > .5 && !drawers.open) S.sound.ui(gone ? 'shut' : 'open', { v: .35, delay: gone ? .16 : 0 }); }
    free = mine || gone ? 1 : damp(free, 0, 2.6, dt); if (free < .02) { free = 0; opened = false; }

    /* ---------- the drawer ---------- */
    chest.g.position.set(b.cx, -(b.y + b.h), 0); chest.tip(follow(lid, gone ? 0 : mine && opened ? 1 : now.open));
    hush = still ? 1 : damp(hush, drawers.open && !mine ? 0 : 1, 9, dt);
    S.print(f, box.el, chest.face, b.w); box.draw(now, f, Math.min(fresh, hush));
    // While it is shut the heading rests half way between the page's header and the box. It moves up to make room for what stands in the drawer.
    const lift = Math.max(lid.x, now.open), scale = tall ? 1 : 1 - .22 * lift;
    const rest = Math.max(0, ((S.phone ? 64 : 76) + b.y) / 2 - h2.cy), at = `translateY(${((1 - lift) * rest).toFixed(1)}px) scale(${scale.toFixed(4)})`;
    if (at !== raised) { raised = at; title.style.transform = at; }

    /* ---------- the tools that stand in it, and their files ---------- */
    // edge: where the drawer cuts off what stands in it. z: how far back things stand. room: how high they can be.
    const edge = chest.lip(lid.x, b.y + b.h, eye.y, S.D), z = chest.middle(lid.x), room = (edge - h2.y - h2.h * scale - (tall ? 3.4 : 1) * v) * (tall ? .92 : 1), near = tall ? .8 : 1, lean = f.lean * .05, place = { x: b.cx, y: edge, z, room, near, lean };
    const comes = mine ? STANDS_IN[own.tool] ?? own.tool : box.turns[now.turn].tool, goes = mine || now.old < 0 ? '' : box.turns[now.old].tool, fall = !mine ? now.file : still ? 1 : span(own.since, DROP, DROP + .62);
    let stands = 0;
    for (const id of tools.ids) {
      const k = follow(up[id], gone ? 0 : id === comes ? (mine ? 1 : now.up) : id === goes ? now.oldUp : 0);
      tools.stand(id, k, place); stands = Math.max(stands, k); if (!k || id !== comes || gone) continue; // One that leaves stays as it is.
      // The megaphone only moves while George talks. The others wait for their file.
      if (id === 'voice') { tools.all.voice.does.act(box.voice.loud, t); tools.all.voice.done = box.voice.part; } else tools.work(id, k > .9 && fall > LANDS, still, dt, files.all[tools.all[id].file.kind]);
    }
    const next = comes ? tools.all[comes].file : null, last = goes ? tools.all[goes].file : null, stays = next?.kind === last?.kind; // Two requests in a row can be about the same file.
    for (const kind of files.kinds) {
      const isNext = next?.kind === kind, file = isNext ? next : last?.kind === kind ? last : null, k = follow(there[kind], gone || !file ? 0 : isNext ? (now.over && !mine ? now.up : 1) : now.oldUp);
      if (file) { const from = stays && last ? last : file, move = isNext && stays ? now.up : 1; spots[kind] = { dx: mix(from.dx, file.dx, move), size: mix(from.size, file.size, move), by: isNext && move > .5 ? comes : goes }; }
      const spot = spots[kind]; if (!spot) continue;
      const side = Math.min(1, Math.abs(spot.dx) * 2.2); // In the middle it stands straight, behind the tool. Next to it, it is turned a little.
      const it = files.all[kind], size = spot.size * room * mix(1, tall ? .84 : 1, side), x = b.cx + spot.dx * near * room, air = Math.max(0, room - .93 * it.tall * size); // air: what is free above it
      it.done(tools.all[spot.by].done, spot.by);
      files.put(kind, isNext && !stays ? fall : 1, k, { x, y: edge, z: z + mix(-40, 26, side), size, lean, turn: -.25 * side, tilt: .1 * side, from: spot.dx < 0 ? -x - size : f.vw - x + size, above: air * (tall ? 1.2 : 2) });
    }
    look(f, up.upscale.x);

    /* ---------- light and shade ---------- */
    chest.shade(clamp(stands) * lid.x, b.y + b.h - edge, z - 60, room * (tall ? 2 : 2.6), (tall ? 15.3 : 8.5) * v);
    // The last part of the page to ask for light gets it, so this one waits until most of the screen is its own.
    if (S.scroll > f.y0 - f.vh / 2) light(c.x + b.cx, f.y0 + edge, room);
  };
};
