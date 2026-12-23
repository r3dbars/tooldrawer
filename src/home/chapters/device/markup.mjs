// Your files stay on your device. One photo fills the screen, and turns out to have been on the screen of a small computer all along.
import { REPO } from '../../parts/bits.mjs';

// What the button says, one line after the other. A screen reader hears the newest line, and after it the first one, so that it always knows what to do.
const LINES = ['Go on, try to pull the photo out.', 'It stays.', 'Still stays.', 'Nice try.'];
const ALT = 'Two friends take a selfie at the beach. She laughs with her eyes shut, and the wind has blown her orange hair across his face like a moustache.';

// The photo you see is printed on the stage by picture.js. The one in here lies over it, unseen, and takes the pointer. Where there is no stage, you see this one.
export default `<section class="ch device" id="device" style="--hold:2.4"><div class="pin">
<div class="photo print"><picture><source media="(max-width:699px)" srcset="asset:print-tall.webp"><img src="asset:print-wide.webp" decoding="async" draggable="false" alt="${ALT}"></picture></div>
<div class="t"><h2>Your files stay on your device.</h2>
<p class="lead"><span>The tool comes to you.</span> <span>Your files never get uploaded.</span></p>
<button class="dare" data-live>${LINES.map((line, i) => `<span class="line"${i ? '' : ' aria-hidden="true"'}>${line}</span>`).join('')}<span class="sr">${LINES[0]}</span></button>
<p class="small">In ChatGPT or Claude, choose your file in the ToolDrawer panel and it stays on your device too. <a href="${REPO}">The code is public</a>, if you want to check.</p></div>
</div></section>`;
