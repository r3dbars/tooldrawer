// The page the recording is on. Every row of type has a `cut`: how far it is written, in px. Left of the cut there are words, right of it there is sound.
import { THREE } from '../../engine/forms.js';
import { clamp, hump, mix, span } from '../../engine/ease.js';
import recording from './assets/recording.json';

export const LINES = recording.lines, SECONDS = recording.seconds;
const loudAt = t => parseInt(recording.loud[clamp(Math.floor(t * 60), 0, recording.loud.length - 1)], 36) / 35;
// Two greys that the stage prints as solid blue and solid pale blue, without any dots.
const BLUE = .213, PALE = .642;
// The most bars there can be, and how far the point runs on after a word, in pixels of the pattern.
const MOST = 700, AFTER = 9;

// The edge of fresh writing: solid at the left, thinning out to nothing at the right. `wide` is in pixels of the pattern. Returns a CSS picture. The canvas is
// kept off the graphics chip: that one is busy with the stage, and waiting for it takes 4 to 20 ms instead of half of one.
const makeEdge = (wide, px) => {
  const c = document.createElement('canvas'), g = c.getContext('2d', { willReadFrequently: true }); c.width = wide * px; c.height = 8 * px;
  const b2 = (x, y) => (Math.floor(x) / 2 + Math.floor(y) ** 2 * .75) % 1, bayer = (x, y) => b2(x / 4, y / 4) * .0625 + b2(x / 2, y / 2) * .25 + b2(x, y);
  for (let x = 0; x < wide; x++) for (let y = 0; y < 8; y++) if (bayer(x, y) < 1 - (x + 1) / (wide + 1)) g.fillRect(x * px, y * px, px, px);
  const url = c.toDataURL(); new Image().src = url; return `url(${url})`;
};

export const makePage = (S, c) => {
  const lines = c.$$('li p').map(p => [...p.children]), bars = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ toneMapped: false }), MOST), tone = new THREE.Color(), put = new THREE.Matrix4();
  bars.frustumCulled = false; for (let i = 0; i < MOST; i++) bars.setColorAt(i, tone); c.group.add(bars);
  // The edges, by their width, and the widths that still have to be made.
  const edges = new Map(); let waiting = [];
  // `em` is the size of the type, and `cell` one pixel of the pattern.
  const page = { rows: [], em: 0, cell: 0 };

  // Finds the rows, however the sentences wrap, and stands a bar of sound every three pixels of the pattern. Runs when the size changes.
  page.measure = f => {
    const cell = page.cell = f.cell, step = cell * 3, rows = page.rows = []; let row = null; edges.clear();
    lines.forEach((words, line) => words.forEach((el, i) => {
      const b = f.box(el), [, from, to] = LINES[line][i], right = b.x + b.w; page.em = b.h / 1.21;
      if (!row || row.line !== line || b.y > row.y + 4) rows.push(row = { line, y: b.y, x: b.x, end: 0, cut: 0, base: b.y + b.h * .8, mid: Math.round((b.y + b.h * .545) / cell) * cell, words: [], bars: [] });
      // The edge is about as wide as the word that is being written. So the whole word hangs there in dots, half sound and half type, before it is solid.
      const wide = clamp(Math.round(b.w / cell / 4) * 4, 8, 40), before = row.words.at(-1); if (before) before.next = b.x;
      row.end = right + AFTER * cell; row.words.push({ el, i, x: b.x, y: b.y, right, next: row.end, from, to, wide, soft: wide * cell, shown: -1 });
      // Each group of bars is as wide as its word and thin at both ends, so that it has a shape of its own. Every bar is the loudest moment of its share of
      // the word. `half` is half its height, in pixels of the pattern.
      const left = Math.round(b.x / cell) * cell, n = Math.max(1, Math.round((b.w + cell) / step));
      for (let k = 0; k < n; k++) {
        const loud = Math.max(...[0, .5, 1].map(q => loudAt(mix(from, to, (k + q) / n)))), shape = .45 + .55 * hump((k + .5) / n) ** .7;
        row.bars.push({ x: left + k * step + cell, half: Math.max(1, Math.round(page.em * (.11 + .5 * loud ** 1.4 * shape) / cell)), tone: BLUE });
      }
    }));
    waiting = [...new Set(rows.flatMap(r => r.words.map(w => w.wide)))];
    // The loudest syllables of a row are pale.
    for (const r of rows) { const top = Math.max(...r.bars.map(b => b.half)); for (const b of r.bars) if (b.half > top * .76) b.tone = PALE; }
  };

  // Shows the part of a word that is left of the cut. A word is whole when the cut has come to its end, and gone when it is at its start. The dots of its edge lie on
  // the same grid as those of the stage.
  const show = (w, cut) => {
    const { cell } = page, wide = w.right - w.x, all = wide + w.soft, far = clamp((cut - w.x) / wide) * all, k = far <= 0 || far >= all ? far : Math.round((w.x + far) / cell) * cell - w.x; if (k === w.shown) return; w.shown = k;
    const s = w.el.style, edge = k > 0 && k < all && edges.get(w.wide), set = (name, v) => { s['mask' + name] = s['webkitMask' + name] = edge ? v : ''; }; s.opacity = k > 0 ? '' : 0;
    set('Image', `${edge},linear-gradient(#000,#000)`); set('Repeat', 'repeat-y,no-repeat'); set('Size', `${w.soft}px ${8 * cell}px,3000px 100%`); set('Position', `${k - w.soft}px ${-(w.y % cell)}px,${k - w.soft - 3000}px 0`);
  };

  // `loud` is how loud the voice is right now. It lifts the bars it is at.
  page.draw = loud => {
    const { cell, em } = page; let n = 0;
    // One edge a frame, long before the first word is written. All of them in one frame would be felt.
    if (waiting.length) { const wide = waiting.pop(); edges.set(wide, makeEdge(wide, Math.round(cell * (window.devicePixelRatio || 1)))); }
    for (const r of page.rows) {
      const talks = loud > .02 && r.lead === 'voice' && r.cut > r.x;
      for (const w of r.words) show(w, r.cut);
      for (const b of r.bars) {
        // The last few bars in front of the point sink into it.
        const ahead = b.x - r.cut, near = span(ahead, 0, cell * 9); if (near <= 0 || n >= MOST) continue;
        const lift = 1 + (talks ? .7 * loud * (1 - span(ahead, 0, em * 3)) : 0);
        put.makeScale(cell * 1.98, 2 * Math.max(1, Math.round(b.half * near * lift)) * cell * .995, 1).setPosition(b.x, -r.mid, 0); bars.setMatrixAt(n, put); bars.setColorAt(n++, tone.setScalar(b.tone));
      }
    }
    bars.count = n; bars.instanceMatrix.needsUpdate = true; bars.instanceColor.needsUpdate = true;
  };
  return page;
};
