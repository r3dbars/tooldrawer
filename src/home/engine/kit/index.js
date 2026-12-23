// The eight things in the drawer, in the order the site shows them: sound, then pictures, then video.
import { megaphone } from './megaphone.js'; import { pencil } from './pencil.js'; import { brush } from './brush.js'; import { scissors } from './scissors.js'; import { lens } from './lens.js';
import { magnet } from './magnet.js'; import { stamp } from './stamp.js'; import { frame } from './frame.js';
import { radio } from './radio.js';
export { megaphone, pencil, brush, scissors, lens, magnet, stamp, frame, radio };
// Same ids and same order as TOOLS in parts/bits.mjs.
export const TOOLS = { voice: megaphone, transcribe: pencil, clean: brush, cutout: scissors, upscale: lens, fillers: magnet, captions: stamp, reframe: frame };
// Makes some or all of them, hidden, in the order asked for.
export const kit = (parent, ids = Object.keys(TOOLS)) => ids.map(id => { const o = TOOLS[id](); o.visible = false; parent?.add(o); return o; });
