// Why Justin makes this, one card at a time: who he is, what he loves, what everyone gets wrong about it, and what he wants.
// It is written to be said out loud. Keep every word and contact link as live text, and please don't edit the words without him.
const bind = text => text.replace(/\b(I|a) /g, '$1~').replaceAll('~', '\u00a0'); // a line never ends at a ~, and never after a lone "I" or "a"
const card = (big, small = '', more = '', cls = '') => `<div class="card${cls}"><p class="want">${bind(big)}</p>${small && `<p>${bind(small)}</p>`}${more}</div>`;
// The question he answers. It is typed one letter at a time, so every letter is its own element, and a screen reader gets the whole sentence.
const ASKED = ['So who', 'made this?'].map(part => `<span>${[...part].map(c => c === ' ' ? ' ' : `<i>${c}</i>`).join('')}</span>`).join(' ');
const LINKS = [['mailto:hello@tooldrawer.app', 'Write to Justin'], ['https://x.com/betkerbuilds', 'X @betkerbuilds'], ['https://github.com/r3dbars', 'GitHub @r3dbars']];

// The cards and the pictures in scenes.js go together, in the same order.
export default `<section class="ch justin" id="justin" aria-labelledby="justin-title"><div class="frame">
<canvas class="scene" aria-hidden="true"></canvas>
<p class="asked"><span class="sr">So who made this?</span><span class="typed" aria-hidden="true">${ASKED}</span></p>
<div class="card first"><h2 id="justin-title">Hi, I’m <span>Justin.</span></h2><p class="want">${bind('I love local AI.')}</p><p>${bind('I’m a developer, and I’ve been playing with local AI models since~2023.')}</p></div>
<div id="mascot">
<img src="asset:portrait.png" width="832" height="832" alt="Justin in a blue hoodie holding a graphics card.">
<canvas width="240" height="222" aria-hidden="true"></canvas>
<button class="hello-hit" type="button" aria-label="Wave to Justin"></button>
<button class="fans-hit" type="button" aria-label="Spin the graphics card fans"></button></div>
<span class="sr response" aria-live="polite"></span>
${card('Local AI runs right on your own phone or~computer.')}
${card('Everyone compares local AI to the big AI~models.', 'I think that’s the wrong way to look at~it.')}
${card('So many small local AI models are great at one~thing.', 'Reading out loud. Typing up a~recording. Cutting the background out of a~photo.')}
${card('I want to make local AI easy for~everyone.', 'So I made ToolDrawer. The tools run right in a web~page.', `
<p class="links">${LINKS.map(([href, text]) => `<a href="${href}">${text}</a>`).join('\n')}</p>`, ' last')}
<a class="press try" href="#tools">Try one<span class="sr"> of the tools</span></a>
</div></section>`;
