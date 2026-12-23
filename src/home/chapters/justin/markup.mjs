// The portrait introduces Justin. Keep the full note and contact links as live text.
import { icon } from '../../parts/bits.mjs';

// His own words, from the note on the current site, cut only between sentences. Please don't edit them without him.
// A line never ends at a ~, and never after a lone "I" or "a". So the lines break where you would take a breath, in every window and every browser.
const LETTER = [
  'Every week, I see something on Hugging~Face~and~think, <em>Oh,~that’s~really~cool. I know exactly what~I’d~use~that~for.</em>',
  'Then I start figuring out how to actually use~it. Honestly,~it’s~a~bit~of~a~mess.',
  'So I started building the little apps I wish came with these models. I put them all in one place and called~it~ToolDrawer.',
  'I love figuring out how small I can make a model and still get a~good~result. Can~I get it to run on my phone? Can~I send you a link and have~it~work~on~yours?',
];
const bind = text => text.replace(/\b(I|a) /g, '$1~').replaceAll('~', '\u00a0');
const LINKS = [['mailto:hello@tooldrawer.app', 'Write to Justin'], ['https://x.com/betkerbuilds', 'X @betkerbuilds'], ['https://github.com/r3dbars', 'GitHub @r3dbars']];

export default `<section class="ch justin" id="justin" aria-labelledby="justin-title">
<button class="question" type="button" data-live aria-label="So who made this? Say hello to Justin">So who made this?<span>${icon.up}</span></button>
<div class="story">
<div class="him">
  <div id="mascot">
<img src="asset:portrait.png" width="832" height="832" alt="Justin in a blue hoodie holding a graphics card.">
<canvas width="240" height="222" aria-hidden="true"></canvas>
<button class="hello-hit" type="button" aria-label="Wave to Justin"></button>
<button class="fans-hit" type="button" aria-label="Spin the graphics card fans"></button></div>
<h2 id="justin-title">Hi, I’m <span>Justin.</span></h2>
<p class="hint" aria-hidden="true">Tap me or the fans</p>
<span class="sr response" aria-live="polite"></span></div>
<div class="letter">${LETTER.map(p => `<p>${bind(p)}</p>`).join('\n')}
<p class="gloss">Hugging Face is a website where people share AI models.</p>
<p class="links">${LINKS.map(([href, text]) => `<a href="${href}">${text}</a>`).join('\n')}</p></div>
</div></section>`;
