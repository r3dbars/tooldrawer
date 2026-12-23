// The recording: which line is playing, how far it is, and the buttons that start and stop it.
import { LINES, SECONDS } from './page.js';
import recording from './assets/recording.mp3';

// What is playing: nothing, all of it, or the number of a line.
export const NOBODY = -2, ALL = -1;
// A line starts this many seconds before its first word, or right after the word before it. It needs that time to run back to sound, and the pencil to get there.
const EARLY = .42;

export const makeTalk = (S, c) => {
  const lines = c.$$('li'), buttons = c.$$('li button'), whole = c.$('.hear'), label = whole.querySelector('span'), hear = label.textContent;
  // `said` is the line that played last. It stays written until the page is scrolled again. `near` is the line somebody points at, or has reached with the keyboard.
  const talk = { who: NOBODY, said: NOBODY, near: NOBODY, time: 0, loud: 0 }; let where = 0, lit = NOBODY, ahead = 0;

  // The line that is playing has a square in place of its triangle.
  const light = line => { if (line === lit) return; lit = line; lines.forEach((li, i) => { li.classList.toggle('on', i === line); buttons[i].setAttribute('aria-pressed', i === line); }); };
  const show = () => { light(talk.who); whole.classList.toggle('on', talk.who === ALL); label.textContent = talk.who === ALL ? 'Stop' : hear; };
  const end = () => { talk.said = talk.who; talk.who = NOBODY; talk.loud = 0; where = S.scroll; show(); };
  // Less than two thirds of the chapter's last screen, or of its first, can still be seen.
  const away = () => S.scroll < c.top - S.vh * .35 || S.scroll > c.top + c.h - S.vh * .65;
  const start = i => Math.max(LINES[i - 1]?.at(-1)[2] ?? 0, LINES[i][0][1] - EARLY);
  // Pressing the same button again stops it. While all of it plays, so does the line that is being said.
  const say = who => {
    const again = talk.who === who || talk.who === ALL && who === lit; talk.near = NOBODY; S.sound.quiet(); if (again) return;
    const all = who === ALL, from = all ? 0 : start(who), to = all ? SECONDS : LINES[who].at(-1)[2] + .1;
    talk.who = who; talk.time = from; show(); if (all) S.tell('The recording is playing.');
    // The sound tells its time in steps. So the clock of the stage counts, and the sound keeps setting it. `ahead` is how far apart the two are.
    S.sound.clip(recording, { from, end, tick: (time, loud) => {
      const off = S.t - time - ahead; ahead += Math.abs(off) > .12 ? off : off * .12; talk.time = S.t - ahead; talk.loud = loud; if (time >= to || away()) S.sound.quiet();
    } });
  };
  whole.addEventListener('click', () => say(ALL));
  // The words lie over their button, so that they can be marked and copied. That is why the line listens and not the button, and why it stays quiet when a press has marked something.
  const marked = () => String(getSelection()); let before = '';
  lines.forEach((li, i) => {
    const b = buttons[i], near = () => { talk.near = i; }, far = () => { if (talk.near === i) talk.near = NOBODY; };
    li.addEventListener('pointerdown', () => { far(); before = marked(); }); li.addEventListener('click', e => { if (!e.detail || marked().length < 3 || marked() === before) say(i); });
    li.addEventListener('pointerenter', e => { if (e.pointerType === 'mouse' && !e.buttons) near(); }); li.addEventListener('pointerleave', far);
    b.addEventListener('focus', () => { if (b.matches(':focus-visible')) near(); }); b.addEventListener('blur', far);
  });

  // Call this every frame, with the line that is being said while all of it plays.
  talk.follow = line => { if (talk.who === ALL) light(line); if (talk.said !== NOBODY && Math.abs(S.scroll - where) > 12) talk.said = NOBODY; };
  return talk;
};
