// The chat box: everything that is written in it, by the film or by the visitor.
import { clamp, damp } from '../../engine/ease.js';
import { makeVoice } from './voice.js';
import { answer } from './words.js';

const JOIN = '\u2060'; // Invisible, and never breaks a line. It keeps the caret on the last line when nothing comes after it.
const AWAY = 150; // px. Once the page has been scrolled this far, somebody's own request makes way for the film again.

// send: called when the visitor presses send while the film is still writing. False if there was nothing to send.
// reply: called with what words.js made of their own request.
export const makeBox = (S, c, { send, reply }) => {
  const el = c.$('.box'), $ = q => el.querySelector(q), $$ = q => [...el.querySelectorAll(q)];
  const you = $('.you'), typed = $('.typed'), rest = $('.rest'), field = $('.field'), button = $('.send'), whos = $$('.who span');
  const sent = $('.told .sent'), they = $('.told .they'), article = $('.article'), play = $('.play'), voice = makeVoice(S, el);
  const mine = $('.mine'), links = $$('.mine a'), linkTo = tool => links.find(a => a.dataset.tool === tool);
  // The requests are in the page as ordinary text, in a list for people who can't see the film.
  const turns = [...document.querySelectorAll('.ask-add .script li')].map(li => ({
    tool: li.dataset.tool, app: li.dataset.app, asks: li.querySelector('.q').textContent, says: li.querySelector('.a').innerHTML, // with its two lines
  }));
  // Writes to the page only when something has changed.
  const was = {}, set = (name, value, write) => { if (was[name] !== value) { was[name] = value; write(value); } };
  const withKeys = () => document.documentElement.classList.contains('keys'); // Somebody gets around with the keyboard.

  /* ---------- the visitor's own request ---------- */
  // state: '' while the film runs, 'write' while they write, 'reply' once the box has answered. tool: which one they need, or null.
  // since: seconds since the answer. y: where the page was scrolled to then, null until the next frame has looked.
  const own = { state: '', tool: null, since: 0, y: null };
  let theirs = 0; // How far their words have taken the place of the film's, 0 to 1.
  const start = () => {
    if (own.state === 'write') return;
    voice.stop(); Object.assign(own, { state: 'write', tool: null, y: null });
  };
  const stop = () => {
    Object.assign(own, { state: '', tool: null }); field.value = '';
    if (document.activeElement === field) field.blur();
  };
  const ask = text => {
    const got = answer(text, tool => linkTo(tool).dataset.name), link = got.tool ?? (got.more ? 'none' : '');
    Object.assign(own, { state: 'reply', tool: got.tool, since: 0 }); field.value = '';
    mine.querySelector('.sent').textContent = text; mine.querySelector('.they').textContent = got.says;
    links.forEach(a => a.classList.toggle('on', a.dataset.tool === link));
    if (S.mouse.touch) field.blur(); // The phone's keyboard makes way for the tool.
    S.tell(got.says); reply(got); S.redraw?.();
  };
  const write = () => { start(); S.redraw?.(); };
  field.addEventListener('focus', write);
  if (document.activeElement === field) start();
  field.addEventListener('input', write);
  field.addEventListener('blur', () => { if (own.state === 'write' && !field.value.trim()) stop(); S.redraw?.(); });
  field.addEventListener('keydown', e => {
    if (e.key === 'Escape') stop();
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); el.requestSubmit(); }
  });
  el.addEventListener('submit', e => {
    e.preventDefault(); const text = field.value.trim();
    if (voice.on) voice.stop();
    else if (own.state === 'write' && text) ask(text);
    else if (own.state || !send()) field.focus({ preventScroll: true });
  });
  // The whole front is the text field, apart from what can be pressed. After an answer it is empty again, ready for the next request.
  el.addEventListener('click', e => { if (!e.target.closest('a,button')) { write(); field.focus({ preventScroll: true }); } });

  // Play is hidden while George talks, so somebody on the keyboard goes on to the button that stops him.
  play.addEventListener('click', () => { voice.play(); if (withKeys()) button.focus({ preventScroll: true }); });

  let near = false;
  el.addEventListener('pointerenter', e => { near = e.pointerType === 'mouse'; });
  el.addEventListener('pointerleave', () => { near = false; });

  return {
    el, turns, own, voice, letters: turns.map(turn => turn.asks.length),
    // near: the pointer is on the box. busy: somebody is writing in it, listening to it, or in it with the keyboard.
    get near() { return near; },
    get busy() { const at = document.activeElement; return voice.on || !!own.state || at === field || (withKeys() && el.contains(at)); },

    // q: what film.js says about this moment. shown: how much of the film's words can be seen, 0 to 1.
    draw(q, f, shown) {
      // Tab and the phone's keyboard can both scroll the field into view
      // before the first letter arrives. Keep it ready for typing.
      const writing = own.state === 'write' && (field.value || document.activeElement === field);
      own.since += f.dt;
      if (own.y === null || writing || (own.state === 'reply' && own.since < .9)) own.y = f.scroll;
      if (own.state && Math.abs(f.scroll - own.y) > AWAY) stop();
      const goal = own.state ? 1 : 0; theirs = f.still || Math.abs(theirs - goal) < .01 ? goal : damp(theirs, goal, 14, f.dt);
      set('field', own.state === 'write', on => field.classList.toggle('on', on));
      S.dissolve(mine, own.state !== 'reply' ? 0 : f.still ? 1 : clamp(own.since / .4));

      // The film's words: the request being written, or what stands there when nothing is.
      const turn = turns[q.turn], film = (1 - theirs) * shown, hint = q.over ? 'Your turn.' : q.empty ? 'Ask ChatGPT or Claude' : '', words = hint || turn.asks, n = hint ? 0 : q.typed;
      set('words', words + n, () => { typed.textContent = words.slice(0, n); rest.textContent = words.slice(n) + JOIN; });
      set('hint', hint, () => { you.classList.toggle('hint', !!hint); you.classList.toggle('turn', q.over); });
      S.dissolve(you, q.big * film);
      // Then the same request, small, with the answer under it.
      set('told', turn, () => { sent.textContent = turn.asks; they.innerHTML = turn.says; });
      S.dissolve(sent, q.answer * film); S.dissolve(they, voice.on ? 0 : q.answer * film);

      // George can be played for as long as his answer is there.
      const george = turn.tool === 'voice' && q.answer > .5 && !own.state; if (voice.on && !george && !f.still) voice.stop();
      set('play', george && !voice.on, on => play.classList.toggle('on', on));
      set('article', voice.on && !f.still, on => article.classList.toggle('on', on));
      set('talking', voice.on, on => { el.classList.toggle('talking', on); button.setAttribute('aria-label', on ? 'Stop' : 'Send'); });

      // The lower line: which assistant this is, while the film runs.
      set('who', own.state || q.over ? '' : turn.app, who => whos.forEach(w => w.classList.toggle('on', w.dataset.app === who)));
      set('press', Math.round((q.answer < .02 ? q.press : 0) * 20), press => button.style.setProperty('--in', 1 - press * .008)); // The button goes in.
    },
  };
};
