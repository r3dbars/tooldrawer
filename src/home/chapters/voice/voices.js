// The buttons, and the recordings behind them. A voice only ever talks because somebody has pressed something.
// "Hear it" lets the chosen voice read the lines. A name chooses a voice, and the voice introduces itself.
// Anybody can be interrupted: by another button, by the same one again, or by leaving the chapter (here as soon as nothing of it is on the screen, and earlier in index.js).
import { CLIPS } from './clips.js';
import { REELS } from './film.js';
import { VOICES } from './words.mjs';

const TWICE = 450; // a second press this soon is a double click, so it doesn't stop anybody, in ms

// Phones play the sounds of a page like the sounds of a game, and an iPhone with its ring switch off swallows them. Somebody who presses "Hear it" wants to hear it.
const speakUp = on => { if (navigator.audioSession) navigator.audioSession.type = on ? 'playback' : 'auto'; };

// `redraw()` is for pages that hold still.
export const makeVoices = (S, c, redraw) => {
  const names = c.$$('.who'), listen = c.$('.listen'), label = c.$('.listen span'), hearIt = label.textContent;
  // `who` is the chosen voice. `kind` is 'read' while it reads the lines, 'hello' while it introduces itself, and empty when nobody talks.
  // `on` as soon as there is something to hear: then `reel` is the film to it, `T` the time in it and `loud` how loud it is right now, 0 to 1.
  const me = { who: VOICES[0], kind: '', on: false, reel: null, T: 0, loud: 0 };
  let turn = 0, began = 0, open = 0; // every recording gets a number, so one that was cut off can't change anything any more. `open` is how far the mouth is open.

  const show = () => {
    const reading = me.kind === 'read'; listen.classList.toggle('on', reading); label.textContent = reading ? 'Stop' : hearIt;
    names.forEach((b, i) => { const on = VOICES[i] === me.who; b.setAttribute('aria-pressed', on); b.classList.toggle('talks', on && !!me.kind); b.style.removeProperty('--mouth'); });
  };
  // The orange line under the one who is talking opens and shuts with the voice, like a mouth.
  const mouth = loud => { if (S.still) return; open += (loud - open) * .45; names[VOICES.indexOf(me.who)].style.setProperty('--mouth', (3 + 5 * open).toFixed(1) + 'px'); };
  const rest = () => { me.kind = ''; me.on = false; me.loud = open = 0; speakUp(false); show(); redraw(); };

  const say = async (voice, kind) => {
    const mine = ++turn; began = performance.now(); me.who = voice; me.kind = kind; show(); speakUp(true); S.tell(`${voice.name} is ${kind === 'read' ? 'reading' : 'speaking'}.`);
    const playing = await S.sound.clip(CLIPS[voice.id][kind], {
      tick(time, loud) { if (mine !== turn) return; if (!c.group.visible) { me.stop(); return; } me.on = true; me.reel = REELS[voice.id][kind]; me.T = time; me.loud = loud; mouth(loud); if (S.still) redraw(); },
      end() { if (mine === turn) rest(); },
    }).catch(() => null);
    if (!playing && mine === turn) {
      rest();
      label.textContent = 'Try again';
      S.tell('Could not play this recording. Try again.');
    }
  };
  me.stop = () => { if (!me.kind) return; turn++; S.sound.quiet(); rest(); };

  const enough = () => { if (performance.now() - began > TWICE) me.stop(); };
  const read = () => { me.kind === 'read' ? enough() : say(me.who, 'read'); };
  for (const el of [listen, ...c.$$('.play')]) el.addEventListener('click', read);
  names.forEach((b, i) => b.addEventListener('click', () => { me.kind && VOICES[i] === me.who ? enough() : say(VOICES[i], 'hello'); }));
  return me;
};
