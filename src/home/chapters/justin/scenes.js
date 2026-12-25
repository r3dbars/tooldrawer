// Five small moving pictures for the cards, drawn in the page's own dither. Every pixel gets a brightness from 0 to 4,
// and the dither turns that into five colors: blue for things, orange for the tool itself.
import { clamp, easeOut, hash, hump, mix, smooth, span } from '../../engine/ease.js';

const rgb = h => (255 << 24) | (parseInt(h.slice(5, 7), 16) << 16) | (parseInt(h.slice(3, 5), 16) << 8) | parseInt(h.slice(1, 3), 16);
const BLUE = ['#050506', '#1b22c4', '#3f55ff', '#a9b9ff', '#ffffff'].map(rgb), HOT = ['#050506', '#7a2410', '#ff5428', '#ffb39c', '#ffffff'].map(rgb);
const b2 = (x, y) => { const v = Math.floor(x) / 2 + Math.floor(y) ** 2 * .75; return v - Math.floor(v); };
const BAYER = Array.from({ length: 64 }, (_, k) => { const x = k % 8, y = k >> 3; return b2(x, y) + b2(x / 2, y / 2) / 4 + b2(x / 4, y / 4) / 16; });

export class Paper {
  constructor(canvas) { this.canvas = canvas; this.g = canvas.getContext('2d'); }
  size(w, h) { if (this.w === w && this.h === h) return; this.w = this.canvas.width = w; this.h = this.canvas.height = h; this.img = this.g.createImageData(w, h); this.out = new Uint32Array(this.img.data.buffer); this.lum = new Float32Array(w * h); this.hot = new Uint8Array(w * h); }
  clear() { this.lum.fill(0); this.hot.fill(0); this.button = null; this.things = []; this.drags = false; this.act = {}; }
  dot(x, y, v, hot = 0) { x |= 0; y |= 0; if (x < 0 || y < 0 || x >= this.w || y >= this.h) return; const i = y * this.w + x; this.lum[i] = v; this.hot[i] = hot; }
  rect(x, y, w, h, v, hot = 0) { x = Math.round(x); y = Math.round(y); w = Math.round(w); h = Math.round(h); for (let j = Math.max(0, y); j < Math.min(this.h, y + h); j++) for (let i = Math.max(0, x); i < Math.min(this.w, x + w); i++) { const k = j * this.w + i; this.lum[k] = typeof v === 'function' ? v((i - x) / w, (j - y) / h) : v; this.hot[k] = hot; } }
  // A rectangle with the page's stepped pixel corners.
  slab(x, y, w, h, v, hot = 0, r = 3) { this.rect(x + r, y, w - 2 * r, h, v, hot); this.rect(x, y + r, w, h - 2 * r, v, hot); if (r > 1) this.rect(x + 1, y + 1, w - 2, h - 2, v, hot); }
  // A box seen from a corner: a light top, a middle side and a dark side. s is half its width.
  cube(cx, cy, s, light, hot = 0) {
    const hgt = s * 1.05, half = s / 2; if (cx + s < 0 || cx - s > this.w || cy + half + hgt < 0 || cy - half > this.h) return;
    for (let i = -Math.round(s); i <= Math.round(s); i++) {
      const e = half * (1 - Math.abs(i) / s), x = cx + i;
      for (let y = Math.round(cy - e); y < Math.round(cy + e); y++) this.dot(x, y, light * 1.12, hot);
      const side = i < 0 ? .74 : .42; for (let y = Math.round(cy + e), end = Math.round(cy + e + hgt); y < end; y++) this.dot(x, y, light * side, hot);
    }
  }
  // Something that can be picked up or pointed at.
  thing(id, x, y, w, h) { this.things.push({ id, x, y, w, h }); }
  arrow(x, y, k = 1) { const rows = ['1', '11', '121', '1221', '12221', '122221', '1222221', '12222221', '122222221', '12222211111', '1221221', '121 1221', '11  1221', '1    1221', '     1221', '      11']; rows.forEach((r, j) => [...r].forEach((c, i) => c !== ' ' && this.rect(x + i * k, y + j * k, k, k, c === '2' ? 4 : 0))); }
  // The picture thins out into the dark above `top` and below `end`, so it has no edge and words can stand under it.
  fade(top, end, soft) { for (let j = 0; j < this.h; j++) { const k = span(j, 0, top) * (1 - span(j, end, end + soft)); if (k < 1) for (let i = j * this.w, to = i + this.w; i < to; i++) this.lum[i] *= k; } }
  // Keeps a round patch dark, for him to stand in: x, y is its middle and r its radius.
  clearing(x, y, r) { for (let j = Math.max(0, Math.floor(y - r)); j < Math.min(this.h, y + r); j++) for (let i = Math.max(0, Math.floor(x - r)); i < Math.min(this.w, x + r); i++) this.lum[j * this.w + i] *= span(Math.hypot(i - x, j - y), r * .8, r); }
  show(k = 1) { const { lum, hot, out, w, h } = this; for (let j = 0, i = 0; j < h; j++) for (let x = 0; x < w; x++, i++) { const v = clamp(lum[i] * k, 0, 4), a = v | 0, n = a + (v - a > BAYER[(x & 7) + 8 * (j & 7)] * .98 + .01 ? 1 : 0); out[i] = (hot[i] ? HOT : BLUE)[n]; } this.g.putImageData(this.img, 0, 0); }
}

// The three jobs in the fourth picture: a voice, a transcript and a cut-out photo. x and y are its middle, u its scale.
const faces = [
  (o, x, y, u, t) => {
    const r = 9 * u * (1 + .05 * Math.sin(t * 5)), by = y - 6 * u; for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) if (i * i + j * j < r * r) o.dot(x + i, by + j, 2 + .5 * (-j / r), 1);
    for (let j = -4 * u; j <= 4 * u; j++) o.rect(x - 2.6 * u, by + j, Math.max(0, (1 - Math.abs(j) / (4 * u)) * 7 * u), 1, 4, 1);
    for (let i = 0; i < 21; i++) { const h = (1.5 + 8 * Math.abs(Math.sin(i * 1.7 + t * 4.2) * Math.sin(i * .5 + 1))) * u; o.rect(x + (i - 10.5) * 3 * u, y + 14 * u - h / 2, 1.7 * u, h, 1.9); }
  },
  (o, x, y, u, t) => {
    for (let i = 0; i < 21; i++) { const h = (1.5 + 7 * Math.abs(Math.sin(i * 1.3 + t * 5) * Math.sin(i * .4 + 2))) * u; o.rect(x + (i - 10.5) * 3 * u, y - 13 * u - h / 2, 1.7 * u, h, 2, 1); }
    const typed = (t * 13) % 52; [58, 50, 61, 34].forEach((w, l) => { const k = clamp((typed - l * 9) / 9); if (k) o.rect(x - 31 * u, y + (-3 + l * 6) * u, w * k * u, 2.4 * u, 1.6); });
  },
  (o, x, y, u, t) => {
    const cut = smooth(span((t * .5) % 1.6, .15, .6)) - smooth(span((t * .5) % 1.6, 1.4, 1.6)), w = 58 * u, h = 34 * u, l = x - w / 2, m = y - 16 * u, q = Math.max(2, Math.round(3 * u));
    o.rect(l, m, w, h, (a, b) => { const gone = a < cut; return gone ? ((Math.floor(a * w / q) + Math.floor(b * h / q)) % 2 ? 3.1 : 3.9) : 1.2 + b; });
    for (let j = 0; j < h; j++) { const b = j / h, head = Math.sqrt(Math.max(0, 1 - ((b - .36) / .24) ** 2)) * 7.5 * u, body = b > .62 ? 15 * u * Math.sqrt(Math.min(1, (b - .6) / .3)) : 0, k = Math.max(head, body); if (k) o.rect(x - k, m + j, 2 * k, 1, 2.9 - b, 1); }
    o.rect(l + w * cut, m - 2 * u, Math.max(1, u), h + 4 * u, 0);
  },
];

// area: the part of the picture that is free of words, as [x, y, w, h] in pixels. p: how far you have scrolled through it, 0 to 1.
// at: the pointer, or null. held: what it has picked up. tap: where and when it was last pressed. s: what this picture remembers.
// him: where he stands, as { box: [left, top, right, bottom], x, y, s }, and x, y, s is where a cube rests in his hands and its size.
// A picture asks something of him with o.act: at is what he looks at, and the rest is in mascot.js under REST.
const scenes = [
  // Far too much good stuff, sitting in the dark. A light finds some of it. Yours, if you bring a mouse. Press, and it ripples. By the end it is all lit.
  (o, { s: mem, t, p, at, tap, area: [ax, ay, aw, ah] }) => {
    const s = Math.max(9, Math.min(o.w, o.h * 1.5) / 24), rows = Math.ceil(o.h / (s * .92)) + 3, cols = Math.ceil(o.w / (s * 2.5)) + 2, age = tap ? t - tap.t : 9;
    const lx = at ? at.x : ax + aw * (.5 + .36 * Math.sin(t * .62)), ly = at ? at.y : ay + ah * (.5 + .3 * Math.sin(t * .97 + 1)), reach = Math.min(o.w, o.h) * (.3 + .12 * p) + o.w * 1.3 * smooth(span(mem.p = mix(mem.p ?? p, p, .2), .6, 1));
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const i = r * 53 + c, x = (c + (r % 2) / 2) * s * 2.5 - s * .4, y = r * s * .92 - s * .5, ring = age < 1.6 ? hump(span(Math.hypot(x - tap.x, (y - tap.y) * 1.25) - age * o.w * .75, -s * 4, s * 3)) * (1 - age / 1.6) : 0;
      const lit = clamp(1.15 - Math.hypot(x - lx, (y - ly) * 1.25) / reach + ring), fall = 1 - .9 * smooth(span(y, ay + ah * .86, ay + ah * 1.12)), up = s * (.95 * smooth(lit * 1.3) * (.65 + .35 * Math.sin(t * 2.6 + i)) + 1.5 * ring), hot = hash(i) > .86 && lit > .18;
      o.cube(x, y - up, s * .84, (.34 + 3.5 * smooth(lit)) * fall, hot ? 1 : 0);
    }
  },
  // Your phone and your computer. The same little cube is at home on both, and hops from one to the other, and then to him. Point at one, and it comes to you.
  (o, { s, t, p, at, tap, say, him, area: [ax, ay, aw, ah] }) => {
    const u = Math.min(aw / 132, ah / 78), base = ay + ah / 2 + 30 * u, cx = ax + aw / 2, spots = [-24, 43].map(x => cx + x * u), wide = [40, 18], tops = [33, 33].map(y => base - y * u), sizes = [9.5 * u, 9.5 * u], wait = [1, .8, 2.8];
    if (him) { spots.push(him.x); tops.push(him.y); sizes.push(him.s); }
    s.from ??= 1; s.to ??= 0; s.start ??= t - 1; s.lift ??= [0, 0, 0];
    if (p < .2 && !s.to) s.start = Math.max(s.start, t - .8);
    const over = q => !q ? -1 : him && q.x > him.box[0] && q.x < him.box[2] && q.y > him.box[1] ? 2 : q.y > base - 58 * u && q.y < base + 8 * u ? wide.findIndex((w, i) => Math.abs(q.x - spots[i]) < w * u) : -1, near = over(at), want = near >= 0 ? near : tap && t - tap.t < 2 ? over(tap) : -1;
    const long = s.to === 2 || s.from === 2 ? .75 : .6; if (t - s.start >= long) { if (s.flying) { s.flying = false; if (s.to === 2) o.act.caught = true; if (s.to === 2 || s.asked) say?.('note', { n: 4 + s.to * 3, v: .3 }); } if (want >= 0 ? want !== s.to : t - s.start > .6 + wait[s.to]) { s.from = s.to; s.to = want >= 0 ? want : (s.to + 1) % spots.length; s.start = t; s.asked = want >= 0; s.flying = true; } }
    const k = smooth(span(t - s.start, 0, s.to === 2 || s.from === 2 ? .75 : .6)), on = i => (i === s.from ? 1 - span(k, 0, .3) : 0) + (i === s.to ? span(k, .8, 1) : 0); s.lift = s.lift.map((v, i) => mix(v, want === i ? 1 : 0, .3));
    const rise = i => (1 - easeOut(span(p, i * .07, .22 + i * .07))) * ah - 4 * u * s.lift[i], scr = i => (x, y) => .55 + 2.1 * on(i) * (1 - .5 * Math.hypot(x - .5, y - .5)), hi = i => .9 * s.lift[i]; wide.forEach((w, i) => o.thing(i, spots[i] - w * u, base - 56 * u, 2 * w * u, 60 * u));
    let y = base + rise(0); o.slab(spots[0] - 35 * u, y - 50 * u, 70 * u, 46 * u, (a, b) => 2.5 - .5 * b + hi(0)); o.rect(spots[0] - 32 * u, y - 47 * u, 64 * u, 40 * u, scr(0)); o.slab(spots[0] - 41 * u, y - 4 * u, 82 * u, 6 * u, (a, b) => 3.6 - 1.4 * b, 0, 2);
    y = base + rise(1); o.slab(spots[1] - 14 * u, y - 52 * u, 28 * u, 54 * u, (a, b) => 3.1 - .8 * b + hi(1)); o.rect(spots[1] - 11.5 * u, y - 48 * u, 23 * u, 45 * u, scr(1)); o.rect(spots[1] - 4 * u, y - 50.6 * u, 8 * u, 1.4 * u, 0);
    const hx = mix(spots[s.from], spots[s.to], k), hy = mix(tops[s.from] - 4 * u * s.lift[s.from], tops[s.to] - 4 * u * s.lift[s.to], k) - 44 * u * hump(k) + 1.2 * u * Math.sin(t * 4), size = mix(sizes[s.from], sizes[s.to], k) * (1 + .16 * hump(span(t - s.start, long, long + .2)));
    // Near him the cube is drawn in his own picture, in front of him, and it is only ever in one place.
    const b = him?.box, near_ = b && hx + size > b[0] && hx - size < b[2] && hy + size * 1.6 > b[1], inside = near_ && hx - size > b[0] && hx + size < b[2] && hy - size / 2 > b[1];
    if (p > .1 && !inside) o.cube(hx, hy, size, 3, 1); if (near_) o.act.cube = { x: hx, y: hy, s: size };
    o.act.at = [hx, hy]; o.act.grin = s.to === 2 && k > .8 ? .8 : 0;
  },
  // The big one and a small one. They start out the same size, and then the big one grows. Point at the small one, and it jumps.
  (o, { s, t, p, at, tap, area: [ax, ay, aw, ah] }) => {
    const S = Math.min(ah / 2.2, aw * .25), z = S * .2, base = ay + ah * .98, left = ax + aw * .4, x = left + S + z * 2.6, big = mix(z, S, smooth(span(p, .08, .42)));
    const over = q => q && Math.abs(q.x - x) < z * 2 && q.y > base - z * 7 && q.y < base + z; if (over(at) || (over(tap) && t - tap.t < .2)) { if (t - (s.hop ?? -9) > .7) s.hop = t; }
    const own = t % 2.6, a = t - (s.hop ?? -9), up = a < .6 ? hump(a / .6) * 3.4 : own < .45 ? hump(own / .45) * .8 : 0;
    o.cube(left, base - big * 1.55, big, 2.9 + .25 * Math.sin(t * 1.4)); o.cube(x, base - z * (1.55 + up), z, 3.2, 1); o.thing(0, x - z * 2, base - z * 7, z * 4, z * 8);
    // He leans back to take in the big one. Once it has stopped growing he finds the small one, leans in and grins. Now and then he checks the big one again.
    const grown = span(big, z, S); s.full = grown > .97 ? s.full ?? t : null; const since = s.full === null ? 0 : t - s.full, small = a < 1 || (since > .7 && (since - .7) % 6 < 4.6);
    o.act = small ? { at: [x, base - z * (1.5 + up)], lean: -.75, grin: .85 } : { at: [left, base - big * 2.1], lean: grown };
  },
  // Three small pages, and each does one job. Drag them about: they come back. He watches one of them at a time, and does its job along with it.
  (o, { s, t, dt, p, at, held, area: [ax, ay, aw, ah] }) => {
    const row = aw > ah * 1.35, u = row ? Math.min(aw / 164, ah / 56) : Math.min(aw / 104, ah / 106), cx = ax + aw / 2, cy = ay + ah / 2, w = 48 * u, h = 48 * u, spots = row ? [[-55, 0], [0, 0], [55, 0]] : [[-27, -27], [27, -27], [0, 27]]; o.drags = true;
    s.pages ??= spots.map((_, i) => ({ i, x: 0, y: 0, vx: 0, vy: 0 })); s.order ??= [0, 1, 2];
    if (held && held !== s.hand) { const b = s.pages[held.id]; s.hand = held; s.grab = { x: held.x - b.x, y: held.y - b.y }; s.order.push(...s.order.splice(s.order.indexOf(held.id), 1)); } if (!held) s.hand = null;
    const touched = held ? held.id : at ? s.order.findLast(i => Math.abs(at.x - cx - spots[i][0] * u - s.pages[i].x) < w / 2 && Math.abs(at.y - cy - spots[i][1] * u - s.pages[i].y) < h / 2) ?? -1 : -1;
    s.eye ??= 0; s.since ??= t; s.until ??= t + 2.4; if (touched >= 0) { if (touched !== s.eye) s.since = t; s.eye = touched; s.until = t + 2.4; } else if (p < .2) { s.eye = 0; s.since = t; s.until = t + 2.4; } else if (t > s.until) { s.eye = (s.eye + 1) % 3; s.since = t; s.until = t + 3; } s.lift ??= [0, 0, 0];
    for (const i of s.order) {
      const b = s.pages[i], come = easeOut(span(p, i * .08, .2 + i * .08));
      if (held?.id === i && at) { const mx = at.x - s.grab.x, my = at.y - s.grab.y; if (dt) { b.vx = mix(b.vx, (mx - b.x) / dt, .5); b.vy = mix(b.vy, (my - b.y) / dt, .5); } b.x = mx; b.y = my; }
      else if (dt) { b.vx += (-b.x * 90 - b.vx * 9) * dt; b.vy += (-b.y * 90 - b.vy * 9) * dt; b.x += b.vx * dt; b.y += b.vy * dt; }
      const x = cx + spots[i][0] * u + b.x, y = cy + spots[i][1] * u + b.y + (1 - come) * o.h * .9 + 1.2 * u * Math.sin(t * 1.6 + i * 2) - 4 * u * (s.lift[i] = mix(s.lift[i], s.eye === i ? 1 : 0, .2));
      if (s.eye === i) s.spot = [x, y];
      o.slab(x - w / 2 - 1, y - h / 2 - 1, w + 2, h + 2, 0); o.slab(x - w / 2, y - h / 2, w, h, (_, k) => 2.95 + .6 * s.lift[i] + .4 * k); faces[i](o, x, y + 2 * u, u * .64, t); if (come > .9) o.thing(i, x - w / 2, y - h / 2, w, h);
    }
    const [x, y] = s.spot, busy = t - s.since > .35 && p > .12;
    o.act = { at: [x + (s.eye === 1 ? Math.sin(t * 3.2) * w * .5 : 0), y], talk: busy && s.eye === 0 ? .15 + .85 * Math.abs(Math.sin(t * 7.4) * Math.sin(t * 2.3 + 1)) : 0, nod: busy && s.eye === 1 ? hump((t * 1.7) % 1) : 0, cut: busy && s.eye === 2 };
  },
  // One click. The page lays a real link over the button, so a pointer or a finger can do what the drawn arrow does.
  (o, { t, hit, at, area: [ax, ay, aw, ah] }) => {
    const u = Math.min(aw / 118, ah / 60), cx = ax + aw / 2, cy = ay + ah / 2 + 6 * u, bw = 78 * u, bh = 28 * u, near = at && Math.abs(at.x - cx) < bw && Math.abs(at.y - cy) < bh * 1.6, own = near ? 0 : t % 3.6;
    const a = hit > 0 && t - hit < 1.8 ? t - hit + 1.2 : own, down = hump(span(a, 1.12, 1.42)), gone = a - 1.24, dy = down * 6 * u;
    if (gone > 0) for (let i = 0; i < 26; i++) { const dir = Math.PI * (1.02 + .96 * hash(i * 3)), v = (62 + 88 * hash(i + 5)) * u, x = cx + Math.cos(dir) * v * gone, y = cy - 6 * u + Math.sin(dir) * v * gone + 96 * u * gone * gone, k = (1 - span(gone, .9, 1.7)) * (1 - span(y, ay + ah * .72, ay + ah * .9)); if (k > 0) o.cube(x, y, (3 + 5 * hash(i + 8)) * u, 3.3 * k, i % 3 ? 0 : 1); }
    o.slab(cx - bw / 2, cy - bh / 2 + 7 * u, bw, bh, 1.1, 1, 4); o.slab(cx - bw / 2, cy - bh / 2 + dy, bw, bh, (x, y) => 2.4 - .25 * y + .8 * down + (near ? .35 : 0), 1, 4);
    o.button = { x: cx - bw / 2, y: cy - bh / 2 + dy, w: bw, h: bh };
    const come = near ? 0 : easeOut(span(a, .1, .95)) * (1 - smooth(span(a, 2.3, 3.2))); if (come > .02) o.arrow(cx + 25 * u + (1 - come) * 44 * u, cy + 5 * u + (1 - come) * 34 * u + dy, Math.max(1, Math.round(u * .9)));
    // He points at the button.
    o.act = { at: [cx, cy], aim: [cx, cy], push: Math.max(down, near ? .5 + .5 * Math.sin(t * 7) : 0), grin: near ? .8 : 0 };
  },
];
export const drawScene = (paper, i, now) => { paper.clear(); scenes[i](paper, now); };
