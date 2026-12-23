// One price tag, printed on both sides, and a button that lies over all of it.
import { device } from '../../parts/bits.mjs';
// The lines break so that the last one, the point of it all, is the widest.
const PAID = `You<br>already<br>${device('paid<br>for the<br>computer', 'paid for<br>the phone')}.`;
export default `<section class="ch free" id="free" style="--hold:1.4"><div class="pin">
<div class="print face"><h2>It’s free.</h2><p class="price" data-ok-overlap>$0</p><p>No account.<br>No card.<br>No trial.</p></div>
<div class="print back" data-ok-overlap><p class="paid">${PAID}</p></div>
<button class="over" data-live aria-label="Turn the tag over"></button>
</div></section>`;
