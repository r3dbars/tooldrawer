// The person who built the drawer. The chat box asks one more question, and he pops up out of it to answer.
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

export default `<section class="ch justin" id="justin" style="--hold:1"><div class="pin">
<i class="place" aria-hidden="true"></i>
<div class="box print"><p>So who made this?<i class="caret" aria-hidden="true"></i></p><button class="send" aria-label="Send" data-live>${icon.up}</button></div>
<div class="hole"><div class="him"><img src="asset:justin.webp" width="124" height="154" alt="Pixel art of Justin. He looks out of a drawer, smiles and waves. He has orange hair and a blue hoodie, and holds a graphics card."><i class="fans"></i><i class="face"></i><i class="eyes"></i><i class="card"></i><i class="arm"></i></div><button class="poke" aria-label="Poke Justin" data-live></button></div>
<div class="says"><div class="paper">
<div class="hello"><h2>Hi, I’m Justin.</h2></div>
<div class="letter">${LETTER.map(p => `<p>${bind(p)}</p>`).join('\n')}
<p class="gloss">Hugging Face is a website where people share AI models.</p>
<p class="links">${LINKS.map(([href, text]) => `<a href="${href}">${text}</a>`).join('\n')}</p></div>
</div></div></div></section>`;
