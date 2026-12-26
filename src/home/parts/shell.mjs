// What sits around the chapters: the header with its drawer, the first-visit gate and the footer.
import { app, icon, wordmark, SITE, REPO, featured, viewAll } from './bits.mjs';

// The last word is in <b>, because in narrow slots that is where the second line begins. "&" and "Pauses" stay together.
const label = name => name.replace(/ (&? ?\S+)$/, ' <b>$1</b>').replace('& ', '&amp;&nbsp;');
const slot = (tool, i) => `
    <li><a href="${SITE}/${tool.path}" style="--n:${i}">
      <i class="tool" aria-hidden="true"></i>
      <span>${label(tool.name)}</span>${tool.wide ? ` <small>${label('Needs a computer.')}</small>` : ''}
    </a></li>`;

// The bar is the front of a drawer. The tray with the eight tools hangs above it, out of sight, and both slide down together: see header/index.js.
// #tell is read out and never shown: main.js writes there. It is up here because after the footer it would make the page a line longer.
// #shade darkens the page under the open drawer. #card is what you see between choosing a tool and the next page, see header/card.js.
// The logo starts hidden, the way dissolve() hides things, until header/page.js knows whether the big name is in view.
export const header = `
<a data-skip-link class="skip" href="#main">Skip to the content</a>
<p class="sr" id="tell" aria-live="polite"></p>
<div id="shade" aria-hidden="true"></div>
<div id="card" aria-hidden="true" hidden>
  <div></div>
  <p><b></b>Opening</p>
  <i class="tool"></i>
</div>
<header class="hd" id="hd">
  <div class="in">
    <a class="mark" href="#top" aria-label="ToolDrawer, back to the top" style="visibility:hidden">${wordmark}</a>
    <nav aria-label="Main">
      <a class="wide" href="#ask">Use it in ChatGPT or Claude</a>
      <a class="ic github" href="${REPO}" aria-label="Source code on GitHub">${app.github}</a>
      <button class="ic" id="snd" aria-pressed="false" aria-label="Sounds">${icon.sound}</button>
      <button class="pill" id="pull" aria-expanded="false" aria-controls="drawer" aria-label="Open the tool drawer"><span>Open</span><span>Close</span></button>
    </nav>
  </div>
  <nav id="drawer" aria-label="Featured tools and directory" inert>
    <canvas id="walls" aria-hidden="true"></canvas>
    <ul>${featured.map(slot).join('')}
    </ul>
    <a class="btn catalog" href="${SITE}/tools">${viewAll} ${icon.arrow}</a>
    <canvas id="lip" aria-hidden="true"></canvas>
  </nav>
  <i id="grab" aria-hidden="true"><canvas></canvas></i>
</header>`;

export const footer = `
<footer class="ft"><div class="in">
  <span>© 2026 ToolDrawer. MIT licensed.</span>
  <nav aria-label="Footer">
    <a href="${SITE}/tools">All tools</a>
    <a href="${SITE}/install">Install</a>
    <a href="${SITE}/support">Help</a>
    <a href="${SITE}/support#privacy">Privacy</a>
    <a href="${SITE}/support#terms">Terms</a>
    <a href="mailto:hello@tooldrawer.app?subject=ToolDrawer%20feedback">Feedback</a>
    <button id="again" data-live>Play the opening again</button>
  </nav>
</div></footer>`;

export const gate = `
<div id="gate">
  <button id="enter" aria-label="Free AI tools in here. Open the drawer. Plays a short opening."><span id="hint">Free AI tools in here. <span class="click">Click</span><span class="tap">Tap</span> to open.</span></button>
  <div class="gx">
    <button id="quiet">Mute</button>
    <button id="skip">Skip</button>
  </div>
</div>`;
