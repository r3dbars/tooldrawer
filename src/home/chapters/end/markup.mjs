// The last page: everything goes back in the drawer, and one button brings it out again.
import { SITE, featured, viewAll, wordmark, wordmarkStack } from '../../parts/bits.mjs';

// On a phone every name takes two lines, so what is under them lines up. This is where they break.
const BREAK_AFTER = /^(Text to|Speech|Clean Up|Background|Image|Remove Fillers|Add|Reframe) /;
const label = t => t.name.replace(BREAK_AFTER, '$1<br class="on-phone"> ').replace('&', '&amp;');
const limit = t => t.wide ? ' <small class="on-phone">Needs a computer.</small>' : '';
// The ids of the tools are also the ids of the chapters, and a chapter's id is the class its styles start with.
// So here they go in data-is, never in class.
const tool = t => `<li data-is="${t.id}">
<a href="${SITE}/${t.path}"><i aria-hidden="true"></i><span>${label(t)}</span>${limit(t)}</a>
</li>`;

// The button carries both of its labels, so it keeps its width. Without the stage a link to the list of tools takes its place.
// The big name answers to a press in the same way. That is a shortcut for the pointer: the button does it for everyone.
export default `<section class="ch end" id="end" style="--hold:1.8"><div class="pin">
<div class="above">
<div class="line"><h2>That’s everything.</h2></div>
<div class="do">
<a class="btn catalog" href="${SITE}/tools">${viewAll}</a>
<button class="btn hi toggle" data-live aria-expanded="false" aria-controls="end-tools">
<span>Open the drawer</span><span>Close the drawer</span>
</button>
<a class="btn hi plain" href="${SITE}/tools">${viewAll}</a>
</div>
</div>
<ul id="end-tools">${featured.map(tool).join('')}</ul>
<a class="logo" href="${SITE}/tools" tabindex="-1" aria-hidden="true" aria-label="ToolDrawer">${wordmark}${wordmarkStack}</a>
</div></section>`;
