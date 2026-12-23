// One video, three tools. A host talks into a microphone: the ums come out, the picture gets tall, the captions go on.
// Everything is here from the start. Without motion or without 3D it reads as a normal page with the finished clip on it.
import { foot, icon, SITE, TOOLS } from '../../parts/bits.mjs';
import { COUNTS, HOLD, START } from './score.js';
import take from './assets/take.json' with { type: 'json' };

/* What the host says. `um` is a filler and `...` a long silence. A slash begins a new line, `/phone` only on a phone and `/desk` only on anything wider.
   An underscore holds words together that move as one piece. */
const SCRIPT = 'um Hi. / It’s um just / me_today. ... My / co-host_is um /phone asleep. ... We’re /desk um /phone very_professional.';
// How long the silences are in the recording, in seconds. They are as wide as they are long.
const silences = take.messy.cuts.filter((_, i) => take.messy.cutKinds[i] === 'silence').map(([from, to]) => +(to - from).toFixed(3));
const words = text => text.replace("'", '’').split(/[ _]/).map(w => `<b>${w}</b>`).join(' ');
const piece = p => p === 'um' ? '<del>um</del>' : p === '...' ? `<i class="hole" style="--s:${silences.shift()}"></i>`
  : p[0] === '/' ? `<br${p[1] ? ` class="on-${p.slice(1)}"` : ''}>` : `<span class="run">${words(p)}</span>`;
const lines = SCRIPT.split(' ').map(piece).join(' ');

/* The captions, in the tool's own "Stack" style. One phrase is on the screen at a time. The stamp prints one .hit with every blow, and the last phrase gets two. */
const caps = take.clean.captions.map(({ lines }, i, all) => (i < all.length - 1 ? [lines] : lines.map(line => [line]))
  .map(hit => `<span class="hit">${hit.map(words).join('<br>')}</span>`).join('')).map(hits => `<span class="cap">${hits}</span>`).join('');

const play = (label, kind = '') => `<button class="btn hi play${kind}" data-live><span class="i">${icon.play}${icon.stop}</span><span class="label">${label}</span></button>`;
// These three tools are made for a computer. So a phone gets a button that sends the address there, and the small print says which tool it is.
const tool = id => { const { name, path } = TOOLS.find(t => t.id === id); return { name: name.replace('&', '&amp;'), address: `${SITE}/${path}` }; };
const send = id => `<button class="btn send" data-live data-name="${tool(id).name}, ToolDrawer" data-send="https://tooldrawer.app${tool(id).address}"><span class="label">Send myself the link</span></button>`;
const end = (id, does, button = '') => foot(id, `<b class="which on-phone">${tool(id).name}</b><span class="does">${does}</span>`, `<div class="side">${button}${send(id)}</div>`);
const start = (id, i) => `<i class="start"${id && ` id="${id}"`} style="--at:${START[i]}"></i>`;

export default `<section class="ch video" id="video" style="--hold:${HOLD}">
${['fillers', 'reframe', 'captions', ''].map(start).join('')}
<div class="pin">
<h2><span>Take out the ums.</span> <span>Make it <b class="tall">tall.</b></span> <span><b class="printed">Put</b> <b class="printed">captions</b> <b class="printed">on it.</b></span></h2>

<div class="act">
<div class="talk"><p class="lines">${lines}</p><p class="lead count done">${COUNTS.at(-1).long}</p></div>
<i class="near" aria-hidden="true"></i><i class="lie magnet" aria-hidden="true"></i>
${play('Hear it with the ums', ' listen')}
${end('fillers', 'Cuts the ums out of a video and closes up the long pauses.')}
</div>

<div class="act">
<div class="wide" role="img" aria-label="A wide video of two people at a table. On the right the host talks into a microphone. On the left the co-host is asleep."></div>
${end('reframe', 'Turns a wide video into a tall one and stays with whoever is talking.')}
</div>

<div class="act">
<div class="clip">
<div class="full" role="img" aria-label="The finished clip, tall. The host talks into a microphone, in full color, with the caption: We’re very professional."><img src="asset:clip.png" alt=""></div>
<p class="caps" aria-hidden="true">${caps}</p>
<label class="grab" data-live><input type="range" min="0" max="100" step="10" value="0" aria-label="Move the frame" aria-valuetext="On the host"></label>
<i class="lie stamp" aria-hidden="true"></i>
</div>
<p class="lead tag"><span>Now it fits a phone.</span><span>Ready to post.</span><span>That one’s asleep.</span></p>
${end('captions', 'Puts every word on the video as you say it.', play('Play it'))}
</div>
</div></section>`;
