// Reveal the portrait as it comes into view. Once the
// reader reaches the note it stays readable, including during a replay.
import { span } from '../../engine/ease.js';

export default (S, c) => {
  const portrait = c.$('#mascot'), greeting = c.$('h2');
  let replay = null;
  c.$('.question').addEventListener('click', () => {
    replay = S.t;
    S.sound.ui('tok', { v: .45 });
    S.tell('Hi, I’m Justin.');
  });
  return f => {
    const k = replay === null ? span(f.enter, .12, .68) : span(f.t - replay, 0, .86);
    if (k === 1) replay = null;
    S.dissolve(portrait, span(k, 0, .78));
    S.dissolve(greeting, span(k, .54, 1));
  };
};
