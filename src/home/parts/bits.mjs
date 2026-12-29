// Pieces of markup that more than one chapter needs. Runs in Node, at build time.
import { readFileSync } from 'fs';
import { wordmarkSvg } from '../../brand.js';
import { fileURLToPath } from 'node:url';
const PUBLIC = fileURLToPath(new URL('../../../public/', import.meta.url));
const svg = p => readFileSync(PUBLIC + p, 'utf8').replace(/<\?xml[^>]*>|<!--[\s\S]*?-->|<title>.*?<\/title>/g, '').replace(/\s*\n\s*/g, '').trim().replace('<svg ', '<svg aria-hidden="true" ');
const mono = s => s.replace(/fill="[^"]*"/g, 'fill="currentColor"');

export const SITE = '';
export const REPO = 'https://github.com/r3dbars/tooldrawer';
export const wordmark = wordmarkSvg.replaceAll('#ff5428', 'var(--hot)');
// The name on two lines, for phones: "Tool" over "Drawer". Logo units, same letters.
export const STACK = { x: -484, y: 196, wide: 852 };
export const wordmarkStack = (() => { const [head, tail] = wordmark.split('<g class="spelling">'), p = tail.match(/<path[^>]*\/>/g); return head.replace('0 -2 1336 170', `0 -2 ${STACK.wide} ${170 + STACK.y}`).replace('td-wordmark', 'td-wordmark stack') + `<g class="spelling">${p.slice(0, 3).join('')}</g><g class="spelling" transform="translate(${STACK.x} ${STACK.y})">${p.slice(3).join('')}</g></svg>`; })();
export const app = { claude: svg('art/apps/claude-color.svg'), openai: mono(svg('art/apps/openai.svg')), github: mono(svg('art/apps/github-white.svg')) };

const line = (d, w = 2, box = 24) => `<svg aria-hidden="true" viewBox="0 0 ${box} ${box}" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
export const icon = {
  up: line('<path d="M12 19V5M6 11l6-6 6 6"/>', 2.4), down: line('<path d="M12 5v14M6 13l6 6 6-6"/>', 2.2),
  play: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4.600c0-1.100 1.200-1.800 2.200-1.200l11.300 7.200c.9.600.9 1.900 0 2.500L9.200 20.300c-1 .6-2.200-.1-2.200-1.200z"/></svg>', stop: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor"><rect x="5.500" y="5.500" width="13" height="13" rx="2.500"/></svg>',
  copy: line('<rect x="8.500" y="8.500" width="11.500" height="11.500" rx="2.500"/><path d="M15.500 8.500V6A2.500 2.500 0 0 0 13 3.500H6A2.500 2.500 0 0 0 3.500 6v7A2.500 2.500 0 0 0 6 15.500h2.500"/>', 1.9), check: line('<path d="M5 12.500l4.500 4.500L19 7.500"/>', 2.4),
  sound: line('<path d="M4 9.500v5h3.500L12 18.500v-13L7.500 9.500z" fill="currentColor"/><path class="w1" d="M15.500 9a4.200 4.200 0 0 1 0 6"/><path class="w2" d="M18.200 6.300a8 8 0 0 1 0 11.400"/><path class="off" d="M16 9.500l5 5M21 9.500l-5 5"/>', 1.9),
};
// Homepage descriptions: sound, then pictures, then video. `path` is the tool itself. `wide` ones need Chrome on a computer.
export const TOOLS = [
  { id: 'voice', path: 'voice', name: 'Text to Speech', does: 'Paste a script, get a voiceover.' },
  { id: 'transcribe', path: 'transcribe', name: 'Speech to Text', does: 'Recordings go in. Words come out.' },
  { id: 'clean', path: 'clean-audio', name: 'Clean Up Audio', does: 'Sweeps fans, hiss and traffic from behind a voice.' },
  { id: 'cutout', path: 'cutout', name: 'Background Remover', does: 'Cuts the background out of a photo.' },
  { id: 'upscale', path: 'upscale', name: 'Image Upscaler', does: 'Enlarge a small picture up to four times.' },
  { id: 'fillers', path: 'edit-video', name: 'Remove Fillers & Pauses', wide: true, does: 'Pulls the ums out of a video.' },
  { id: 'captions', path: 'add-captions', name: 'Add Captions', wide: true, does: 'Writes what you say onto your video.' },
  { id: 'reframe', path: 'reframe-video', name: 'Reframe Video', wide: true, does: 'Turns a wide video into a tall one.' },
  { id: 'moments', path: 'find-moments', name: 'Find Video Moments', does: 'Finds scenes or highlights in a video.' },
  { id: 'speakers', path: 'identify-speakers', name: 'Identify Speakers', does: 'Labels who spoke when in a recording.' },
  { id: 'music', path: 'remove-music', name: 'Remove Background Music', does: 'Strips music behind a voice.' },
];
// The sprite rows, physics and end positions share this exact order.
// New website tools appear in the static catalog without needing animation assets.
export const featured = ['voice', 'transcribe', 'clean', 'cutout', 'upscale', 'fillers', 'captions', 'reframe']
  .map(id => TOOLS.find(tool => tool.id === id));
// The rows and the drawer show eight tools, so every link to the rest says how many there are.
export const viewAll = `All ${TOOLS.length} tools`;
// A wide drawer: a front with a label, and a tray with whatever is inside. `id` makes it reachable as #id. See .slot in base.css.
export const slot = ({ id, label, inside, open = false }) => `<div class="slot${open ? ' open' : ''}" id="${id}"><button class="front" aria-expanded="${open}" aria-controls="${id}-in">${label}</button><div class="tray" id="${id}-in"><div><div class="body">${inside}</div></div></div></div>`;
// One line to copy: a command or an address. `say` names it for people who can't see it.
export const cmd = (text, say) => `<div class="cmd"><code>${text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')}</code><button data-copy="${text.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}" aria-label="Copy ${say}">${icon.copy}<span class="label">Copy</span></button></div>`;
// "computer" on a wide screen, "phone" on a phone. Use it wherever the copy names the thing in your hands.
// A tablet reads the first word, unless you give it its own.
export const device = (computer = 'computer', phone = 'phone', tablet = '') => `<span class="on-computer${tablet && ' not-tablet'}">${computer}</span><span class="on-phone">${phone}</span>${tablet && `<span class="on-tablet">${tablet}</span>`}`;
// The one link each tool chapter ends on.
export const openTool = id => { const t = TOOLS.find(t => t.id === id); return `<a class="go" href="${SITE}/${t.path}">Open ${t.name.replace('&', '&amp;')}</a>`; };
// How every tool chapter ends: one line of small print, the link, and what the toy needs at the right.
export const foot = (id, small, right = '') => `<div class="foot"><div><p class="small">${small}</p>${openTool(id)}</div>${right}</div>`;
