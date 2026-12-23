// A recording, exactly as Speech to Text typed it. Every word is plain text from the start: the sound lies under it and the pencil goes over it.
import { readFileSync } from 'fs';
import { device, foot, icon } from '../../parts/bits.mjs';

const { lines } = JSON.parse(readFileSync(new URL('./assets/recording.json', import.meta.url), 'utf8'));
// Where a line has to wrap, "a voice note" and "an interview" stay in one piece.
const space = word => /^(an?|voice)$/.test(word) ? '&nbsp;' : ' ';
const line = words => {
  const text = words.map(([w]) => w).join(' '), spans = words.map(([w]) => `<span>${w}</span>${space(w)}`).join('').trim();
  // The button lies under its line instead of holding the words. So they can be marked, and they are still there when there is no 3D and the button isn't.
  return `<li><button data-live aria-pressed="false" aria-label="Hear this line: ${text}"><i>${icon.play}${icon.stop}</i></button><p>${spans}</p></li>`;
};

// The heading breaks on tall screens only. The hint makes one sentence with the button, which stands at the right on a computer and at the left on a phone.
export default `<section class="ch transcribe" id="transcribe" style="--hold:2.2"><div class="pin">
<div class="in"><h2 data-in>Turn talking <br>into text.</h2><ol>${lines.map(line).join('')}</ol></div>
${foot('transcribe', 'Talk into it, or choose an audio or video file. English only. Check the names and numbers.', `<div class="play"><p class="small or" data-live aria-hidden="true">${device('Pick a line, or', 'or pick a line.')}</p><button class="btn hi hear" data-live>${icon.play}${icon.stop}<span>Hear the recording</span></button></div>`)}
</div></section>`;
