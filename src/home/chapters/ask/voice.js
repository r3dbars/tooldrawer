// George. He reads the article out loud, and its words turn white one by one as he gets to them.
import george from './assets/george.mp3';

const EARLY = .06; // A word lights up a moment before he says it, in seconds. That looks like the same moment.

export const makeVoice = (S, box) => {
  const lines = [...box.querySelectorAll('.article span')], words = [...box.querySelectorAll('.article b')].map(el => ({ el, at: el.dataset.at - EARLY, heard: false }));
  const starts = lines.map(line => line.firstElementChild.dataset.at - EARLY);
  const hear = document.querySelector('.ask-add .hear'); // The same button in the list, for people who asked for less movement.
  // on: he is talking. loud: how loud at this moment. part: how much of the article he has read, 0 to 1.
  const voice = { on: false, loud: 0, part: 0 }; let shown = -1;
  const show = n => { if (n !== shown) { shown = n; lines.forEach((line, i) => line.classList.toggle('on', i === n)); } };
  const talking = on => {
    voice.on = on; voice.loud = voice.part = 0; show(0);
    hear.classList.toggle('on', on); hear.lastChild.textContent = on ? 'Stop' : 'Play'; S.redraw?.();
  };

  voice.stop = () => { if (voice.on) S.sound.quiet(); };
  voice.play = () => {
    talking(true); S.tell('George reads the article.');
    S.sound.clip(george, {
      tick(t, loud, long) {
        show(Math.max(0, starts.findLastIndex(from => t >= from))); voice.loud = loud; voice.part = t / long;
        for (const word of words) if (word.heard !== t >= word.at) { word.heard = !word.heard; word.el.classList.toggle('heard', word.heard); }
        S.redraw?.();
      },
      end() { talking(false); },
    });
  };
  hear.addEventListener('click', () => { if (voice.on) voice.stop(); else voice.play(); });
  return voice;
};
