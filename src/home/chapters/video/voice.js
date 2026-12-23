// "Hear it". The host's recording, before the magnet or after it. The mouth, the words and the captions all follow the clock of the sound.
import messy from './assets/messy.mp3';
import clean from './assets/clean.mp3';
import take from './assets/take.json' with { type: 'json' };

// mouths: which mouth, 60 times a second. take.json has it in runs: "9c 14r" is closed for 9 and then round for 14.
const read = (sound, { words, seconds, mouth }) => ({ sound, words, seconds, ums: words.filter(w => w.um), mouths: mouth.split(' ').map(run => run.at(-1).repeat(parseInt(run))).join('') });
const TAKES = { messy: read(messy, take.messy), clean: read(clean, take.clean) };
const SAYS = { messy: 'Playing the video with its ums.', clean: 'Playing the video without its ums.' };
// How many of them have begun.
const begun = (list, t) => { let n = 0; while (n < list.length && t >= list[n].s) n++; return n; };
// How long the host is quiet before the silent video starts again, in seconds.
const REST = 2.4;
// An iPhone with its ring switch off would play this without a sound, unless the page says that it is a recording and not a beep.
const session = type => { if (navigator.audioSession) navigator.audioSession.type = type; };

export const makeVoice = (S, c) => {
  const lines = c.$('.lines'), all = c.$$('.lines b, .lines del'), kept = all.filter(e => e.tagName === 'B');
  // In the messy take the host says everything, in the clean one the ums are gone. This is the place of each kept word in both.
  const place = { messy: kept.map(e => all.indexOf(e)), clean: kept.map((e, i) => i) };
  // playing: 'messy', 'clean' or null. t: seconds. act: where it was started. mouth: 'c' closed, 'h' half open, 'o' open or 'r' round.
  // um: which of the ums it is at, or -1. ums and said: how many ums, and how many words with them, have begun. finished: the messy take has been played to its end.
  const v = { playing: null, t: 0, act: 0, mouth: 'c', um: -1, ums: 0, said: 0, finished: false };
  const go = (name, t) => {
    const { words, ums, mouths } = TAKES[name];
    v.mouth = mouths[Math.floor(t * 60)] ?? 'c'; v.said = begun(words, t + .03); v.ums = begun(ums, t); v.um = v.ums && t < ums[v.ums - 1].e ? v.ums - 1 : -1;
  };

  // The words that have been said are bright, the rest wait. count: how many have been said, or -1 when nothing is playing.
  let lit = -1, clock = 0;
  const light = count => {
    if (lit === count) return;
    lit = count; lines.classList.toggle('playing', count >= 0);
    kept.forEach((e, i) => e.classList.toggle('said', count >= 0 && place[v.playing][i] < count));
  };
  v.rest = () => { clock = 0; v.mouth = 'c'; v.um = -1; v.ums = v.said = 0; };
  // The video without its sound: only the mouth goes on, for as long as nobody has pressed the button.
  v.mime = (name, dt) => { clock = (clock + dt) % (TAKES[name].seconds + REST); go(name, clock); };

  const done = () => { v.finished ||= v.playing === 'messy' && v.t > TAKES.messy.seconds - .2; v.playing = null; v.rest(); light(-1); session('auto'); S.redraw?.(); };
  v.stop = () => { if (v.playing) S.sound.quiet(); };
  v.play = (name, act) => {
    // Starting a recording ends the one before it, and that calls done(). So take over only after that.
    S.sound.quiet();
    v.playing = name; v.act = act; v.t = 0; S.tell(SAYS[name]); session('playback'); S.redraw?.();
    const tick = t => {
      if (t > 0 && !c.group.visible) return v.stop(); // someone jumped to another part of the page, where nobody but this clock would know that it still plays
      v.t = t; go(name, t); light(v.said); S.redraw?.();
    };
    S.sound.clip(TAKES[name].sound, { tick, end: done }).catch(v.stop); // it could not be read
  };
  return v;
};
