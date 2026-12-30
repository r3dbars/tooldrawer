// The recording: with the traffic and without it, locked together, so you can go from one to the other at any moment without losing the place.
// What he says shows one sentence at a time, so it works without sound too.
import noisy from './assets/noisy.mp3';
import clean from './assets/clean.mp3';
import { lines } from './assets/recording.json';
import { toward } from './moves.js';

export const PAUSE = [lines[1][1], lines[2][0]]; // seconds. He has asked "Can you hear the traffic?" and is about to say "Now you can't."
const EARLY = .12; // his words show this much before he says them
// An iPhone with its ring switch off would play this without a sound, unless the page says that it is a recording and not a beep.
const session = type => { if (navigator.audioSession) navigator.audioSession.type = type; };

// begin() is called when he starts, and says if the brush has a part in it: then pause() is called in the pause after his question. choose(clean) is the switch.
// heard(time) says how much of the traffic is gone at the moment that is being played, and share() how much of it is gone in the picture, 0 to 1.
export const makeVoice = (S, c, { begin, pause, choose, heard, share }) => {
  const button = c.$('.hear .btn'), label = c.$('.hear .btn span'), sides = c.$$('.switch button'), said = c.$$('.said li'), shown = said.map(() => 0);
  let clip = null, asked = false, staged = false, chosen = null, time = 0, line = -1, side = 0; // chosen: 0 for Before and 1 for After, for as long as nobody else has the brush

  const say = i => { if (i === line) return; line = i; if (S.still) S.redraw(); };
  // How much of the traffic is gone now, 0 to 1. The switch works at once, wherever the brush is by then.
  const gone = () => chosen ?? (asked ? heard(time) : share());
  const tick = t => {
    time = t; say(lines.findLastIndex(([start]) => t >= start - EARLY));
    if (staged && t >= PAUSE[0]) { staged = false; pause(); }
    clip?.mix(gone());
  };
  const ask = on => { asked = on; button.classList.toggle('talking', on); label.textContent = on ? 'Stop' : 'Play recording'; session(on ? 'playback' : 'auto'); };
  const stopped = () => { clip = null; staged = false; ask(false); say(-1); };
  const play = async () => {
    S.sound.quiet(); ask(true); time = 0; chosen = null; staged = begin(); S.tell(staged ? 'Playing. First with the traffic, then without it.' : 'Playing.');
    clip = await S.sound.pair(noisy, clean, { tick, end: stopped, mix: gone() }).catch(S.sound.quiet);
  };
  button.addEventListener('click', () => { asked ? S.sound.quiet() : play(); });
  // Whoever takes over decides from then on. When Before is up already and nothing plays, there is nothing to change: then somebody wants to hear it.
  sides.forEach((b, i) => b.addEventListener('click', () => { if (!asked && !i && !side) return play(); staged = false; chosen = i; choose(i === 1); clip?.mix(i); }));

  // The switch shows what you hear. When it is quiet it shows what you see: "After" when a good part is clean.
  const step = dt => {
    const i = gone() > .6 ? 1 : 0; if (i !== side) { side = i; sides.forEach((b, n) => b.setAttribute('aria-pressed', n === i)); }
    // The sentence that was there goes before the next one comes.
    let free = true;
    for (let n = 0; n < said.length; n++) if (n !== line && shown[n]) { shown[n] = toward(shown[n], 0, dt / .1); if (shown[n]) free = false; }
    if (line >= 0 && free) shown[line] = toward(shown[line], 1, dt / .22);
    for (let n = 0; n < said.length; n++) S.dissolve(said[n], shown[n]);
  };
  return {
    step, playing: () => asked, time: () => clip ? time : -1,
    waiting: early => staged && time > PAUSE[0] - early, // is the brush about to do its part?
    alone: () => { staged = false; chosen = null; },     // somebody else has the brush now
  };
};
