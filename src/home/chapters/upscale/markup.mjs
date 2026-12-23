// A photo the size of a stamp, and what the Image Upscaler makes of it. Both pictures are real: parrot-big.webp is the tool's own output for parrot-small.webp.
import { foot } from '../../parts/bits.mjs';

// The white paper of a postage stamp, round a picture that is 100 wide. Its holes are a dotted line in the colour of the page, drawn along the edge:
// sixteen dots on each side, starting half a step in, so that every corner keeps its tooth.
const paper = `<svg class="paper" aria-hidden="true" viewBox="0 0 110 110"><rect width="110" height="110" fill="currentColor" stroke="var(--bg)" stroke-width="4" stroke-linecap="round" stroke-dasharray="0 6.875" stroke-dashoffset="-3.4375"/></svg>`;

export default `<section class="ch upscale" id="upscale" style="--hold:3"><div class="pin">
<h2 aria-label="Too small? Not anymore."><small data-in>Too small?</small> <span>Not anymore.</span></h2>
<div class="stamp">${paper}<img src="asset:parrot-small.webp" width="224" height="224" alt="A parrot, the size of a postage stamp."></div>
<div class="bird"><img src="asset:parrot-big.webp" width="896" height="896" alt="A blue and yellow parrot, very close."></div>
<div class="glass" aria-hidden="true"><b class="words">Too small</b><div class="view"></div><i class="line"></i></div>
<div class="toy" data-live aria-hidden="true"><i class="him"></i><div class="held"><i class="halo"></i><i class="grip"></i></div></div>
<i class="dusk" aria-hidden="true"></i>
${foot('upscale', 'A small picture goes in, one up to four times as wide and as tall comes out. It guesses the finest detail, so check faces and small print.')}
</div><input class="slide" data-live type="range" min="0" max="100" step="4" value="64" aria-label="Look closer: move the lens across the parrot"></section>`;
