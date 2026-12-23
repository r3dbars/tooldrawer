// Act 3. The stamp. First it prints its own heading, and then the captions, a line at a time. While the clip plays, it follows the voice instead of the scroll.
import { THREE } from '../../engine/forms.js';
import { stamp } from '../../engine/kit/index.js';
import { damp, easeIn, easeOut, hump, mix, smooth, span } from '../../engine/ease.js';
import { HITS, STAMP_HOME, STAMP_IN, TITLE } from './score.js';
import { fly, isClear, pickUp, putInFront } from './fly.js';
import { write } from './write.js';
import take from './assets/take.json' with { type: 'json' };

// The captions by the clock of the recording. A phrase comes a little early, so that a word can be read when it is said, but not before the last word of the
// phrase before it has been there for a moment. The stamp comes down on every line: the moment it begins, and the number of its first word.
const { words, captions } = take.clean, PHRASES = [], LINES = [];
let word = 0;
for (const { from, to, lines } of captions) {
  const at = word ? Math.max(from - .1, words[word - 1].s + .16) : from - .1;
  PHRASES.push({ at, to });
  lines.forEach((line, i) => { LINES.push({ at: i ? words[word].s - .1 : at, word }); word += line.split(' ').length; });
}

export const makeCaptions = (S, c) => {
  const it = pickUp(c, stamp()), lie = c.$('.lie.stamp'), clip = c.$('.clip');
  const title = c.$$('h2 .printed'), caps = c.$$('.cap'), hits = c.$$('.hit'), shownWords = c.$$('.caps b');
  const phraseOf = el => caps.indexOf(el.closest('.cap')), phraseOfHit = hits.map(phraseOf), phraseOfWord = shownWords.map(phraseOf);
  // Every blow: what it prints, when it lands, when the print goes away again, how long the way down, the pressing and the way up take, how far it pushes
  // the clip down, how much we see the stamp from above, and how high it flies on its way. In the heading we see it from right above and it stays low,
  // or its handle would cover the name in the header. What is printed on the clip stays until just before the first blow of the next phrase.
  const blows = [
    ...title.map((el, i) => ({ el, title: true, at: TITLE[i], until: 9, swing: .0036, stay: .0009, lift: .0036, push: 0, tilt: 1.62, arc: 0 })),
    ...hits.map((el, i) => {
      const next = phraseOfHit.findIndex(p => p > phraseOfHit[i]);
      return { el, title: false, at: HITS[i], until: next < 0 ? 9 : HITS[next] - .0035, swing: .0099, stay: .0018, lift: .0099, push: .5, tilt: 1.02, arc: .5 };
    }),
  ];
  // From the heading it has a long way to the clip.
  const first = title.length; blows[first - 1].lift = .014;
  // The last one draws back further, hits harder, and then leans on it longer than it needs to.
  const last = Object.assign(blows.at(-1), { swing: .0125, stay: .009, push: 1.5 });

  const pose = { x: 0, y: 0, z: 0, s: 1, rx: 0, ry: 0, rz: 0 }, at = new THREE.Vector3();
  // down: 0 waiting, 1 on the paper, below 0 drawing back. x, y: where it waits, and side: -1 on the left, 1 on the right. toX, toY: the middle of what it
  // is meant for. thump: how hard it presses right now, 0 to 1. push: how many poster units (f.v) the clip gives way.
  const blow = { down: 0, x: 0, y: 0, side: 1, toX: 0, toY: 0, tilt: 0, arc: 0, thump: 0, push: 0 };
  // What the others need to know. last: the place of the last blow, where the color starts.
  const out = { x: 0, y: 0, z: 0, thump: 0, push: 0, visible: false, last: last.el };
  let called = 0;

  // Every blow prints its line, a little squashed at first. In the heading it hardly gets wider, or it would touch the word before it.
  // The words of the heading only turn clear, because people who listen to the page need all of it.
  const print = ({ el, title, at, until }, s) => {
    const on = s >= at && s < until, squash = hump(span(s, at, at + .01));
    if (title) el.classList.toggle('away', !on); else S.dissolve(el, on ? 1 : 0);
    write(el, 'transform', squash > .01 ? `scale(${(1 + squash * (title ? .015 : .06)).toFixed(3)},${(1 - squash * .09).toFixed(3)})` : '');
  };
  // Every word as it is said. A new word comes up from a quarter of a line lower, as in the tool.
  const printSpoken = t => {
    let phrase = PHRASES.findLastIndex(p => t >= p.at);
    if (phrase >= 0 && t > PHRASES[phrase].to + 1.1) phrase = -1;
    hits.forEach((el, i) => { S.dissolve(el, phraseOfHit[i] === phrase ? 1 : 0); write(el, 'transform', ''); });
    shownWords.forEach((el, i) => {
      const age = t - words[i].s + .02, on = phraseOfWord[i] === phrase && age >= 0;
      write(el, 'opacity', on ? '' : '0');
      write(el, 'translate', on && age < .16 ? `0 ${(.25 * Math.exp(-28 * age)).toFixed(3)}em` : '');
    });
  };

  // Where it waits for blow number i. In the heading that is below the word that comes next, so that the others can be read. At the clip the host first
  // sees it coming from the left. From then on it stays at the right edge like a hand, and uncovers every line from its first letter to its last.
  const waitFor = (f, i, size) => {
    const q = blows[Math.min(i, blows.length - 1)], b = f.box(q.title ? q.el : clip);
    if (q.title) return { x: b.cx + size * .7, y: b.y + b.h + size * 2.1, side: -1 };
    return { side: i === first ? -1 : 1, x: i === first ? Math.max(b.x - size * 1.12, size * 1.1) : Math.min(b.x + b.w + size * 1.12, f.vw - size * 1.1), y: b.y + b.h * .62 };
  };
  const aim = ({ tilt, arc }, b, from) => Object.assign(blow, from, { toX: b.cx, toY: b.cy, tilt, arc });

  const followScroll = (f, s, size) => {
    const next = blows.findIndex(q => s < q.at + q.stay + q.lift), i = next < 0 ? blows.length - 1 : next, q = blows[i], up = q.at + q.stay;
    // It comes down from where it waited, and goes up to where it waits for the next one.
    aim(q, f.box(q.el), waitFor(f, s < q.at ? i : i + 1, size));
    const drawn = q === last ? .24 * hump(span(s, q.at - .0305, q.at - .0108)) : 0;
    blow.down = s < q.at ? easeIn(span(s, q.at - q.swing, q.at), 2.4) - drawn : 1 - easeOut(span(s, up, up + q.lift), 2);
    blow.thump = q.title ? 0 : hump(span(s, q.at, q.at + (q === last ? .02 : .009))); blow.push = blow.thump * q.push;
  };
  // The first line is one short word, and the stamp is still on its way then. So its first blow is the second line.
  const followVoice = (f, t, size) => {
    const next = LINES.findIndex((l, i) => i && t < l.at + .2), { at: hit, word } = LINES[next < 0 ? LINES.length - 1 : next];
    aim(last, f.box(clip), waitFor(f, blows.length, size)); blow.toY = f.box(shownWords[word]).cy;
    blow.down = t < hit ? easeIn(span(t, hit - .13, hit), 2.2) : 1 - easeOut(span(t, hit + .05, hit + .2), 2);
    blow.thump = hump(span(t, hit, hit + .14)); blow.push = blow.thump * .5;
  };

  // voice: the recording while the clip is being played in this act, or null.
  const draw = (f, voice) => {
    const { s } = f, size = f.v * (f.tall ? 11.8 : 8.4);
    for (const q of blows) if (q.title || !voice) print(q, s);
    if (voice) printSpoken(voice.t); else for (const el of shownWords) { write(el, 'opacity', ''); write(el, 'translate', ''); }
    if (f.still) {
      const p = f.box(lie);
      Object.assign(pose, { x: p.cx, y: p.cy, z: p.h * .6, s: p.h / 2.7, rx: .32, ry: .42, rz: .2 });
      fly(S, f, it, pose, p.w ? 1 : 0); putInFront(S, it, true);
      return out;
    }
    if (voice) followVoice(f, voice.t, size); else followScroll(f, s, size);
    // It draws back upward, because there is little room beside the clip.
    const { down, side, thump } = blow, close = Math.max(0, down), drawn = Math.max(0, -down);
    pose.x = mix(blow.x, blow.toX, close); pose.y = mix(blow.y, blow.toY, close) - (hump(down) * blow.arc + drawn * 2.6) * size;
    pose.z = mix(1.9, .4, close) * size; pose.s = size;
    // It tips over early on its way down, and leans back when it draws back. While it waits it sways a little.
    pose.rx = mix(.32, blow.tilt, Math.sqrt(close) - drawn); pose.ry = -mix(.42, 0, down) * side;
    pose.rz = -mix(.2, -.06, down) * side + (Math.sin(f.t * 1.1) * .03 + f.lean * .05) * (1 - close);
    // It comes out for its part of the scroll, and also when someone presses Play. Then it comes from behind the picture, or it would fly across a talking face, and
    // it goes home behind it too, so that nothing lies on the new color.
    called = damp(called, voice ? 1 : 0, voice ? 7 : 10, f.dt); if (called < .004) called = 0;
    const home = smooth(span(s, ...STAMP_HOME)), homeward = home > 0 && !voice, k = Math.max(smooth(span(s, ...STAMP_IN)) * (1 - home), smooth(called));
    const behind = homeward || (voice && k < .97); if (behind) pose.z = -320;
    fly(S, f, it, pose, k, homeward ? -1 : 1); putInFront(S, it, !behind && isClear(f, it, k));
    if (it.visible) {
      // Its rubber has to be on the spot, not its middle.
      it.updateMatrix(); at.copy(it.userData.face.position).applyMatrix4(it.matrix);
      it.position.x -= (at.x - it.position.x) * k; it.position.y -= (at.y - it.position.y) * k * close;
    }
    const works = k > .5 || voice ? 1 : 0;
    out.x = it.position.x; out.y = -it.position.y; out.z = it.position.z; out.visible = it.visible; out.thump = thump * works; out.push = blow.push * works;
    return out;
  };
  return { draw };
};
