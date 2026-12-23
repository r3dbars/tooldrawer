// Follows each person through one shot, from a few pictures a second. Two-pass
// matching as in ByteTrack, a constant-velocity Kalman filter that takes real time
// steps, and faces joined to bodies, so a turned head does not lose the person.
// Nothing carries over from one shot to the next.
//
// Inside, positions are in picture heights, so a circle stays a circle, and boxes
// are [x1, y1, x2, y2]. Everything returned is in upright source pixels.
export const FPS = 25;
const HIGH = 0.5, LOW = 0.3, START = 0.55, CONFIRM = 2, LOST = 2.5, GATE = 1.1, LOOK = 0.8;
// Longest gap that is filled in: ten pictures at 25 a second, which is what the
// speaker model was trained with. Bodies are looked for less often.
const FACE_GAP = 0.4 + 1e-6, BODY_GAP = 1.2 + 1e-6;
// How long the first and last sighting hold: one search interval of each.
const FACE_EDGE = 0.25, BODY_EDGE = 0.45;
const MEDIAN = 13, MAX_FACES = 6, EPS = 5e-4;
// The most faces of a shot to ask about, and how tall one must be as a share of the
// picture and of the tallest. A passer-by takes as long to score as a guest.
const HEARD = 4, SMALLEST = 0.015, BESIDE = 0.2;

const area = b => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
const shared = (a, b) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
const overlap = (a, b) => { const i = shared(a, b); return i / (area(a) + area(b) - i || 1); };
const mid = b => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
const tall = b => b[3] - b[1];

// The cheapest way to pair rows with columns (Hungarian method). Pairs that cost
// more than `max` are not allowed.
export function assign(cost, max) {
  const n = cost.length, m = cost[0]?.length ?? 0;
  if (!n || !m) return [];
  const N = Math.max(n, m), at = (i, j) => i < n && j < m ? cost[i][j] <= max ? cost[i][j] : 1e6 : max + 1;
  const u = new Float64Array(N + 1), v = new Float64Array(N + 1), row = new Int32Array(N + 1), way = new Int32Array(N + 1);
  for (let i = 1; i <= N; i++) {
    const least = new Float64Array(N + 1).fill(Infinity), used = new Uint8Array(N + 1);
    let j0 = 0;
    row[0] = i;
    do {
      used[j0] = 1;
      let step = Infinity, j1 = 0;
      for (let j = 1; j <= N; j++) if (!used[j]) {
        const c = at(row[j0] - 1, j - 1) - u[row[j0]] - v[j];
        if (c < least[j]) { least[j] = c; way[j] = j0; }
        if (least[j] < step) { step = least[j]; j1 = j; }
      }
      for (let j = 0; j <= N; j++) if (used[j]) { u[row[j]] += step; v[j] -= step; } else least[j] -= step;
      j0 = j1;
    } while (row[j0]);
    do { const j1 = way[j0]; row[j0] = row[j1]; j0 = j1; } while (j0);
  }
  const pairs = [];
  for (let j = 1; j <= m; j++) if (row[j] <= n && cost[row[j] - 1][j - 1] <= max) pairs.push([row[j] - 1, j - 1]);
  return pairs;
}

// One number moving at a steady speed: value, speed and how unsure of both.
class Axis {
  constructor(x, r, c = 1) { this.x = x; this.v = 0; this.a = r; this.b = 0; this.c = c; }
  predict(dt, q) {
    const { a, b, c } = this;
    this.x += this.v * dt;
    this.a = a + 2 * b * dt + c * dt * dt + q * dt ** 3 / 3;
    this.b = b + c * dt + q * dt * dt / 2;
    this.c = c + q * dt;
  }
  update(z, r) {
    const { a, b, c } = this, k = a / (a + r), g = b / (a + r), miss = z - this.x;
    this.x += k * miss;
    this.v += g * miss;
    this.a = a - k * a;
    this.b = b - k * b;
    this.c = c - g * b;
  }
}
class Box {
  constructor(b) {
    const [x, y] = mid(b), r = (0.05 * tall(b)) ** 2;
    this.k = [new Axis(x, r), new Axis(y, r), new Axis(Math.log(b[2] - b[0]), 0.01, 0.05), new Axis(Math.log(tall(b)), 0.01, 0.05)];
  }
  // A track nobody has seen for a moment slows down instead of flying off.
  predict(dt, lost) {
    const [x, y, w, h] = this.k, q = (1.2 * Math.exp(h.x)) ** 2;
    x.predict(dt, q);
    y.predict(dt, q * 0.5);
    for (const size of [w, h]) { size.predict(dt, 0.02); size.v *= Math.exp(-2 * dt); }
    if (lost) for (const place of [x, y]) place.v *= Math.exp(-1.5 * dt);
  }
  update(b, score) {
    const [x, y] = mid(b), r = (0.04 * tall(b)) ** 2 / Math.max(0.15, score);
    this.k[0].update(x, r);
    this.k[1].update(y, r);
    this.k[2].update(Math.log(b[2] - b[0]), 0.006 / score);
    this.k[3].update(Math.log(tall(b)), 0.006 / score);
  }
  get box() {
    const [x, y, w, h] = this.k.map(a => a.x), W = Math.exp(w) / 2, H = Math.exp(h) / 2;
    return [x - W, y - H, x + W, y + H];
  }
}

// How well a head sits in a body: 0 is a perfect fit, 9 is not that body.
function headInBody(head, body) {
  const s = tall(head), hold = shared(head, body) / area(head);
  if (hold < 0.5) return 9;
  const drop = Math.abs(head[1] - body[1]) / s, side = Math.abs(mid(head)[0] - mid(body)[0]) / Math.max(s, body[2] - body[0]);
  return drop > 1.6 ? 9 : 1 - hold + 0.5 * drop + 0.6 * side;
}
// A face box grown to about the whole head, which is steadier to follow.
const headOf = ([x1, y1, x2, y2]) => { const w = x2 - x1, h = y2 - y1; return [x1 - 0.18 * w, y1 - 0.3 * h, x2 + 0.18 * w, y2 + 0.08 * h]; };

// Joins one picture's faces and bodies into people.
export function people(faces, bodies) {
  const found = faces.map(face => ({ face, head: headOf(face.box), body: null }));
  const taken = new Set();
  if (found.length && bodies.length) for (const [i, j] of assign(found.map(p => bodies.map(b => headInBody(p.head, b.box))), 1.6)) {
    found[i].body = bodies[j];
    taken.add(j);
  }
  bodies.forEach((body, j) => { if (!taken.has(j)) found.push({ face: null, head: null, body }); });
  for (const p of found) p.score = Math.max(p.face?.score ?? 0, p.body?.score ?? 0);
  return found;
}

const unlike = (a, b) => {
  let same = 0;
  for (let i = 0; i < a.length; i++) same += Math.sqrt(a[i] * b[i]);
  return Math.sqrt(Math.max(0, 1 - same));
};
// Colours are only compared between the same parts.
const lookGap = (a, b) => a.face && b.face ? unlike(a.face, b.face) : a.body && b.body ? unlike(a.body, b.body) : 0;
const looksOf = p => ({ face: p.face?.look, body: p.body?.look });

// The cheapest of the parts both have, so a turned head or a hidden body does not
// break the match.
function matchCost(track, p) {
  let best = 9;
  const slack = Math.min(1, track.miss * 0.5);
  if (track.head && p.head) {
    const a = track.head.box, b = p.head, s = (tall(a) + tall(b)) / 2, size = Math.abs(Math.log(tall(b) / tall(a)));
    if (size < 0.8) best = Math.hypot(mid(a)[0] - mid(b)[0], mid(a)[1] - mid(b)[1]) / s / (1.3 + slack) + 0.4 * size;
  }
  if (track.body && p.body) {
    const same = overlap(track.body.box, p.body.box);
    if (same > 0.25) best = Math.min(best, 1.05 * (1 - same) + (track.head && p.head ? 0.15 : 0));
  }
  // Only a body before and only a face now, or the other way round.
  if (best === 9 && !(track.head && p.head) && !(track.body && p.body)) {
    const head = p.head ?? track.head?.box, body = p.body?.box ?? track.body?.box;
    if (head && body) best = Math.min(9, 0.3 + 0.5 * headInBody(head, body));
  }
  return best < 9 ? best + LOOK * lookGap(track.look, looksOf(p)) : 9;
}

class Tracker {
  constructor() { this.next = 1; this.live = []; this.done = []; this.t = null; }
  // `looked` is false when only faces were searched for, so that a person seen
  // from behind does not count as gone.
  step(t, faces, bodies, looked) {
    const dt = this.t === null ? 0 : t - this.t, seen = new Map();
    this.t = t;
    if (dt) for (const k of this.live) { k.head?.predict(dt, k.miss); k.body?.predict(dt, k.miss); }
    const found = people(faces, bodies).filter(p => p.score >= LOW), strong = found.filter(p => p.score >= HIGH), weak = found.filter(p => p.score < HIGH);
    const pass = (tracks, list, gate) => {
      if (tracks.length && list.length) for (const [i, j] of assign(tracks.map(k => list.map(p => matchCost(k, p))), gate)) seen.set(tracks[i], list[j]);
    };
    const firm = this.live.filter(k => k.hits >= CONFIRM), soft = this.live.filter(k => k.hits < CONFIRM);
    const free = () => { const used = new Set(seen.values()); return strong.filter(p => !used.has(p)); };
    pass(firm, strong, GATE);
    pass(firm.filter(k => !seen.has(k) && k.miss < 0.6), weak, GATE * 0.7); // Weak boxes only keep a track alive.
    pass(soft, free(), GATE * 0.8);
    const fresh = free();
    for (const [k, p] of seen) this.take(k, p, t);
    for (const p of fresh) if (p.score >= START) {
      const k = { id: this.next++, head: null, body: null, hits: 0, miss: 0, look: {}, points: [] };
      this.live.push(k);
      seen.set(k, p);
      this.take(k, p, t);
    }
    this.live = this.live.filter(k => {
      if (seen.has(k) || !looked && !k.points.at(-1).face) return true;
      k.miss += dt;
      if (k.hits >= CONFIRM && k.miss <= LOST) return true;
      this.done.push(k);
      return false;
    });
  }
  take(k, p, t) {
    const now = { head: p.head, body: p.body?.box }, before = k.points.at(-1);
    for (const [part, other] of [["head", "body"], ["body", "head"]]) {
      if (now[part]) {
        if (!k[part] || k.miss > 0.8) k[part] = new Box(now[part]);
        else k[part].update(now[part], p.score);
      } else if (k[part] && now[other] && before?.[other]) {
        // Carry the hidden part along with the one in sight.
        const a = mid(before[other]), b = mid(now[other]);
        for (const i of [0, 1]) k[part].k[i].x += 0.5 * (b[i] - a[i] - k[part].k[i].v * (t - before.t));
      }
    }
    for (const [part, look] of Object.entries(looksOf(p))) if (look) k.look[part] = k.look[part]?.map((v, i) => 0.85 * v + 0.15 * look[i]) ?? look;
    k.hits++;
    k.miss = 0;
    k.points.push({ t, head: k.head?.box ?? null, body: now.body ?? k.body?.box ?? null, face: p.face, seen: p.body, score: p.score });
  }
  finish() {
    // One sight is enough only where the shot had no chance of a second.
    return [...this.done, ...this.live].filter(k => k.hits >= CONFIRM).sort((a, b) => a.points[0].t - b.points[0].t || a.id - b.id);
  }
}

// Joins a track that ended to one that starts nearby soon after.
export function stitch(tracks, { gap = 4, reach = 2.2, look = 0.3 } = {}) {
  const list = [...tracks];
  for (let i = 0; i < list.length; i++) for (;;) {
    const a = list[i], p = a.points.at(-1);
    let best = null, least = reach;
    for (const b of list) {
      const q = b.points[0], wait = q.t - p.t;
      if (b === a || !(wait > 0 && wait <= gap)) continue;
      const [A, B] = p.head && q.head ? [p.head, q.head] : [p.body, q.body];
      if (!A || !B) continue;
      const far = Math.hypot(mid(A)[0] - mid(B)[0], mid(A)[1] - mid(B)[1]) / ((tall(A) + tall(B)) / 2), size = Math.abs(Math.log(tall(B) / tall(A))), odd = lookGap(a.look, b.look);
      const cost = far + size + 2 * odd;
      if (size < 0.5 && odd <= look && cost < least) { least = cost; best = b; }
    }
    if (!best) break;
    a.points.push(...best.points);
    a.hits += best.hits;
    list.splice(list.indexOf(best), 1);
    if (list.indexOf(a) < i) i--;
  }
  return list;
}

// Values between two sightings, straight from one to the next. Null across a gap
// longer than `gap`. Up to `edge` before the first and after the last, the nearest.
export function between(points, t, gap, edge, read) {
  let lo = 0, hi = points.length;
  while (lo < hi) { const m = lo + hi >> 1; if (points[m].t <= t) lo = m + 1; else hi = m; }
  const a = points[lo - 1], b = points[lo];
  if (!a || !b) { const near = a ?? b; return near && Math.abs(near.t - t) <= edge ? read(near) : null; }
  if (a.t === t || b.t - a.t > gap) return t - a.t <= 0.02 ? read(a) : b.t - t <= 0.02 ? read(b) : null;
  const u = (t - a.t) / (b.t - a.t), from = read(a), to = read(b);
  return from.map((v, i) => v + (to[i] - v) * u);
}

const rect = (b, H) => b && { x: b[0] * H, y: b[1] * H, w: (b[2] - b[0]) * H, h: (b[3] - b[1]) * H };

// A track's frames at the given times.
function framesOf(track, times, H) {
  const faces = track.points.filter(p => p.face), bodies = track.points.filter(p => p.seen);
  const readFace = p => [...p.face.box, ...p.face.eyes.flat()], frames = [];
  for (const t of times) {
    const f = between(faces, t, FACE_GAP, FACE_EDGE, readFace), b = between(bodies, t, BODY_GAP, BODY_EDGE, p => p.seen.box);
    if (f || b) frames.push({
      t, faceBox: rect(f, H), eyes: f && [{ x: f[4] * H, y: f[5] * H }, { x: f[6] * H, y: f[7] * H }], personBox: rect(b, H), asdScore: null,
    });
  }
  return frames;
}

// The box to crop a face from at each picture: the middle value of 13 neighbours
// for the centre and the size, so the crop does not shiver. Four values a frame,
// NaN where there is no face. `first` is the frame number of the first one.
export function cropBoxes(frames, first, count) {
  const raw = Array.from({ length: count }, () => null), out = new Float32Array(4 * count).fill(NaN), reach = MEDIAN >> 1;
  for (const { t, faceBox: b } of frames) if (b) {
    const i = Math.round(t * FPS) - first;
    if (i >= 0 && i < count) raw[i] = [b.x + b.w / 2, b.y + b.h / 2, b.w, b.h];
  }
  for (let i = 0; i < count; i++) if (raw[i]) {
    const near = [];
    for (let j = Math.max(0, i - reach); j <= Math.min(count - 1, i + reach); j++) if (raw[j]) near.push(raw[j]);
    const [cx, cy, w, h] = [0, 1, 2, 3].map(k => { const s = near.map(v => v[k]).sort((a, b) => a - b), n = s.length; return (s[n - 1 >> 1] + s[n >> 1]) / 2; });
    out.set([cx - w / 2, cy - h / 2, w, h], 4 * i);
  }
  return out;
}

// Things in a shot with nobody in it: the same kind of thing in the same place.
function followThings(samples, H) {
  const live = [];
  for (const { t, objects } of samples) for (const d of objects) {
    let best = null, most = 0.2;
    for (const k of live) {
      const p = k.points.at(-1), same = overlap(p.seen.box, d.box);
      if (k.classId === d.classId && p.t < t && t - p.t <= BODY_GAP && same > most) { most = same; best = k; }
    }
    if (!best) live.push(best = { classId: d.classId, points: [] });
    best.points.push({ t, seen: d });
  }
  const size = k => k.points.reduce((sum, p) => sum + p.seen.score * area(p.seen.box), 0);
  return live.sort((a, b) => size(b) - size(a)).slice(0, 3).map(k => ({ ...k, score: k.points.reduce((s, p) => s + p.seen.score, 0) / k.points.length }));
}

// The frame numbers, 25 a second across the whole video, that fall in a shot.
export const frameRange = ({ start, end }) => {
  const first = Math.max(0, Math.ceil(start * FPS - 0.01));
  return { first, count: Math.max(0, Math.ceil(end * FPS - 0.01) - first) };
};

// Which faces of a shot the speaker check is for: large, often in view and near the
// middle. Takes the crop boxes and returns a set of track ids.
export function prominent(faces, { width, height }) {
  const middle = list => list.sort((a, b) => a - b)[list.length >> 1];
  const rows = faces.map(({ trackId, boxes }) => {
    const heights = [], sizes = [], offsets = [];
    for (let i = 0; i < boxes.length; i += 4) if (!Number.isNaN(boxes[i])) {
      heights.push(boxes[i + 3]);
      sizes.push(boxes[i + 2] * boxes[i + 3]);
      offsets.push(Math.abs((boxes[i] + boxes[i + 2] / 2) / width - 0.5) * 2);
    }
    const often = heights.length * 4 / boxes.length;
    return { trackId, tall: middle(heights) ?? 0, rank: heights.length ? middle(sizes) * often * (1 - 0.3 * middle(offsets)) : 0 };
  });
  const tallest = Math.max(0, ...rows.map(row => row.tall));
  const kept = rows.filter(row => row.tall >= SMALLEST * height && row.tall >= BESIDE * tallest).sort((a, b) => b.rank - a.rank);
  return new Set(kept.slice(0, HEARD).map(row => row.trackId));
}

// samples: [{ t, looked, faces, bodies, objects }] in time order. `looked` says
// whether bodies and things were searched for in that picture. Each find is
// { box: {x,y,w,h}, score, look?, eyes?, classId? } in source pixels.
// Returns { tracks, ranges, boxes }. `ranges` are the shots where two or more faces
// share the picture, for the speaker check, and boxes[shot][track] their crops.
export function trackShots(samples, shots, { width, height }) {
  const tracks = [], ranges = [], boxes = {};
  const inner = d => ({ ...d, box: [d.box.x, d.box.y, d.box.x + d.box.w, d.box.y + d.box.h].map(v => v / height), ...(d.eyes && { eyes: d.eyes.map(p => [p.x / height, p.y / height]) }) });
  let next = 0;
  for (const shot of shots) {
    const mine = [];
    for (; next < samples.length && samples[next].t < shot.end - EPS; next++) {
      const s = samples[next];
      // Inside a dissolve two pictures are mixed, so nothing there can be trusted.
      if (s.t >= (shot.cleanFrom ?? shot.start) - EPS && s.t < (shot.cleanTo ?? shot.end)) mine.push({
        t: s.t, looked: s.looked, faces: s.faces.map(inner), bodies: s.bodies.map(inner), objects: s.objects.map(inner),
      });
    }
    const tracker = new Tracker();
    for (const s of mine) tracker.step(s.t, s.faces, s.bodies, s.looked);
    // A flash of a shot may hold a single picture. Trust one clear sight there.
    if (mine.filter(s => s.looked).length < CONFIRM) for (const k of [...tracker.live, ...tracker.done]) if (k.points[0].score >= 0.7) k.hits = Math.max(k.hits, CONFIRM);
    const found = stitch(tracker.finish()), times = mine.map(s => s.t), { first, count } = frameRange(shot);
    const grid = Array.from({ length: count }, (_, i) => (first + i) / FPS);

    // Two faces in the picture together for half a second make it worth asking who speaks.
    const faced = found.map(k => ({ k, faces: k.points.filter(p => p.face) })).filter(f => f.faces.length >= 3)
      .sort((a, b) => b.faces.reduce((s, p) => s + tall(p.face.box), 0) - a.faces.reduce((s, p) => s + tall(p.face.box), 0)).slice(0, MAX_FACES);
    const meets = (a, b) => { const at = new Set(a.faces.map(p => p.t)); return b.faces.filter(p => at.has(p.t)).length >= 3; };
    const asked = faced.some((a, i) => faced.some((b, j) => j > i && meets(a, b))) ? new Set(faced.map(f => f.k)) : new Set();

    const range = { shotId: shot.id, start: shot.start, end: shot.end, tracks: [] };
    let people = 0;
    for (const k of found) {
      const frames = framesOf(k, asked.has(k) ? grid : times, height);
      if (!frames.length) continue;
      const id = `s${shot.id}p${++people}`, sure = k.points.map(p => p.score);
      tracks.push({ id, shot: shot.id, kind: "person", score: sure.reduce((a, b) => a + b) / sure.length, frames });
      if (!asked.has(k)) continue;
      range.tracks.push({ trackId: id });
      (boxes[shot.id] ??= {})[id] = { first, boxes: cropBoxes(frames, first, count) };
    }
    if (range.tracks.length > 1) {
      const chosen = prominent(range.tracks.map(({ trackId }) => ({ trackId, boxes: boxes[shot.id][trackId].boxes })), { width, height });
      range.tracks = range.tracks.filter(({ trackId }) => chosen.has(trackId));
    }
    if (range.tracks.length > 1) ranges.push(range);
    if (!people) followThings(mine, height).forEach((k, i) => {
      const frames = framesOf({ points: k.points }, times, height);
      if (frames.length) tracks.push({ id: `s${shot.id}o${i + 1}`, shot: shot.id, kind: "object", score: k.score, frames });
    });
  }
  return { tracks, ranges, boxes };
}
