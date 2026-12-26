import { featured, viewAll, SITE, device, icon, wordmark, wordmarkStack } from '../../parts/bits.mjs';
// The arrow says that a row is a link. It stays with the last word of the line. On a phone the three video rows end with "Needs a computer."
const ends = (words, more) => { const cut = words.lastIndexOf(' '); return `${words.slice(0, cut)} <b>${words.slice(cut + 1)}${more}</b>`; };
const does = t => t.wide ? `${ends(t.does, `<i class="on-computer">${icon.arrow}</i>`)} <span class="on-phone">${ends('Needs a computer.', icon.arrow)}</span>` : ends(t.does, icon.arrow);
export default `<section class="ch open" id="open">
<div class="hero"><button class="name" aria-label="ToolDrawer. Open the drawer again.">${wordmark}${wordmarkStack}</button>
<div class="pitch in"><h1>AI tools for the ${device()} you already own.</h1><div class="more"><p class="lede-copy"><b>Turn a script into a voiceover. Type up a recording. Cut out a photo.</b> It’s free, there’s no account and nothing to install, and your files stay on your device.</p><div class="row"><a class="btn hi" href="#tools">See the tools</a><a class="btn" href="#ask"><span>Use it in ChatGPT${device(' or Claude', '')}</span></a></div></div></div></div>
<div class="in rows" id="tools"><h2 data-in>Here’s what’s in it.</h2><ul>${featured.map(t => `<li><a href="${SITE}/${t.path}"><span><strong>${t.name.replace('&', '&amp;')}</strong><em>${does(t)}</em></span><i class="obj" aria-hidden="true"></i></a></li>`).join('')}</ul>
<a class="btn hi catalog" href="${SITE}/tools">${viewAll} ${icon.arrow}</a></div>
</section>`;
