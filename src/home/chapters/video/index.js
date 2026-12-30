// One video, three tools, three acts. A magnet takes the ums out of it, a frame makes it tall, a stamp puts the captions on.
// Each act has its own file. This one decides which part of the video is on the screen, and keeps the host, the words and the sounds together.
import { mix, smooth, span } from '../../engine/ease.js';
import { ACTS, COLOR, CUTS, END, FRAME_IN, GROW, HITS, MAGNET_HOME, SECOND, TITLE } from './score.js';
import { ASLEEP, TALKING } from './set.js';
import { makeActing } from './acting.js';
import { makeCaptions } from './captions.js';
import { makeClip } from './clip.js';
import { COHOST_SEEN, makeGrab } from './grab.js';
import { makeReframe, sway } from './reframe.js';
import { makeUms } from './ums.js';
import { makeVoice } from './voice.js';
import { write } from './write.js';

export default (S, c) => {
  let stale = true, cell = 0, was = 0, current = 0;
  c.onsize = () => { stale = true; };
  const picture = makeClip(S, c), ums = makeUms(S, c), reframe = makeReframe(S, c), captions = makeCaptions(S, c), act = makeActing(), voice = makeVoice(S, c);
  const heads = c.$$('h2 span'), feet = c.$$('.foot'), near = c.$('.near'), listen = c.$('.listen'), again = c.$('.side .play'), clip = c.$('.clip');

  // The big button plays what is on the screen: the messy take while there is still something to cut, and the clean one after that. Without motion it plays one after
  // the other. The host does the same as the button, because people press on whoever is talking.
  let heard = false, pressed = false;
  const isMessy = () => !c.run ? !heard : was < CUTS.at(-1).hit;
  const hear = () => { pressed = true; if (voice.playing) return voice.stop(); heard = isMessy(); voice.play(heard ? 'messy' : 'clean', 0); };
  // The other one is for the finished clip.
  const watch = () => voice.playing ? voice.stop() : voice.play('clean', 2);
  for (const el of [listen, near]) el.addEventListener('click', hear);
  again.addEventListener('click', watch);
  const grab = makeGrab(S, c, watch);

  // What the buttons say. The big one slides out for a moment, like a drawer that shows its inside: when what it plays has changed, and now and then while the magnet
  // rests, until somebody has pressed it.
  const labels = new Map(); let next = 1.6, asked = '', news = false;
  const name = (b, text) => {
    const on = !!voice.playing, says = on ? 'Stop' : text; if (labels.get(b) === says) return;
    labels.set(b, says); b.classList.toggle('on', on); b.querySelector('.label').textContent = says;
  };
  const slideOut = () => listen.animate({ translate: ['0 0', '0 -9px', '0 -9px', '0 0'], boxShadow: ['0 0 0 0 var(--hot)', '0 9px 0 0 var(--hot)', '0 9px 0 0 var(--hot)', '0 0 0 0 var(--hot)'], offset: [0, .3, .62, 1], easing: ['cubic-bezier(.2,1.3,.4,1)', 'linear', 'cubic-bezier(.5,0,.3,1)'] }, 820);
  const invite = (f, idle) => {
    const text = isMessy() ? 'Hear it with the ums' : 'Hear it without the ums';
    name(listen, text); name(again, 'Play the clip');
    if (f.still || current > 0) return;
    if (asked && asked !== text) news = true; asked = text;
    next = pressed || voice.playing || !idle || f.enter < .97 ? Math.max(next, 1.6) : next - f.dt;
    if (!voice.playing && (news || next <= 0)) { news = false; next = 6.5; slideOut(); }
  };

  // Halfway through the change between two acts the next one begins.
  const halfway = i => (ACTS[i][1] + ACTS[i + 1][0]) / 2, second = halfway(0), third = halfway(1);
  const actAt = s => s < second ? 0 : s < third ? 1 : 2;
  // Someone who moves with the Tab key gets to the buttons of all three acts and to the frame around the finished clip, and the page follows.
  const starts = c.$$('.start'), belongs = [[listen, feet[0]], [feet[1]], [feet[2]]];
  const reveal = i => {
    if (!document.activeElement.matches(':focus-visible')) return S.goTo(starts[i]);
    // A long glide through the previous act leaves the keyboard on an
    // invisible control. Show its own act on the very next frame.
    scrollTo({ top: starts[i].getBoundingClientRect().top + scrollY, behavior: 'instant' });
    S.settle();
  };
  belongs.forEach((list, i) => { for (const el of list) el.addEventListener('focusin', () => { if (c.run && i !== current) reveal(i); }); });
  for (const n of ['focusin', 'input']) grab.el.addEventListener(n, () => { if (c.run && was < END) reveal(3); });

  // A small sound when something lands, but only while someone scrolls forward past it by hand: not when they jump, and never a rattle.
  let quietUntil = 0;
  const sounds = f => {
    if (Math.abs(f.p - f.s) > .1 || f.t < quietUntil) return;
    const passed = at => was < at && f.s >= at;
    const land = (what, how) => { S.sound.ui(what, how); quietUntil = f.t + .12; };
    if (CUTS.some(q => q.kind === 'um' && passed(q.hit))) land('tok', { v: .3, pan: -.4, k: 1.3 });
    if (passed(FRAME_IN[1])) land('shut', { v: .45 });
    if (TITLE.some(passed)) land('tok', { v: .25, pan: -.4, k: 1 });
    if (HITS.slice(0, -1).some(passed)) land('tok', { v: .3, pan: .2, k: .9 });
    if (passed(HITS.at(-1))) land('tok', { v: .8, pan: .2, k: .72 });
  };

  // Headings, small print, buttons and labels. One set for each act, always in the same place. Without motion the page shows all of them.
  const [fits, ready, asleep] = c.$$('.tag span');
  const showWords = f => {
    const { s } = f, there = (i, from = ACTS[i][0]) => Math.min(span(s, from, from + .008), 1 - span(s, ACTS[i][1] - .01, ACTS[i][1])), done = span(s, COLOR[1] - .008, COLOR[1] + .006);
    // On the way from one to the other there is nobody in the picture, and nothing to say about it.
    S.dissolve(ready, done * (1 - span(grab.at, .2, .3))); S.dissolve(asleep, done * span(grab.at, COHOST_SEEN - .06, COHOST_SEEN));
    S.dissolve(fits, f.still ? 0 : Math.min(span(s, GROW[1] - .004, GROW[1] + .008), there(1)));
    // What nobody sees is only clear, not gone, so that a keyboard and a screen reader still find it.
    S.dissolve(grab.el, s >= END ? 1 : 0); grab.el.classList.toggle('away', s < END);
    const show = (el, k) => {
      S.dissolve(el, f.still ? 1 : k);
      el.classList.toggle('away', el.style.visibility === 'hidden');
    };
    heads.forEach((el, i) => show(el, i === 1 ? there(1, SECOND[f.tall ? 'tall' : 'wide']) : there(i)));
    belongs.forEach((list, i) => { for (const el of list) show(el, there(i)); });
    near.classList.toggle('away', current > 0);
  };

  // The lamp stands above whatever is working.
  const lampAt = (f, { x, y, z = 0 }) => S.lampTo(f.c.x + x - f.v * 5, f.y0 + y - f.v * 9, z + f.v * 26, 1, .8);
  const down = px => px > .1 ? `translateY(${px.toFixed(1)}px)` : '', shaken = [heads[2], feet[2], c.$('.tag')], tall = c.$('.tall');

  const held = { x: 0, y: 0, z: 0 }, ahead = { x: 0, y: 0 }, color = { x: 0, y: 0, r: 0, soft: 1 };
  const mood = { mouth: 'c', um: false, at: null, said: 0, jump: 0, sway: 0, thump: 0, glad: false };
  const page = () => { const gut = Math.min(104, Math.max(20, innerWidth * .044)); return Math.max(gut, (innerWidth - 2200) / 2 + gut); }; // --edge
  // The unpinned layout shows all three tools at once, even when zoom
  // changes halfway through the animation. Keep the live frame's geometry.
  const together = Object.assign(Object.create(c.f), { still: true, enter: 1, leave: 0, p: 1, s: 1, lean: 0 });
  return f => {
    if (f.vw > 2200 && !f.tall) f.v = Math.min(f.v, (f.vw - 2 * page()) / 89); // as --v in style.css
    if (!c.run) f = together;
    // The clip lies on whole cells of the pattern (style.css). How big a cell really is, only the stage knows.
    if (cell !== f.cell) { cell = f.cell; write(c.el, '--cell', cell + 'px'); c.boxes.clear(); stale = true; }
    if (stale) { ums.measure(f); stale = false; }
    const { s } = f;
    current = f.still ? 2 : actAt(s);
    // It never plays what is no longer on the screen: not another part, not another act, and no ums once they are all out.
    const over = f.leave > .6 || f.enter < .4 || (!f.still && (voice.act !== current || (current === 0 && (voice.playing === 'messy') !== isMessy())));
    if (voice.playing && over) voice.stop();
    if (f.still || s >= CUTS[0].hit) voice.finished = false; // from the first cut on, the label counts
    if (!f.still) { sounds(f); was = s; }
    grab.step(f, s >= END && f.leave < .05 && !voice.playing); showWords(f);

    // The three tools. Each one says where it is.
    const talking = voice.playing && voice.act === 2 ? voice : null, view = reframe.look(f, mix(TALKING, ASLEEP, grab.at));
    const cutting = s < MAGNET_HOME[1] || f.still ? ums.draw(f, voice.playing === 'messy' ? voice : null, voice.finished) : null; if (!cutting) ums.hide();
    const framed = reframe.draw(f, grab.near && !talking), stamped = captions.draw(f, talking);
    const busy = cutting?.x ? cutting : stamped.visible ? stamped : null, at = reframe.tool.position;
    held.x = at.x; held.y = -at.y - f.v * 12; held.z = at.z;
    if (busy) lampAt(f, busy); else if (framed) lampAt(f, held);
    if (!f.still) write(tall, '--grow', view.grow.toFixed(3));

    // The host. Until somebody presses the button this is a video without sound: the mouth goes on while the magnet rests, and all through the second act, so that
    // everyone sees who is talking. A blow of the stamp opens it, and so does the magnet when it pulls an um out.
    const idle = cutting?.calm === 1 && !f.still; invite(f, idle);
    const pulled = !voice.playing && cutting?.pull > .35, struck = !talking && stamped.visible && stamped.thump > .3;
    if (!voice.playing) { if (idle || current === 1) voice.mime(isMessy() ? 'messy' : 'clean', f.dt); else voice.rest(); }
    mood.mouth = f.still && !voice.playing || struck ? 'o' : pulled ? 'r' : voice.mouth; mood.um = voice.um >= 0; mood.said = voice.said;
    // While they talk they look at you, or at the pointer when it moves. When a tool works they watch it, and when the frame closes in, the side they lean to next.
    ahead.x = at.x + (sway(s + .012) < sway(s) ? -1 : 1) * f.vw * .2; ahead.y = -at.y;
    const pointer = f.mouse.idle < 3 ? f.mouse : null;
    mood.at = voice.playing ? null : idle ? pointer : busy || (framed && s < END ? ahead : pointer);
    mood.jump = cutting?.jump ?? 0; mood.sway = sway(s); mood.thump = stamped.thump; mood.glad = struck && s > HITS.at(-1);

    // The picture. A blow of the stamp pushes what is dithered and what lies on it in the page down together, by whole cells of the pattern, or the edges would fray.
    // The last blow shakes the words around it too.
    const give = Math.round(stamped.push * f.v / f.cell) * f.cell, k = span(s, ...COLOR); view.y += give;
    write(clip, 'transform', down(give)); for (const el of shaken) write(el, 'transform', down(stamped.push > .5 ? give * .2 : 0));
    // The color starts where the last blow landed, and runs out over the whole clip.
    if (k > 0) {
      const b = f.box(clip), hit = f.box(stamped.last), far = Math.hypot(Math.max(hit.cx - b.x, b.x + b.w - hit.cx), Math.max(hit.cy - b.y, b.y + b.h - hit.cy));
      color.x = hit.cx; color.y = hit.cy + give; color.soft = far * .3; color.r = k < 1 ? k * far * 1.3 : 1e5;
    }
    picture(f, view, act(f, view, mood), f.still ? 1 : smooth(span(f.enter, .55, .95)), k > 0 ? color : null);
  };
};
