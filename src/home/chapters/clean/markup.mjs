// A recording, drawn as a sound wave: 120 bars, as high as the voice is loud. The traffic lies on top of it, on the stage, and the brush wipes it off.
// Both waves are real. recording.json was measured from the two sound files: the noisy one, and what Clean Up Audio gave back for it.
import { readFileSync } from 'fs';
import { foot, icon } from '../../parts/bits.mjs';

const { clean, noisy, lines } = JSON.parse(readFileSync(new URL('./assets/recording.json', import.meta.url), 'utf8'));
// --h is the voice. --t is the higher one of two neighbours, for tall screens, which have room for every second bar. --n is the noisy recording, for when there is no stage.
const bar = (h, i) => `<i style="--h:${h};--t:${Math.max(h, clean[i + 1] ?? 0)};--n:${noisy[i]}"></i>`;
const words = lines.map(([, , text]) => text);

const hear = `<div class="hear" data-live><button class="btn hi">${icon.play}${icon.stop}<span>Hear it</span></button>
<div class="switch" role="group" aria-label="Which one you hear and see"><button class="pick" aria-pressed="true">Before</button><button class="pick" aria-pressed="false">After</button></div></div>`;

export default `<section class="ch clean" id="clean" aria-label="Clean Up Audio" style="--hold:2.4"><div class="pin">
<h2 data-in>Wipe the noise <br>off a recording.</h2>
<div class="sound">
<div class="wave" role="img" aria-label="A recording as a sound wave. A man says: ${words.join(' ')}">${clean.map(bar).join('')}</div>
<div class="tags small"><p class="before"><b>Before:</b> traffic all over it</p><p class="after"><b>After:</b> only the voice</p></div>
<div class="talk" data-live><p class="tip" style="visibility:hidden">Drag the brush to wipe it yourself.</p><ol class="said">${words.map(w => `<li style="visibility:hidden">${w}</li>`).join('')}</ol></div>
<input class="sr" type="range" min="0" max="100" step="5" value="0" aria-label="How much of the noise is wiped off" data-live><div class="grip" data-live></div>
</div>
${foot('clean', 'A recording goes in, a clean one comes out. <br>It takes out steady noise: traffic, a fan, a hum. <br>It can’t take out echo or other people talking.', hear)}
</div></section>`;
