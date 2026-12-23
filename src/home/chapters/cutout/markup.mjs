// A photo hides the headline. The scissors cut round the headphones, the background falls off the page,
// and what was behind it all along is the word "background".
import { foot } from '../../parts/bits.mjs';

const aside = '<div class="aside"><button class="push btn" type="button" data-live>Give them a push</button></div>';

export default `<section class="ch cutout" id="cutout" style="--hold:2.8"><div class="pin">
<h2>Lose the <span class="line">background.</span></h2>
<div class="hang" role="img" aria-label="A pair of orange headphones. The background is gone."><img src="asset:headphones-cutout.webp" alt="" width="1648" height="1648" draggable="false"></div>
${foot('cutout', 'A photo goes in, a PNG with nothing behind it comes out. <span>Check the edges around fine hair.</span>', aside)}
</div></section>`;
