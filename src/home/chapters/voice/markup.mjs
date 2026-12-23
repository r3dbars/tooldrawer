// Text to Speech. A few typed lines go in at the back of a megaphone and come out of the front, enormous.
import { foot, icon } from '../../parts/bits.mjs';
import { HEADLINE, SCRIPT, SHOUTS, VOICES } from './words.mjs';

const words = line => line.split(' ').map(w => `<span>${w}</span>`).join(' ');

// Every letter is a little bigger than the one before it, so a word has the shape of sound leaving a horn.
// On a phone the last word goes on a second line, and two pieces get bigger when they break somewhere else.
const SMALL = .8, LARGE = 1.36, SECOND = { 'ToolDrawer': 'Drawer', 'typed it into': 'it into' };
const shout = says => {
  const size = i => (SMALL + (LARGE - SMALL) * i / (says.length - 1)).toFixed(3), at = says.length - (SECOND[says] ?? says.split(' ').at(-1)).length;
  const part = (from, to) => `<span>${[...says].slice(from, to).map((ch, i) => `<i style="--g:${size(from + i)}">${ch}</i>`).join('')}</span>`;
  return `<div class="shout${says === HEADLINE ? ' hear' : ''}"><div class="type">${at ? part(0, at) : ''}${part(at)}</div></div>`;
};

const who = ({ name, is }, i) => `<button class="who" aria-pressed="${!i}"><span><b>${name}</b> <i>${is}</i></span></button>`;
const booth = `<div class="booth" data-live><div role="group" aria-labelledby="voice-pick"><p class="small" id="voice-pick">Pick a voice</p><div class="cast">${VOICES.map(who).join('')}</div></div><button class="btn hi listen">${icon.play}${icon.stop}<span>${HEADLINE.slice(0, -1)}</span></button></div>`;

// Everything that comes out of the megaphone is for the eye only. The lines beside it are the real text, and the heading says "Hear it." once more for people who listen to the page.
// The giant headline can be pressed too, but only the white button is a button, so a keyboard and a screen reader find one and not two.
export default `<section class="ch voice" id="voice" style="--hold:1.2"><div class="pin">
<div class="line">
<div class="script"><h2>Write it. <span class="sr">${HEADLINE}</span></h2><p class="words">${SCRIPT.map(words).join('<br>')}<i class="caret" aria-hidden="true"></i></p></div>
<div class="air" aria-hidden="true" data-ok-overlap>${SHOUTS.map(shout).join('')}</div>
</div>
<div class="play" data-live aria-hidden="true"></div><div class="play" data-live aria-hidden="true"></div>
${foot('voice', 'Words go in, a recording comes out. English&nbsp;only.', booth)}
</div></section>`;
