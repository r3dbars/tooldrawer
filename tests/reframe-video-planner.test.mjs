// Reframe Video's camera: who is on screen, where the crop sits and how it moves.
// Made-up tracks, scores and sound only, so this says nothing about real footage.
import test from "node:test";
import assert from "node:assert/strict";
import {
  K, ROUND, median, medianFilter, smoothScore, findHolds, rough, resolveTurns, banter, solveAxis, pathAt, cropSize, zoomFor, topFor, splitZoom, slopeLimit,
  prepare, planVideo, cameraAt, planMoves, facesAt, cutMarks, summarizePlan,
} from "../src/tools/reframe-video/planner.js";

const dt = K.DT, sec = s => Math.round(s / dt);
let seed = 7;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const noise = a => (rnd() + rnd() + rnd() - 1.5) * a * 2 / 1.5;
const during = (spans, t) => spans.some(([a, b]) => t >= a && t < b);

// ---------- who is speaking ----------
function talk(T, people, { hidden = [], body = true, voice = null, noiseAmp = 0.08, extraVad = [] } = {}) {
  const n = sec(T), scores = people.map(list => Float64Array.from({ length: n }, (_, k) => Math.min(1, Math.max(0, (during(list, k * dt) ? 0.9 : 0.08) + noise(noiseAmp)))));
  for (const [i, a, b] of hidden) scores[i].fill(NaN, sec(a), sec(b));
  const vad = Float64Array.from({ length: n }, (_, k) => during(people.flat().concat(extraVad), k * dt) ? 0.95 : 0.03);
  const turns = resolveTurns({ S: scores.map(smoothScore), vad, body: people.map(() => new Uint8Array(n).fill(body ? 1 : 0)), voice, rank: people.map((_, i) => i), n });
  return { turns, n, E: turns[0].E, splits: banter(turns, turns[0].E, n) };
}
const oneTurn = (...args) => { const { turns } = talk(...args); assert.equal(turns.length, 1); return turns[0].track; };

test("a steady turn change is cut just before the new voice", () => {
  const { turns } = talk(10, [[[0, 5]], [[5.2, 10]]]), cut = turns[1].from * dt;
  assert.equal(turns.length, 2);
  assert.ok(cut >= 5.0 && cut <= 5.2, cut);
});
for (const len of [0.2, 0.3, 0.4, 0.5]) test(`a ${len} s "yeah" in a pause is ignored`, () => {
  oneTurn(10, [[[0, 4], [4.7, 10]], [[4.1, 4.1 + len]]]);
});
test("a 0.9 s remark inside a sentence is ignored", () => { oneTurn(10, [[[0, 4], [5.1, 10]], [[4.1, 5.0]]]); });
test("a 0.9 s answer that nobody follows is shown", () => { assert.equal(talk(10, [[[0, 4]], [[4.3, 5.2]]]).turns.length, 2); });
test("a remark over running speech is ignored", () => { oneTurn(10, [[[0, 10]], [[3, 3.4], [6, 6.3]]]); });
test("the minimum hold is kept", () => {
  const { turns, n } = talk(12, [[[0, 3], [4, 12]], [[3, 4]]]);
  for (const t of turns.slice(1)) assert.ok((t.to - t.from) * dt >= K.T_MIN_HOLD - 1e-6 || t.to === n);
});
test("a hidden face with a tracked body is held", () => { oneTurn(10, [[[0, 10]], []], { hidden: [[0, 3, 6]] }); });
test("a hidden face loses to someone who answers", () => { assert.equal(talk(12, [[[0, 5]], [[5.2, 12]]], { hidden: [[0, 3, 12]] }).turns.length, 2); });
test("an off-camera voice changes nothing", () => { oneTurn(12, [[[0, 4]], []], { extraVad: [[4, 12]] }); });
test("silence changes nothing", () => { oneTurn(14, [[[0, 4], [12, 14]], []]); });
test("a shot opens on the first person to speak", () => { assert.equal(oneTurn(8, [[], [[1.8, 8]]]), 1); });
test("there is no flash cut before a shot ends", () => { oneTurn(8, [[[0, 7.3]], [[7.4, 8]]]); });
test("1.8 s of talking over each other makes a split of at least 2.5 s", () => {
  const { splits } = talk(12, [[[0, 6.8]], [[5, 12]]]);
  assert.deepEqual(splits.map(s => s.why), ["crosstalk"]);
  assert.ok((splits[0].to - splits[0].from) * dt >= K.T_SPLIT_MIN - 1e-9);
});
test("1.2 s of talking over each other does not", () => { assert.equal(talk(12, [[[0, 6.2]], [[5, 12]]]).splits.length, 0); });
test("a rapid exchange makes one split", () => {
  const a = [], b = [];
  for (let t = 4; t < 14; t += 3.2) { a.push([t, t + 1.5]); b.push([t + 1.6, t + 3.1]); }
  assert.deepEqual(talk(24, [[[0, 3.9], ...a, [17, 24]], b]).splits.map(s => s.why), ["rapid"]);
});
test("20 random conversations keep the minimum hold", () => {
  let cuts = 0;
  for (let j = 0; j < 20; j++) {
    const people = [[], [], []];
    for (let t = 0; t < 60;) { const l = 0.2 + rnd() * rnd() * 9; people[Math.floor(rnd() * 3)].push([t, t + l]); t += l + rnd() * 0.6 - 0.2; }
    const { turns } = talk(60, people, { noiseAmp: 0.2 });
    for (const t of turns.slice(1, -1)) assert.ok((t.to - t.from) * dt >= K.T_MIN_HOLD - 1e-6);
    cuts += turns.length - 1;
  }
  assert.ok(cuts > 20, "the conversations did change speaker");
});
test("200 noisy turn changes are cut on time", () => {
  for (let j = 0; j < 200; j++) {
    const end = 4 + rnd() * 2, start = end + 0.1 + rnd() * 0.6, { turns } = talk(12, [[[0, end]], [[start, 12]]], { noiseAmp: 0.25 });
    assert.equal(turns.length, 2);
    const late = turns[1].from * dt - start;
    assert.ok(late > -0.35 && late < 0.1, late);
  }
});
test("200 noisy remarks of 0.2 to 0.5 s cause no cut", () => {
  for (let j = 0; j < 200; j++) { const s = 4 + rnd(), l = 0.2 + rnd() * 0.3; oneTurn(10, [[[0, s], [s + l + 0.2, 10]], [[s + 0.1, s + 0.1 + l]]], { noiseAmp: 0.25 }); }
});
test("a silent bystander is not shown when the speaker's body is lost too", () => { oneTurn(10, [[[0, 10]], []], { hidden: [[0, 3, 9]], body: false }); });
test("a matching voice holds a face hidden for 7 s", () => {
  oneTurn(12, [[[0, 12]], []], { hidden: [[0, 3, 10]], voice: [new Uint8Array(sec(12)).fill(1), new Uint8Array(sec(12))] });
});
test("a handover soon after a shot starts opens on the new speaker, or waits", () => {
  oneTurn(8, [[[0, 0.6]], [[0.7, 8]]]);
  const { turns } = talk(8, [[[0, 0.95]], [[1.0, 8]]]);
  assert.ok(turns.length === 1 || turns[1].from * dt >= K.T_MIN_HOLD - 1e-9);
});

// ---------- how the camera moves ----------
const make = (T, fn, j = 0.012) => Float64Array.from({ length: sec(T) }, (_, k) => fn(k * dt) + noise(j));
const ramp = (t, a, b, from, to) => t < a ? from : t > b ? to : from + (to - from) * (t - a) / (b - a);
function travel(x, T, options) {
  const r = solveAxis(x, options), f = 1 / 30, p = [], gear = r.gear || 1, lo = Math.min(...x) - 1e-9, hi = Math.max(...x) + 1e-9;
  for (let t = 0; t < T; t += f) p.push(pathAt(r.knots, t));
  let v = 0, a = 0, still = 0;
  for (let i = 1; i < p.length; i++) {
    const s = Math.abs(p[i] - p[i - 1]) / f;
    v = Math.max(v, s);
    if (s < 1e-9) still++;
    if (i > 1) a = Math.max(a, Math.abs(p[i] - 2 * p[i - 1] + p[i - 2]) / f / f);
  }
  assert.ok(v <= K.V * gear + 1e-6, `speed ${v}`);
  assert.ok(a <= K.A * gear + 0.01, `acceleration ${a}`);
  assert.ok(p.every(q => q >= lo && q <= hi), "overshoot");
  return { ...r, v, still: still / (p.length - 1) };
}
const walker = { half: 0.12 };

test("someone seated and swaying: no motion at all", () => {
  const r = travel(make(60, t => 1 + 0.08 * Math.sin(t * 0.9)), 60);
  assert.deepEqual([r.kind, r.v, r.still, r.knots.length], ["lock", 0, 1, 1]);
});
test("a two-second lean: no motion at all", () => { assert.equal(travel(make(30, t => t > 10 && t < 12 ? 1.3 : 1), 30).still, 1); });
test("a new seat: hold, one pan, hold", () => { const r = travel(make(20, t => ramp(t, 9, 11, 0.6, 1.3)), 20, walker); assert.equal(r.kind, "pan"); assert.ok(r.still > 0.7); });
test("a slow stroll is followed", () => { const r = travel(make(12, t => ramp(t, 2, 10, 0.5, 2.5)), 12, walker); assert.equal(r.gear, 1); assert.ok(r.worst < 0.34); });
test("a short brisk walk is followed", () => { const r = travel(make(12, t => ramp(t, 5, 5.82, 0.6, 1.5)), 12, walker); assert.ok(!r.lost && r.worst <= 0.34); });
test("a brisk walk across the whole frame steps up the speed", () => { const r = travel(make(12, t => ramp(t, 4, 5.96, 0.5, 2.66)), 12, walker); assert.ok(!r.lost && r.gear > 1); });
test("the comfort speed alone would lose that walk", () => {
  const x = make(12, t => ramp(t, 4, 5.96, 0.5, 2.66), 0), p = slopeLimit(x, K.V);
  assert.ok(Math.max(...x.map((v, i) => Math.abs(v - p[i]))) > 0.5);
});
test("pacing back and forth is followed", () => { assert.ok(!travel(make(40, t => 1.5 + 0.7 * Math.sin(t * 0.7)), 40, walker).lost); });
test("three seats in a row", () => { assert.ok(!travel(make(30, t => t < 20 ? ramp(t, 10, 11.5, 0.6, 1.2) : ramp(t, 20, 21.5, 1.2, 0.7)), 30, walker).lost); });
test("200 random walks: speed limits, no overshoot, the same answer twice", () => {
  for (let j = 0; j < 200; j++) {
    let v = 0, p = 1.5;
    const x = Float64Array.from({ length: sec(20) }, () => {
      if (rnd() < 0.02) v = rnd() < 0.5 ? 0 : (rnd() - 0.5) * 1.6;
      p += v * dt;
      if (p < 0.5 || p > 2.66) { v = -v; p = Math.min(2.66, Math.max(0.5, p)); }
      return Math.min(2.66, Math.max(0.5, p + noise(0.015)));
    });
    assert.ok(!travel(x, 20, walker).lost);
    assert.deepEqual(solveAxis(x, walker), solveAxis(x, walker));
  }
});
test("centering on every frame would jitter where the planner is still", () => {
  const x = make(60, t => 1 + 0.08 * Math.sin(t * 0.9));
  assert.ok(x.reduce((sum, v, i) => sum + (i ? Math.abs(v - x[i - 1]) : 0), 0) / x.length * 607.5 > 3);
  assert.equal(solveAxis(x).kind, "lock");
});

// ---------- crop shapes ----------
for (const [name, W, H, w, h] of [["16:9", 1920, 1080, 607.5, 1080], ["21:9", 2560, 1080, 607.5, 1080], ["4:3", 1440, 1080, 607.5, 1080], ["1:1", 1080, 1080, 607.5, 1080],
  ["9:16", 1080, 1920, 1080, 1920], ["9:20", 1080, 2400, 1080, 1920], ["720p", 1280, 720, 405, 720]])
  test(`the crop for ${name}`, () => { assert.deepEqual(cropSize(W, H, 1080, 1920), { w, h }); });
test("a small face is enlarged with hair and chin inside, but never past what the source can carry", () => {
  const zoom = zoomFor(0.10, 607.5, 1080), h = 1080 / zoom, top = topFor({ eyeY: 420, faceTop: 372, faceH: 108, chin: 480 }, h, 1080);
  assert.ok(zoom > 1 && zoom <= K.ZOOM_MAX);
  assert.ok(top >= 0 && top + h <= 1080 + 1e-9);
  assert.ok(372 - 0.35 * 108 > top && 480 < top + h);
  assert.equal(zoomFor(0.10, 405, 1080), 1);
});
test("a split panel zooms until the other face is out", () => {
  const base = cropSize(1920, 1080, 1080, 958);
  assert.ok(base.w / 2 > 700 - 100, "both would show without zoom");
  assert.ok(base.w / splitZoom(700, 200, base.w) / 2 <= 700 - 100);
});

// ---------- whole plans ----------
const box = (cx, cy, s) => ({ x: cx - s / 2, y: cy - s * 0.6, w: s, h: s * 1.25 });
function track(id, shot, [from, to], x, says = [], { y = 400, size = 170, fps = 12.5, kind = "person", face = () => true, person = true, score = 0.9, w = 500, h = 800 } = {}) {
  const frames = [];
  for (let t = from; t < to - 1e-9; t += 1 / fps) {
    const cx = (typeof x === "function" ? x(t) : x) + noise(3), seen = kind === "person" && face(t);
    frames.push({
      t, faceBox: seen ? box(cx, y, size) : null, eyes: seen ? [{ x: cx - size * 0.2, y: y - size * 0.1 }, { x: cx + size * 0.2, y: y - size * 0.1 }] : null,
      personBox: person ? { x: cx - w / 2, y: y - 120, w, h } : null, asdScore: seen ? (during(says, t) ? 0.92 : 0.06) : null,
    });
  }
  return { id, shot, kind, score, frames };
}
const video = (shots, tracks, T, speech = [[0, T]], more = {}) => ({
  width: 1920, height: 1080, shots: shots.map(([start, end, x], i) => ({ id: i, start, end, ...x })), tracks,
  audio: { hop: 0.032, vad: Array.from({ length: Math.ceil(T / 0.032) }, (_, k) => during(speech, k * 0.032) ? 0.95 : 0.02) }, ...more,
});
const two = (T = 20) => video([[0, T]], [track("A", 0, [0, T], 560, [[0, 6], [13, T]]), track("B", 0, [0, T], 1360, [[6.2, 12.8]])], T);
const layouts = p => p.segments.map(s => s.layout);
const inside = (r, W, H) => r.x >= -1e-6 && r.y >= -1e-6 && r.w > 0 && r.h > 0 && r.x + r.w <= W + 1e-6 && r.y + r.h <= H + 1e-6;

// What every plan promises: no gaps, nothing outside the picture, no stretching and no jump inside a part.
function sound(p, T, W = 1920, H = 1080) {
  let at = p.segments[0].start, last = null;
  for (const s of p.segments) { assert.ok(Math.abs(s.start - at) < 1e-9 && s.end > s.start, "gap"); at = s.end; }
  assert.ok(Math.abs(at - T) < 1e-9, "end");
  for (let t = 0; t < T; t += 1 / 30) {
    const c = cameraAt(p, t);
    c.views.forEach(({ kind, src, dst }, i) => {
      assert.ok(inside(src, W, H), `out of the picture at ${t}`);
      assert.ok(inside(dst, 1080, 1920), "out of the frame");
      if (kind === "crop") assert.ok(Math.abs(src.w / src.h - dst.w / dst.h) < 1e-6, "stretched");
      if (last?.shown === c.shown) assert.ok(Math.abs(src.x - last.views[i].src.x) <= K.V * 4 / 30 * src.w + 1e-6, "jump inside a part");
    });
    last = c;
  }
  return p;
}
const plan = (analysis, T, edits) => sound(planVideo(analysis, edits), T, analysis.width, analysis.height);

test("podcast: hard cuts, and the same framing on return", () => {
  const p = plan(two(), 20);
  assert.deepEqual(p.segments.map(s => s.targets), [["A"], ["B"], ["A"]]);
  assert.equal(p.segments[0].views[0].x[0][1], p.segments[2].views[0].x[0][1]);
});
test("a scene cut starts over, with no pan across it", () => {
  const p = plan(video([[0, 5], [5, 10]], [track("A", 0, [0, 5], 500, [[0, 5]]), track("B", 1, [5, 10], 1500, [[5, 10]])], 10), 10), x = t => cameraAt(p, t).views[0].src.x;
  assert.equal(x(5 - 1 / 30), x(0));
  assert.equal(x(5), x(9.9));
  assert.ok(x(5) - x(0) > 500);
});
test("a dissolve holds to its midpoint, then cuts", () => {
  const p = plan(video([[0, 5, { cleanTo: 4.5 }], [5, 10, { cleanFrom: 5.5 }]], [track("A", 0, [0, 5], t => t < 4.5 ? 500 : 900, [[0, 5]]), track("B", 1, [5, 10], t => t < 5.5 ? 900 : 1500, [[5, 10]])], 10), 10);
  assert.deepEqual(p.segments.map(s => s.views[0].move), ["lock", "lock"]);
});
test("jump cuts from one angle do not twitch", () => {
  const p = plan(video([[0, 5], [5, 10], [10, 15]], [track("A", 0, [0, 5], 900, [[0, 5]]), track("B", 1, [5, 10], 925, [[5, 10]]), track("C", 2, [10, 15], 890, [[10, 15]])], 15), 15);
  assert.equal(p.segments.length, 3);
  assert.equal(new Set(p.segments.map(s => s.views[0].x[0][1])).size, 1);
});
test("two people close together share one framing", () => {
  const p = plan(video([[0, 12]], [track("A", 0, [0, 12], 900, [[0, 6]]), track("B", 0, [0, 12], 1100, [[6.2, 12]])], 12), 12);
  assert.deepEqual(p.segments.map(s => s.targets.toSorted()), [["A", "B"]]);
});
const crosstalk = () => video([[0, 16]], [track("B", 0, [0, 16], 1360, [[0, 8]]), track("A", 0, [0, 16], 560, [[5, 16]])], 16);
test("talking over each other: a split with the left person on top", () => {
  const s = plan(crosstalk(), 16).segments.find(q => q.layout === "split");
  assert.deepEqual(s.targets, ["A", "B"]);
  assert.equal(s.divider, K.SPLIT_GAP);
  assert.ok(!layouts(plan(crosstalk(), 16, { autoSplit: false })).includes("split"));
});
test("split mode with two people, one and none", () => {
  const p = plan(video([[0, 5], [5, 10], [10, 15]], [track("A", 0, [0, 5], 560, [[0, 5]]), track("B", 0, [0, 5], 1360), track("C", 1, [5, 10], 900, [[5, 10]])], 15), 15, { mode: "split" });
  assert.deepEqual(layouts(p), ["split", "single", "fit"]);
  assert.equal(p.segments[1].why, "split-needs-two");
});
const slides = (screen = { x: 0, y: 0, w: 1920, h: 1080 }) => video([[0, 5, { content: { screen: { rect: screen }, webcam: { rect: { x: 1500, y: 780, w: 400, h: 280 }, trackId: "W" } } }]],
  [track("W", 0, [0, 5], 1700, [[0, 5]], { y: 900, size: 90, person: false })], 5);
test("slides with a webcam: slide above, speaker below", () => {
  const p = plan(slides(), 5), [a, b] = cameraAt(p, 1).views;
  assert.deepEqual([p.segments[0].layout, a.kind, b.kind, p.segments[0].backdrop], ["slides", "contain", "crop", "blur"]);
  assert.equal(a.dst.y + a.dst.h, b.dst.y);
  assert.equal(b.dst.y + b.dst.h, 1920);
  assert.ok(b.src.x >= 1500 && b.src.y >= 780 && b.src.x + b.src.w <= 1900 && b.src.y + b.src.h <= 1060);
});
test("no faces: one clear object is followed, otherwise the whole picture stays", () => {
  const p = plan(video([[0, 5], [5, 10]], [track("dog", 0, [0, 5], 1200, [], { kind: "object" })], 10, []), 10);
  assert.deepEqual(p.segments.map(s => s.why), ["object", "no-subject"]);
  assert.deepEqual(layouts(p), ["single", "fit"]);
});
const missedCut = () => video([[0, 10]], [track("A", 0, [0, 10], t => t < 5 ? 500 : 1400, [[0, 10]])], 10);
test("a missed scene cut is a cut, not a whip pan", () => {
  assert.deepEqual(plan(missedCut(), 10).segments.map(s => s.views[0].move), ["lock", "lock"]);
});
test("turned away with a silent bystander: hold", () => {
  assert.equal(plan(video([[0, 12]], [track("A", 0, [0, 12], 560, [[0, 12]], { face: t => t < 4 || t > 7 }), track("B", 0, [0, 12], 1360)], 12), 12).segments.length, 1);
});
const walk = () => video([[0, 12]], [track("A", 0, [0, 12], t => ramp(t, 4, 7, 350, 1550), [[0, 12]])], 12);
test("someone walking across stays in the crop", () => {
  const a = walk(), p = plan(a, 12);
  assert.deepEqual([p.segments.length, p.segments[0].views[0].move], [1, "pan"]);
  for (const { t, faceBox } of a.tracks[0].frames) { const { src } = cameraAt(p, t).views[0]; assert.ok(faceBox.x >= src.x && faceBox.x + faceBox.w <= src.x + src.w, `lost at ${t}`); }
});
test("a close-up keeps both ears in view on a lean or walk without chasing small movements", () => {
  // The face detector sees the cheeks. The whole head measures 166 px across.
  for (const travel of [3, 20, 173]) {
    const frames = Array.from({ length: 60 }, (_, i) => {
      const t = i / 12, x = 320 - travel * Math.cos(Math.PI * t / 5);
      return { t, faceBox: { x: x - 68.5, y: 68, w: 137, h: 167 } };
    });
    const person = { id: "A", kind: "person", shot: 0, score: 0.94, frames };
    const p = plan(video([[0, 5]], [person], 5, [], { width: 640, height: 360 }), 5);
    assert.deepEqual(layouts(p), ["single"]);
    if (travel === 3) assert.equal(p.segments[0].views[0].move, "lock");
    for (const { t, faceBox } of frames) {
      const { src } = cameraAt(p, t).views[0], center = faceBox.x + faceBox.w / 2;
      assert.ok(src.x <= center - 83 && src.x + src.w >= center + 83, `edge of head clipped at ${t}, travel ${travel}`);
    }
  }
});
for (const [name, width, height, layout] of [["21:9", 2560, 1080, "single"], ["4:3", 1440, 1080, "single"], ["1:1", 1080, 1080, "single"], ["9:16", 1080, 1920, "whole"], ["9:20", 1080, 2400, "single"]])
  test(`a ${name} source`, () => {
    assert.deepEqual(layouts(plan({ ...video([[0, 5]], [track("A", 0, [0, 5], width * 0.6, [[0, 5]])], 5), width, height }, 5)), [layout]);
  });
test("a one-frame shot keeps its own framing", () => {
  const p = plan(video([[0, 0.04], [0.04, 3]], [track("A", 1, [0.04, 3], 700, [[0, 3]])], 3), 3);
  assert.deepEqual([p.segments.length, p.segments[0].inserts.length, cameraAt(p, 0).layout, cameraAt(p, 0.05).layout], [1, 1, "fit", "single"]);
});
test("the same input gives the same bytes", () => {
  const a = two();
  assert.equal(JSON.stringify(planVideo(a)), JSON.stringify(planVideo(structuredClone(a))));
});
test("30 minutes with two people", () => {
  const T = 1800, A = [], B = [];
  for (let t = 0; t < T; t += 24) { A.push([t, t + 14]); B.push([t + 14.2, t + 23.8]); }
  const a = video([[0, T]], [track("A", 0, [0, T], t => 560 + 60 * Math.sin(t / 9), A), track("B", 0, [0, T], 1360, B)], T);
  assert.equal(plan(a, T).segments.length, 150);
  plan(a, T, { overrides: [{ from: 3, to: 9, offsetX: 0.1 }] });
});
test("no sound track: hold the largest person", () => {
  const voiced = two();
  const { audio, ...a } = voiced;
  const muted = plan(a, 20).segments;
  assert.equal(muted.length, 1);
  assert.equal(muted[0].why, "no-speech");
  const silent = { ...a, audio: { ...audio, vad: audio.vad.map(() => 0) } };
  assert.deepEqual(plan(silent, 20).segments, muted);
  assert.equal(plan(voiced, 20).segments[0].why, "speaker");
});
test("baked-in black bars stay out of the crop", () => {
  const a = { ...video([[0, 5]], [track("A", 0, [0, 5], 300, [[0, 5]], { y: 450 })], 5), active: { x: 240, y: 138, w: 1440, h: 804 } }, { src } = cameraAt(plan(a, 5), 1).views[0];
  assert.ok(src.x >= 240 - 1e-6 && src.y >= 138 - 1e-6 && src.y + src.h <= 942 + 1e-6);
  assert.deepEqual(cameraAt(plan(a, 5, { mode: "fit" }), 1).views[0].src, a.active);
});
test("faces too close for a split are not split", () => {
  const p = plan(video([[0, 14]], [track("A", 0, [0, 14], 700, [[0, 8]], { size: 260 }), track("B", 0, [0, 14], 1000, [[5, 14]], { size: 260 })], 14), 14);
  assert.ok(layouts(p).every(l => l === "single"));
});
test("a face wider than the crop is centered", () => {
  const { src } = cameraAt(plan(video([[0, 5]], [track("A", 0, [0, 5], 960, [[0, 5]], { size: 700, y: 520 })], 5), 5), 1).views[0];
  assert.ok(Math.abs(src.x + src.w / 2 - 960) < 10);
});
const tooFast = () => video([[0, 12]], [track("A", 0, [0, 12], t => 960 + 640 * Math.sin(t * 2.7), [[0, 12]], { fps: 25 })], 12);
test("faster than any pan: the whole picture", () => { assert.equal(plan(tooFast(), 12).segments[0].why, "too-fast"); });

// ---------- what preview, export and the timeline read ----------
test("cameraAt gives every layout ready-made rectangles", () => {
  const cases = [[two(), 1, "single"], [two(), 1, "split", { mode: "split" }], [two(), 1, "fit", { mode: "fit" }], [slides(), 1, "slides"],
    [{ ...video([[0, 5]], [], 5), width: 1080, height: 1920 }, 1, "whole"]];
  for (const [a, t, layout, edits] of cases) {
    const p = planVideo(a, edits), c = cameraAt(p, t);
    assert.equal(c.layout, layout);
    assert.equal(c.segment, p.segments[0]);
    assert.deepEqual([c.width, c.height, c.outW, c.outH], [a.width, a.height, 1080, 1920]);
    assert.equal(c.backdrop, ["fit", "slides"].includes(layout) ? "blur" : undefined);
    assert.equal(c.divider, layout === "split" ? K.SPLIT_GAP : undefined);
    assert.equal(c.views.length, ["split", "slides"].includes(layout) ? 2 : 1);
    for (const v of c.views) {
      assert.deepEqual(Object.keys(v.src).sort(), ["h", "w", "x", "y"]);
      assert.ok(Object.values(v.src).every(Number.isFinite) && inside(v.src, a.width, a.height));
    }
  }
});
test("cameraAt keeps fractions, and holds before the start and after the end", () => {
  const p = planVideo(walk()), xs = Array.from({ length: 60 }, (_, i) => cameraAt(p, 5 + i / 60).views[0].src.x);
  assert.ok(xs.some(x => x % 1), "a pan is not rounded to whole pixels");
  assert.deepEqual(cameraAt(p, -1).views, cameraAt(p, 0).views);
  assert.deepEqual(cameraAt(p, 99).views, cameraAt(p, 12).views);
});
test("a frame a hair before a cut already belongs to the new part", () => {
  const p = planVideo(two()), cut = p.segments[1].start;
  assert.equal(cameraAt(p, cut - 4e-4).segment, p.segments[1]);
  assert.equal(cameraAt(p, cut - 0.01).segment, p.segments[0]);
});
test("a crop pushed over the edge is brought back inside", () => {
  const p = planVideo(two());
  p.segments[0].views[0].x = [[0, -500]];
  assert.equal(cameraAt(p, 1).views[0].src.x, 0);
  p.segments[0].views[0].x = [[0, 5000]];
  assert.equal(cameraAt(p, 1).views[0].src.x, 1920 - 607.5);
});
test("a screen area that runs past the picture is trimmed", () => {
  assert.deepEqual(cameraAt(planVideo(slides({ x: -10, y: 20, w: 1500, h: 1100 })), 1).views[0].src, { x: 0, y: 20, w: 1490, h: 1060 });
});
test("a picture within 1% of vertical fills the frame without thin bars", () => {
  const { src, dst } = cameraAt(planVideo({ ...video([[0, 5]], [], 5), width: 1080, height: 1910 }), 1).views[0];
  assert.ok(Math.abs(src.w / src.h - dst.w / dst.h) < 1e-9);
  assert.deepEqual(dst, { x: 0, y: 0, w: 1080, h: 1920 });
});
test("planMoves is true exactly while the picture changes", () => {
  const p = planVideo(walk()), f = 1 / 30, x = t => cameraAt(p, t).views[0].src.x;
  let moving = 0;
  for (let t = 0; t + f < 12; t += f) {
    const changed = Math.abs(x(t + f) - x(t)) > 1e-3;
    if (changed) { moving++; assert.ok(planMoves(p, t, t + f), `missed a move at ${t}`); }
  }
  assert.ok(moving > 30);
  assert.equal(planMoves(p, 0, 1), false);
  assert.equal(planMoves(p, 10, 12), false);
  assert.equal(planMoves(p, 0, 12), true);
});
test("planMoves sees a cut inside a held frame, and nothing else in a locked plan", () => {
  const p = planVideo(two()), cut = p.segments[1].start;
  assert.equal(planMoves(p, 0, cut), false);
  assert.equal(planMoves(p, cut - 0.5, cut + 0.5), true);
  assert.equal(planMoves(p, cut, p.segments[1].end), false);
  assert.equal(planMoves(planVideo(two(), { mode: "fit" }), 0, 20), false);
});
test("facesAt lists people left to right and says who is heard", () => {
  const a = two();
  a.tracks.reverse();
  a.tracks.push(track("cup", 0, [0, 20], 100, [], { kind: "object" }));
  const early = facesAt(a, 3), later = facesAt(a, 10);
  assert.deepEqual(early.map(f => [f.trackId, f.side, f.active]), [["A", "left", true], ["B", "right", false]]);
  assert.deepEqual(later.map(f => f.active), [false, true]);
  assert.ok(Math.abs(early[0].box.x + early[0].box.w / 2 - 560) < 5);
  assert.ok(early[0].personBox.w > early[0].box.w);
});
test("facesAt names the side of a lone person, and the middle of three", () => {
  const at = x => facesAt(video([[0, 5]], [track("A", 0, [0, 5], x)], 5), 1)[0].side;
  assert.deepEqual([at(200), at(960), at(1700)], ["left", "center", "right"]);
  const row = video([[0, 5]], [track("C", 0, [0, 5], 900), track("A", 0, [0, 5], 300), track("B", 0, [0, 5], 600)], 5);
  assert.deepEqual(facesAt(row, 1).map(f => f.trackId + " " + f.side), ["A left", "B center", "C right"]);
});
test("facesAt moves between samples and only shows who is there", () => {
  const a = video([[0, 5], [5, 10]], [track("A", 0, [0, 3], t => 400 + 100 * t, [], { fps: 5 }), track("B", 1, [5, 10], 900, [], { face: () => false })], 10);
  const x = t => facesAt(a, t)[0].box.x + 85;
  assert.ok(Math.abs(x(1.1) - 510) < 5);
  assert.deepEqual(facesAt(a, 4), []);
  assert.deepEqual(facesAt(a, 4.9), []);
  const [turned] = facesAt(a, 6); // facing away: the body can still be picked
  assert.equal(turned.trackId, "B");
  assert.deepEqual(turned.box, turned.personBox);
});
test("cutMarks leaves out the start and tells camera cuts from speakers", () => {
  const T = 20, a = video([[0, 12], [12, T]], [track("A", 0, [0, 12], 560, [[0, 6]]), track("B", 0, [0, 12], 1360, [[6.2, 12]]), track("C", 1, [12, T], 900, [[12, T]])], T), p = planVideo(a);
  assert.deepEqual(cutMarks(p).map(m => [m.kind, m.edited, m.segmentIndex]), [["speaker", false, 1], ["shot", false, 2]]);
  assert.deepEqual(cutMarks(p).map(m => m.time), p.segments.slice(1).map(s => s.start));
  assert.equal(cutMarks(p)[1].time, 12);
  assert.deepEqual(cutMarks(planVideo(a, { overrides: [{ from: 12, to: T, offsetX: 0.1 }] })).map(m => m.edited), [false, true]);
  assert.deepEqual(cutMarks(planVideo(a, { mode: "fit" })).map(m => [m.kind, m.edited]), [["shot", false]]);
  assert.deepEqual(cutMarks(planVideo(missedCut())).map(m => m.kind), ["shot"]);
});
test("summarizePlan counts shots, new speakers and scenes left whole", () => {
  assert.deepEqual(summarizePlan(planVideo(two())), { shots: 1, speakerCuts: 2, layout: "follow", wholePictureScenes: 0 });
  assert.deepEqual(summarizePlan(planVideo(two(), { mode: "split" })), { shots: 1, speakerCuts: 0, layout: "split", wholePictureScenes: 0 });
  assert.deepEqual(summarizePlan(planVideo(two(), { mode: "fit" })), { shots: 1, speakerCuts: 0, layout: "fit", wholePictureScenes: 0 });
  assert.equal(summarizePlan(planVideo(crosstalk())).layout, "mixed");
  assert.equal(summarizePlan(planVideo(slides())).layout, "mixed");
  const empty = video([[0, 5], [5, 10]], [track("A", 0, [0, 5], 700, [[0, 5]])], 10);
  assert.deepEqual(summarizePlan(planVideo(empty)), { shots: 2, speakerCuts: 0, layout: "mixed", wholePictureScenes: 1 });
  assert.equal(summarizePlan(planVideo(tooFast())).wholePictureScenes > 0, true);
});
test("prepare runs once per analysis and leaves it untouched", () => {
  const a = two(), before = JSON.stringify(a);
  assert.equal(prepare(a), prepare(a));
  planVideo(a, { mode: "split" });
  assert.equal(JSON.stringify(a), before);
  assert.ok(Object.isFrozen(K));
  assert.equal(planVideo(a).round, ROUND);
});

// ---------- shots too short to be a section ----------
// At the end, because the tests above share one stream of made-up noise.
const flashed = (len = 0.28, F = track("F", 1, [5, 5 + len], 1500), T = 10 + len) =>
  video([[0, 5], [5, 5 + len], [5 + len, T]], [track("A", 0, [0, 5], 500, [[0, 5]]), ...F ? [F] : [], track("B", 2, [5 + len, T], 900, [[5 + len, T]])], T);
const picture = (p, t) => { const { layout, backdrop, divider, views } = cameraAt(p, t); return { layout, backdrop, divider, views }; };
const holds = (p, t, x) => { const { src } = cameraAt(p, t).views[0]; return src.x <= x - 85 && src.x + src.w >= x + 85; };
const spans = p => p.segments.map(s => [s.start, s.end]);

test("a flash joins the section before it and keeps its own framing", () => {
  const p = plan(flashed(), 10.28), at = cameraAt(p, 5.1);
  assert.deepEqual(spans(p), [[0, 5.28], [5.28, 10.28]]);
  assert.deepEqual([p.segments[0].own, p.segments[1].own, p.segments[1].inserts], [5, undefined, undefined]);
  assert.equal(at.segment, p.segments[0]);
  assert.equal(at.shown, p.segments[0].inserts[0]);
  assert.deepEqual(at.shown.targets, ["F"]);
  assert.ok(holds(p, 5.1, 1500), "the face in the flash is in the frame");
  assert.ok(!holds(p, 4.9, 1500), "the crop before it would have cut that face off");
  for (const t of [0, 4.99, 5.28, 9]) assert.equal(cameraAt(p, t).shown, cameraAt(p, t).segment);
});
test("a joined flash looks exactly as it does in a section of its own", () => {
  const walker = track("F", 1, [5, 5.32], t => 1200 + 900 * (t - 5)), small = track("F", 1, [5, 5.32], 1500, [], { size: 60 }), dog = track("F", 1, [5, 5.32], 1300, [], { kind: "object" });
  for (const F of [walker, small, dog, null]) {
    const a = flashed(0.32, F), joined = plan(a, 10.32);
    // Framing the flash by time the way the planner already does gives it a section to compare with.
    const alone = planVideo(a, { overrides: [{ from: 5, to: 5.32, ...(F && F.kind !== "object" ? { targetTrackId: "F" } : F ? { layout: "single" } : { layout: "fit" }) }] });
    assert.deepEqual([joined.segments.length, alone.segments.length], [2, 3]);
    for (let t = 0; t < 10.32; t += 1 / 60) assert.deepEqual(picture(joined, t), picture(alone, t), `${F?.kind} at ${t}`);
  }
});
test("only shots under 0.35 s join", () => {
  for (const [len, sections] of [[0.04, 2], [0.2, 2], [0.34, 2], [0.35, 3], [0.36, 3], [0.6, 3], [1, 3]])
    assert.equal(plan(flashed(len), 10 + len).segments.length, sections, len);
});
test("a flash cuts at the same moments as before, to the frame", () => {
  const p = planVideo(flashed());
  assert.equal(cameraAt(p, 5 - 4e-4).shown, p.segments[0].inserts[0], "a hair before the cut already belongs to the flash");
  assert.equal(cameraAt(p, 5 - 0.01).shown, p.segments[0]);
  assert.equal(cameraAt(p, 5.28 - 4e-4).segment, p.segments[1]);
  assert.equal(cameraAt(p, 5.28 - 0.01).shown, p.segments[0].inserts[0]);
  assert.ok(planMoves(p, 4.99, 5.02) && planMoves(p, 5.26, 5.29) && planMoves(p, 4.9, 5.4));
  assert.ok(!planMoves(p, 4.9, 5) && !planMoves(p, 5, 5.28) && !planMoves(p, 5.05, 5.08) && !planMoves(p, 5.28, 5.4));
  assert.deepEqual(cutMarks(p).map(m => [m.time, m.kind, m.segmentIndex]), [[5.28, "shot", 1]]);
  assert.deepEqual(summarizePlan(p), { shots: 2, speakerCuts: 0, layout: "follow", wholePictureScenes: 0 });
});
test("a flash after a speaker change joins the last turn only", () => {
  const a = two(20);
  a.shots.push({ id: 1, start: 20, end: 20.2 }, { id: 2, start: 20.2, end: 25 });
  a.tracks.push(track("F", 1, [20, 20.2], 1700), track("C", 2, [20.2, 25], 900));
  const p = plan(a, 25);
  assert.deepEqual(p.segments.map(s => [s.targets.join(), s.inserts?.length ?? 0]), [["A", 0], ["B", 0], ["A", 1], ["C", 0]]);
  assert.equal(summarizePlan(p).speakerCuts, 2);
});
test("a burst of flashes is one section, and each keeps its own framing", () => {
  const T = 13, xs = [1500, 300, 1000, 1700, 600], at = i => 5 + i * 0.2;
  const p = plan(video([[0, 5], ...xs.map((_, i) => [at(i), at(i + 1)]), [6, T]], [track("A", 0, [0, 5], 500), ...xs.map((x, i) => track("F" + i, i + 1, [at(i), at(i + 1)], x)), track("B", 6, [6, T], 900)], T), T);
  assert.deepEqual([p.segments.length, p.segments[0].own, p.segments[0].end, p.segments[0].inserts.length], [2, 5, 6, 5]);
  xs.forEach((x, i) => assert.ok(holds(p, at(i) + 0.1, x), `flash ${i + 1}`));
});
test("nobody in the last half second: the fade goes on as the scene was", () => {
  const T = 5.44, end = (...tracks) => plan(video([[0, 5], [5, T]], [track("A", 0, [0, 5], 500, [[0, 5]]), ...tracks], T), T), p = end();
  assert.deepEqual([spans(p), p.segments[0].own, p.segments[0].inserts], [[[0, T]], 5, undefined]);
  assert.deepEqual(picture(p, 5.3), picture(p, 4), "no bars appear while it fades");
  assert.equal(planMoves(p, 4.9, T), false);
  assert.deepEqual(summarizePlan(p), { shots: 1, speakerCuts: 0, layout: "follow", wholePictureScenes: 0 });
  // Someone there, or half a second of it, is still a scene to choose for.
  assert.equal(end(track("C", 1, [5, T], 1400)).segments.length, 2);
  assert.equal(plan(video([[0, 5], [5, 5.5]], [track("A", 0, [0, 5], 500)], 5.5), 5.5).segments.length, 2);
  // Only at the end of the video. The same shot in the middle stays a section.
  assert.equal(plan(flashed(0.44, null), 10.44).segments.length, 3);
});
test("a fade after a flash goes on as the flash was", () => {
  const T = 5.64, p = plan(video([[0, 5], [5, 5.2], [5.2, T]], [track("A", 0, [0, 5], 500), track("F", 1, [5, 5.2], 1500)], T), T);
  assert.deepEqual([p.segments.length, p.segments[0].inserts.length, p.segments[0].inserts[0].end], [1, 1, T]);
  assert.deepEqual(picture(p, 5.5), picture(p, 5.1));
});
test("a flash at the very end holds after the end", () => {
  const T = 5.28, p = plan(video([[0, 5], [5, T]], [track("A", 0, [0, 5], 500), track("F", 1, [5, T], 1500)], T), T);
  assert.equal(p.segments.length, 1);
  for (const t of [T - 1e-4, T, T + 0.02, 99]) assert.deepEqual(picture(p, t), picture(p, 5.1), t);
});
test("a section someone set to the whole picture stays whole through its flash", () => {
  const p = plan(flashed(), 10.28, { overrides: [{ from: 0, to: 5, layout: "fit" }] });
  assert.deepEqual([p.segments.length, p.segments[0].inserts], [2, undefined]);
  for (const t of [4.9, 5.1]) assert.equal(cameraAt(p, t).layout, "fit");
  assert.equal(planMoves(p, 4.9, 5.2), false);
  const all = plan(flashed(), 10.28, { mode: "fit" });
  assert.deepEqual([all.segments.length, all.segments[0].inserts], [2, undefined]);
});
test("a flash framed by itself gets its section back, and is never overruled", () => {
  const a = flashed(), own = { from: 5, to: 5.28, targetTrackId: "F", offsetX: 0.1 }, p = plan(a, 10.28, { overrides: [own] });
  assert.deepEqual(p.segments.map(s => !!s.edited), [false, true, false]);
  const both = plan(a, 10.28, { overrides: [{ from: 0, to: 5, layout: "fit" }, own] });
  assert.deepEqual(picture(both, 5.1), picture(p, 5.1));
  assert.equal(cameraAt(both, 4).layout, "fit");
});
test("a flash at the very start joins the section after it and keeps its own framing", () => {
  const opening = (len = 0.2) => video([[0, len], [len, 5]], [track("A", 0, [0, len], 500), track("B", 1, [len, 5], 1400)], 5);
  const a = opening(), p = plan(a, 5);
  assert.deepEqual([spans(p), p.segments[0].from, p.segments[0].targets], [[[0, 5]], 0.2, ["B"]]);
  assert.ok(holds(p, 0.1, 500) && holds(p, 0.3, 1400) && holds(p, 4.9, 1400));
  assert.equal(cameraAt(p, 0.1).segment, p.segments[0]);
  assert.ok(planMoves(p, 0.1, 0.3) && !planMoves(p, 0.02, 0.1));
  assert.deepEqual(spans(plan(opening(0.4), 5)), [[0, 0.4], [0.4, 5]]);
  // Set to the whole picture, the section shows it from the first frame.
  const whole = plan(a, 5, { overrides: [{ from: 0.2, to: 5, layout: "fit" }] });
  assert.deepEqual([spans(whole), whole.segments[0].inserts, cameraAt(whole, 0.1).layout], [[[0, 5]], undefined, "fit"]);
  // Framed by itself, the flash gets its section back.
  assert.equal(plan(a, 5, { overrides: [{ from: 0, to: 0.2, targetTrackId: "A", offsetX: 0.1 }] }).segments.length, 2);
  // Two flashes in a row, and one at each end.
  const two = plan(video([[0, 0.2], [0.2, 0.4], [0.4, 5], [5, 5.2]], [track("A", 0, [0, 0.2], 500), track("C", 1, [0.2, 0.4], 900), track("B", 2, [0.4, 5], 1400), track("D", 3, [5, 5.2], 300)], 5.2), 5.2);
  assert.deepEqual([spans(two), two.segments[0].from, two.segments[0].own, two.segments[0].inserts.length], [[[0, 5.2]], 0.4, 5, 3]);
  for (const [t, x] of [[0.1, 500], [0.3, 900], [2, 1400], [5.1, 300]]) assert.ok(holds(two, t, x), String(t));
});

// ---------- crowds ----------
const names = (a, t) => facesAt(a, t).map(f => f.trackId);
// Two people talk in front of twelve passers-by, each in view for 40% of the shot.
function street(T = 7, extra = []) {
  const passers = Array.from({ length: 12 }, (_, i) => track("P" + i, 0, [i * 0.6 * T / 11, i * 0.6 * T / 11 + 0.4 * T], 100 + i * 150, [], { size: 60 + i % 3 * 10, y: 300, person: false }));
  return video([[0, T]], [track("A", 0, [0, T], 800, [[0, T]]), track("B", 0, [0, T], 1150), ...passers, ...extra], T);
}
function changes(a, T) {
  const seen = [];
  for (let t = 0.1; t < T - 0.1; t += 0.1) { const now = names(a, t).join(); if (seen.at(-1) !== now) seen.push(now); }
  return seen;
}
test("a crowd lists the same main people from start to end", () => {
  const a = street();
  assert.ok(a.tracks.filter(({ frames }) => frames[0].t <= 3 && frames.at(-1).t >= 3).length >= 7, "seven or more are in view");
  assert.deepEqual(changes(a, 7), ["A,B"]);
  assert.deepEqual(facesAt(a, 3).map(f => [f.side, f.active]), [["left", true], ["right", false]]);
  assert.equal(planVideo(a).segments[0].targets.every(id => names(a, 3).includes(id)), true);
});
test("someone small who speaks in a crowd is listed, because the frame goes to them", () => {
  // The two who speak most would share a split. The third is only listed for having a turn.
  const T = 16, a = street(T, [track("S", 0, [0, T], 300, [[12.2, T]], { size: 40 })]), says = { A: [[0, 6]], B: [[6.2, 12]] };
  for (const { id, frames } of a.tracks) if (says[id]) for (const f of frames) f.asdScore = during(says[id], f.t) ? 0.92 : 0.06;
  assert.deepEqual(prepare(a).shots[0].pair, ["A", "B"]);
  assert.ok(planVideo(a).segments.some(s => s.targets.includes("S")));
  assert.deepEqual(changes(a, T), ["S,A,B"]);
});
test("a panel of eight equals is not thinned out", () => {
  const a = video([[0, 6]], Array.from({ length: 8 }, (_, i) => track("P" + i, 0, [0, 6], 150 + i * 230, [], { size: 90, w: 200 })), 6);
  assert.equal(facesAt(a, 3).length, 8);
});
test("one to four people are always all listed, however small or brief", () => {
  const all = [track("A", 0, [0, 10], 900, [], { size: 300 }), track("B", 0, [0, 10], 300, [], { size: 40 }), track("C", 0, [2, 2.4], 1500, [], { size: 30 }), track("D", 0, [1, 4], 1700, [], { size: 50 })];
  for (let n = 1; n <= 4; n++) {
    const a = video([[0, 10]], all.slice(0, n), 10);
    assert.equal(prepare(a).shots[0].crowd, null);
    assert.deepEqual(names(a, 2.2), ["B", "A", "C", "D"].filter(id => all.slice(0, n).some(t => t.id === id)));
  }
});
test("people who pass for a moment do not make a scene a crowd", () => {
  const a = video([[0, 20]], [track("A", 0, [0, 20], 560), track("B", 0, [0, 20], 1360), ...[1, 2, 3, 4].map(i => track("P" + i, 0, [8, 10], i * 400, [], { size: 40 }))], 20);
  assert.deepEqual([names(a, 5).length, names(a, 9).length, names(a, 15).length], [2, 6, 2]);
});

// ---------- long videos ----------
test("30 minutes with 300 shots: flashes and a fade join, and the rest stays put", () => {
  const shots = [], tracks = [];
  let at = 0;
  const shot = (len, ...people) => { const id = shots.length, end = Math.round((at + len) * 1000) / 1000; shots.push([at, end]); for (const [name, x, more] of people) tracks.push(track(name + id, id, [at, end], x, [[at, end]], { fps: 5, ...more })); at = end; };
  for (let i = 0; i < 180; i++) {
    shot(9.6, ["A", 500 + i % 5 * 200]);
    if (i % 3 === 0) shot(0.24, ["F", 1500, { fps: 12.5 }]);
    if (i % 3 === 1) shot(1.2);
  }
  shot(0.4);
  const T = at, a = video(shots, tracks, T), p = plan(a, T);
  assert.ok(T > 1790 && T < 1830 && shots.length === 301, `${T} s`);
  assert.deepEqual([p.segments.length, p.segments.filter(s => s.inserts).length], [240, 60]);
  assert.ok(p.segments.every(s => s.end - s.start >= K.FLASH), "nothing left that is too short to pick");
  assert.equal(new Set(p.segments.map(s => s.id)).size, p.segments.length);
  for (const [i, [start, end]] of shots.entries()) if (Math.abs(end - start - 0.24) < 1e-6) assert.deepEqual(cameraAt(p, start + 0.1).shown.targets, ["F" + i]);
  assert.equal(JSON.stringify(p), JSON.stringify(planVideo(structuredClone(a))), "the same bytes every time");
  const marks = cutMarks(p);
  assert.ok(marks.every((m, i) => m.segmentIndex === i + 1 && m.time === p.segments[i + 1].start));
  // One edit early on changes nothing later.
  const edited = planVideo(a, { overrides: [{ from: 0, to: p.segments[0].own, offsetX: 0.1 }] });
  assert.notDeepEqual(picture(edited, 1), picture(p, 1));
  assert.deepEqual(picture(edited, 9.7), picture(p, 9.7));
  assert.deepEqual(edited.segments.slice(1), p.segments.slice(1));
});

test("long listener reactions during one turn leave both handoffs intact", () => {
  const right = track("R", 0, [0, 40], 1360, [[0, 24], [32, 40]]);
  const left = track("L", 0, [0, 40], 560, [[3, 14], [16, 21], [24, 32]]);
  for (const f of right.frames) if (f.t < 24) f.asdScore = 0.99;
  for (const f of left.frames) if (f.t >= 16 && f.t < 21) f.asdScore = 0.98;
  const p = plan(video([[0, 40]], [right, left], 40), 40);
  assert.deepEqual(p.segments.map(s => s.targets), [["R"], ["L"], ["R"]]);
  assert.ok(Math.abs(p.segments[1].start - 24) < 0.3 && Math.abs(p.segments[2].start - 32) < 0.3);
});

// The reply starts after a pause. Both faces score highly, but the second
// person only pulls ahead in the last quarter second of usable face scores.
function closingReply(speech = [[0, 4], [5.08, 5.16], [5.32, 6]]) {
  const host = track("host", 0, [0, 6], 560, [[0, 6]], { fps: 25 });
  const guest = track("guest", 0, [0, 6], 1360, [[5.1, 6]], { fps: 25 });
  for (const f of host.frames) if (f.t > 5.55) f.asdScore = 0.78;
  return video([[0, 6]], [host, guest], 6, speech);
}

test("a brief closing reply keeps both faces through the end with one layout change", () => {
  const a = closingReply(), p = plan(a, 6);
  assert.deepEqual(p.segments.map(s => s.targets), [["host"], ["host", "guest"]]);
  assert.equal(p.segments[1].layout, "split");
  assert.ok(p.segments[1].start >= 4.92 && p.segments[1].start <= 5.08);
  assert.equal(summarizePlan(p).speakerCuts, 1);
  const blip = closingReply([[0, 4], [4.48, 4.52], [5.08, 5.16], [5.32, 6]]);
  for (const f of blip.tracks[1].frames) if (f.t > 4.3 && f.t < 4.9) f.asdScore = 0.7;
  assert.equal(plan(blip, 6).segments[1].start, p.segments[1].start);
  assert.deepEqual(layouts(plan(a, 6, { autoSplit: false })), ["single"]);
  assert.deepEqual(layouts(plan(a, 6, { overrides: [{ from: 4, to: 6, layout: "single", targetTrackId: "host" }] })), ["single"]);
});

test("a closing reply needs real voice activity through the last scored bin only", () => {
  // The last score is at 5.80 s. Its 5.82 s midpoint uses bin 181 of the 32 ms audio.
  const through = closingReply(), short = closingReply(), spike = closingReply();
  through.audio.vad.length = 182;
  short.audio.vad.length = 181;
  spike.audio.vad.length = 160; // only the first voiced bin of the reply
  assert.deepEqual(layouts(plan(through, 6)), ["single", "split"]);
  for (const a of [short, spike]) {
    assert.ok(a.audio.vad.at(-1) >= K.VAD_ON);
    assert.deepEqual(plan(a, 6).segments.map(s => s.targets), [["host"]]);
  }
});

test("a listener already leading during the pause does not earn a closing split", () => {
  const a = closingReply([[0, 4.4], [5, 6]]);
  for (const f of a.tracks[0].frames) f.asdScore = f.t < 5.4 ? 0.93 : 0.82;
  for (const f of a.tracks[1].frames) if (f.t >= 4.6) f.asdScore = 0.96;
  assert.deepEqual(plan(a, 6).segments.map(s => s.targets), [["host"]]);
});

test("a host voice match from resumption vetoes a closing split even if it ends early", () => {
  const a = closingReply(), before = closingReply();
  a.audio.speakerSegments = [{ start: 5.08, end: 5.4, trackIds: ["host"] }];
  before.audio.speakerSegments = [{ start: 0, end: 5.08, trackIds: ["host"] }];
  assert.deepEqual(layouts(plan(before, 6)), ["single", "split"]);
  assert.deepEqual(plan(a, 6).segments.map(s => s.targets), [["host"]]);
});

test("silent reactions, continuous speech, a tie or a fleeting lead keep the host alone", () => {
  const tied = closingReply(), flicker = closingReply();
  for (const f of tied.tracks[0].frames) f.asdScore = 0.92;
  for (const f of flicker.tracks[0].frames) if (f.t < 5.8) f.asdScore = 0.96;
  for (const a of [closingReply([[0, 4]]), closingReply([[0, 6]]), closingReply([[0, 3], [4.48, 4.52], [5.08, 6]]), closingReply([[0, 4], [5.44, 5.52]]), tied, flicker]) {
    assert.deepEqual(plan(a, 6).segments.map(s => s.targets), [["host"]]);
  }
});

test("a matching host voice, a missing face or another shot rules out a closing split", () => {
  const voice = closingReply(), missing = closingReply(), cut = closingReply();
  voice.audio.speakerSegments = [{ start: 5, end: 6, trackIds: ["host"] }];
  missing.tracks[1].frames = missing.tracks[1].frames.filter(f => f.t < 5.6);
  cut.shots.push({ id: 1, start: 6, end: 8 });
  for (const a of [voice, missing, cut]) {
    const p = plan(a, a.shots.at(-1).end);
    assert.equal(p.segments[0].end, 6);
    assert.deepEqual(p.segments[0].targets, ["host"]);
  }
});

test("overlap inside a turn survives when the second speaker clearly leads", () => {
  const n = sec(10), E = [new Float64Array(n).fill(0.89), new Float64Array(n).fill(0.99, sec(3), sec(6))];
  assert.equal(banter([{ from: 0, to: n, track: 0 }], E, n)[0]?.why, "crosstalk");
});

test("a seated close-up stays vertical and keeps both cheeks through a lean", () => {
  for (const [size, travel] of [[540, 58], [460, 130]]) {
    const person = track("A", 0, [0, 27], t => 960 + travel * Math.sin(t * 1.6), [], { size, fps: 25 });
    const p = plan(video([[0, 27]], [person], 27), 27);
    assert.deepEqual(layouts(p), ["single"]);
    for (const { t, faceBox } of person.frames) {
      const { x, w } = cameraAt(p, t).views[0].src;
      assert.ok(x <= faceBox.x && x + w >= faceBox.x + faceBox.w, "face clipped at " + t);
    }
  }
});

// ---------- differential & corner-case regressions ----------
const refMedian = a => { const s = Float64Array.from(a).sort(), n = s.length; return n ? (s[(n - 1) >> 1] + s[n >> 1]) / 2 : NaN; };
const refMedianFilter = (x, n) => {
  const r = n >> 1, N = x.length, out = new Float64Array(N), w = [];
  const find = v => { let a = 0, b = w.length; while (a < b) { const m = (a + b) >> 1; if (w[m] < v) a = m + 1; else b = m; } return a; };
  for (let i = 0, a = 0, b = -1; i < N; i++) {
    const q = Math.max(2, Math.min(r, i, N - 1 - i)), to = Math.min(N - 1, i + q), from = Math.max(0, i - q);
    while (b < to) { const v = x[++b]; w.splice(find(v), 0, v); }
    while (a < from) w.splice(find(x[a++]), 1);
    out[i] = (w[(w.length - 1) >> 1] + w[w.length >> 1]) / 2;
  }
  return out;
};
const refSmoothScore = raw => {
  const n = raw.length, mid = new Float64Array(n), out = new Float64Array(n), g = K.GAUSS, r = g.length >> 1, m = K.MEDIAN_N >> 1;
  for (let i = 0; i < n; i++) {
    if (raw[i] !== raw[i]) { mid[i] = NaN; continue; }
    const w = [];
    for (let j = Math.max(0, i - m); j <= Math.min(n - 1, i + m); j++) if (raw[j] === raw[j]) w.push(raw[j]);
    mid[i] = refMedian(w);
  }
  for (let i = 0; i < n; i++) {
    if (mid[i] !== mid[i]) { out[i] = NaN; continue; }
    let s = 0, w = 0;
    for (let j = -r; j <= r; j++) { const v = mid[i + j]; if (v === v) { s += v * g[j + r]; w += g[j + r]; } }
    out[i] = s / w;
  }
  return out;
};
const sameFloatArr = (a, b) => a.length === b.length && Array.from(a).every((v, i) => Object.is(v, b[i]));

test("median matches sorted middle on large, plateau, NaN, undefined, -0/+0, iterables, and killer inputs", () => {
  assert.ok(Number.isNaN(median([])));
  const negEven = new Float64Array(34); for (let i = 0; i < 16; i++) negEven[i] = 0; for (let i = 16; i < 34; i++) negEven[i] = -0;
  const negOdd = new Float64Array(35); for (let i = 0; i < 18; i++) negOdd[i] = -0; for (let i = 18; i < 35; i++) negOdd[i] = 0; negOdd[17] = 0; negOdd[18] = -0;
  const killer = new Float64Array(4096);
  {
    const idx = Int32Array.from({ length: 4096 }, (_, i) => i), vals = new Float64Array(4096).fill(-1);
    let next = 0, lo = 0, hi = 4095, k = 2048;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (vals[idx[lo]] < 0) vals[idx[lo]] = next++;
      if (vals[idx[m]] < 0) vals[idx[m]] = next++;
      const get = p => vals[idx[p]] < 0 ? 1e18 + idx[p] : vals[idx[p]];
      let piv = get(m); const a = get(lo), c = get(hi);
      if (a < piv) { if (piv > c) piv = a < c ? c : a; } else if (piv < c) piv = a < c ? a : c;
      let i = lo, j = hi;
      while (i <= j) { while (get(i) < piv) i++; while (get(j) > piv) j--; if (i <= j) { const t = idx[i]; idx[i] = idx[j]; idx[j] = t; i++; j--; } }
      if (j < k) lo = i; if (k < i) hi = j;
    }
    for (let i = 0; i < 4096; i++) killer[i] = vals[i] < 0 ? next++ : vals[i];
  }
  for (const arr of [
    Float64Array.from({ length: 99 }, (_, i) => (i * 37) % 19 - 9),
    Float64Array.from({ length: 100 }, (_, i) => i < 60 ? 2 : i),
    Float64Array.from({ length: 64 }, (_, i) => i === 10 ? NaN : i),
    Array.from({ length: 33 }, (_, i) => i === 0 ? undefined : i),
    Array.from({ length: 33 }, (_, i) => i === 16 ? undefined : i),
    new Float64Array(33).fill(Number.MAX_VALUE),
    negEven, negOdd, killer, new Set([9, 1, 5, 3]),
  ]) assert.ok(Object.is(median(arr), refMedian(arr)));
  assert.ok(Object.is(median((function* () { yield 9; yield 1; yield 5; })()), 5));
});

test("medianFilter and smoothScore preserve exact parity on NaN, undefined, -0, constants, and huge window n", () => {
  for (const [arr, w] of [
    [new Float64Array([1, 2, 3, 4, 5]), 10_000_000],
    [new Float64Array(40).fill(Number.MAX_VALUE), 23],
    [new Float64Array([6, 3, NaN, NaN, 5, NaN, 4, NaN, NaN, 9, NaN, 3, 1, 3, 6]), 7],
    [[1, 2, undefined, 3, 4, 5, 6, 7, 8, 9], 5],
    [new Float64Array([-0, 0, -0, 0, -0, 0, -0, 0]), 5],
    [Float64Array.from({ length: 60 }, (_, i) => Math.sin(i * 0.2)), 23],
  ]) assert.ok(sameFloatArr(medianFilter(arr, w), refMedianFilter(arr, w)));
  for (const raw of [
    [0.5, 0.5, 0.5, 0.5, 0.5, undefined, 0.1, 0.9, 0.5, 0.5, 0.5, 0.5, 0.5],
    new Float64Array([0, -0, 0, -0, -0, 0, -0, 0, -0, -0, 0]),
    Float64Array.from({ length: 40 }, (_, i) => i % 7 === 0 ? NaN : (i % 5) / 5),
  ]) assert.ok(sameFloatArr(smoothScore(raw), refSmoothScore(raw)));
});

test("findHolds, joinLeans, and iterative RDP handle long plateaus, repeated leans, and deep convex curves", () => {
  const n = 2500, x = new Float64Array(n);
  for (let i = 0; i < n; i++) x[i] = i < 1200 ? 0.5 : i < 1220 ? 0.5 + (i - 1200) / 20 : 1.5;
  const holds = findHolds(x, K.DZ_X);
  assert.equal(holds.length, 2);
  assert.ok(holds[0].a === 0 && holds[0].b >= 1200 && Math.abs(holds[0].at - 0.5) <= K.DZ_X);
  assert.ok(holds[1].a <= 1220 && holds[1].b === n && Math.abs(holds[1].at - 1.5) <= K.DZ_X);
  // Repeated leans across 600 samples merge into a single hold via incremental joinLeans.
  const leans = Float64Array.from({ length: 600 }, (_, i) => (i % 40) < 25 ? 0.5 : 0.78);
  assert.equal(rough(leans, K.DZ_X).moves, 0);
  // Deep asymmetric RDP curve does not overflow the JS call stack.
  const deep = Float64Array.from({ length: 15000 }, (_, i) => i === 14999 ? 0 : (i % 2 === 0 ? 1 : -1) * (15000 - i) * 0.2);
  assert.equal(rough(deep, K.DZ_X).q.length, 15000);
});

test("slopeLimit and solveAxis propagate NaN and -0 identically across lock, auto-lock, and pan paths", () => {
  assert.ok(sameFloatArr(slopeLimit(new Float64Array([0, 0, NaN, 1, 1]), 0.35), new Float64Array(5).fill(NaN)));
  const slz = slopeLimit(new Float64Array([-0, 0]), 0);
  assert.ok(Object.is(slz[0], 0) && Object.is(slz[1], 0));
  // lockAt with NaN followed by finite samples must not erase NaN
  assert.ok(Number.isNaN(solveAxis(new Float64Array([1, NaN, 1, 1, 1]), { lockAt: 1 }).worst));
  // auto-lock with NaN
  const autoNan = new Float64Array(30).fill(0.5); autoNan[15] = NaN;
  assert.ok(Number.isNaN(solveAxis(autoNan).worst));
  // panning paths with NaN in calm (both Klen <= 8 and Klen > 8 prefix paths)
  for (const arr of [
    Float64Array.from({ length: 58 }, (_, i) => i < 3 ? 0.1 : i < 18 ? NaN : 0.9),
    Float64Array.from({ length: 58 }, (_, i) => i < 4 ? NaN : i < 31 ? 0.1 : 0.9),
    Float64Array.from({ length: 100 }, (_, i) => i < 4 ? NaN : i < 52 ? 0.1 : 0.9),
  ]) assert.ok(Number.isNaN(solveAxis(arr).worst));
  // prefix-filtered worstPath matches exact pathAt sweep bit-for-bit on a long panning walk
  const walkX = Float64Array.from({ length: 1200 }, (_, i) => 0.5 + 0.45 * Math.sin(i * 0.04 * 0.6));
  const res = solveAxis(walkX, { half: 0.1, t0: 12.5 });
  const calm = medianFilter(walkX, K.STILL_N);
  let exactWorst = 0;
  for (let i = 0; i < calm.length; i++) exactWorst = Math.max(exactWorst, Math.abs(calm[i] - pathAt(res.knots, 12.5 + i * K.DT)));
  assert.ok(Object.is(res.worst, exactWorst));
});

test("banter handles overlapping turns and exact offGap boundaries; resolveTurns handles continuous high-floor speech", () => {
  const n = 250, E = [new Float64Array(n).fill(0.95), new Float64Array(n).fill(0.90)];
  for (let k = 0; k < 40; k++) E[1][k] = 0.1;
  for (let k = 120; k < n; k++) E[1][k] = 0.1;
  assert.deepEqual(banter([{ from: 0, to: 250, track: 0 }, { from: 20, to: 30, track: 1 }], E, n), []);
  // Gap of exactly offGap (8) false samples stays one crosstalk run; gap of offGap + 1 (9) splits it.
  const mkGap = gap => {
    const e = [new Float64Array(200).fill(0.95), new Float64Array(200).fill(0.95)];
    e[1].fill(0.1, 40, 40 + gap);
    return banter([{ from: 0, to: 200, track: 0 }], e, 200).length;
  };
  assert.deepEqual([mkGap(8), mkGap(9)], [1, 1]); // merged if split exit bridges, check raw short gap below
  const eSplit = [new Float64Array(100).fill(0.95), new Float64Array(100).fill(0.1)];
  eSplit[1].fill(0.95, 10, 30); eSplit[1].fill(0.95, 38, 58); // 8 false samples -> one 1.92s run -> crosstalk!
  assert.equal(banter([{ from: 0, to: 100, track: 0 }], eSplit, 100).length, 1);
  eSplit[1].fill(0.1, 30, 39); // 9 false samples -> two 0.8s runs (< 1.5s) -> no crosstalk!
  assert.equal(banter([{ from: 0, to: 100, track: 0 }], eSplit, 100).length, 0);
  // High-floor alternating speakers stay >= K.OFF throughout (exercises endCache in resolveTurns).
  const nh = 1000, sh = [0, 1].map(s => Float64Array.from({ length: nh }, (_, k) => Math.floor(k / 50) % 2 === s ? 0.92 : 0.45));
  const tr = resolveTurns({ S: sh, vad: new Float64Array(nh).fill(0.9), body: [new Uint8Array(nh).fill(1), new Uint8Array(nh).fill(1)], voice: [null, null], rank: [0, 1], n: nh });
  assert.ok(tr.length >= 15);
});

test("prepare and planVideo preserve NaN, hop, null/NaN/dup shot ids, dup track ids, and speakerSegments boundaries", () => {
  const a = video([[0, 8], [8, 16]], [
    track("B1", 1, [8, 16], 1360, [[11.5, 16]]),
    track("A0", 0, [0, 8], 560, [[0, 4]]),
    track("B0", 0, [0, 8], 1360, [[4.2, 8]]),
    track("A1", 1, [8, 16], 560, [[8, 11.2]]),
  ], 16);
  for (const f of a.tracks[1].frames) if (f.t >= 2 && f.t < 4) f.faceBox = null;
  a.audio.speakerSegments = [
    { start: 0, end: 4, trackIds: ["A0"] }, { start: 4.2, end: 8, trackIds: ["B0"] },
    { start: 6, end: 2, trackIds: ["B0"] }, { start: NaN, end: 5, trackIds: ["A0"] },
    { start: -5, end: -1, trackIds: ["A0"] }, { start: 20, end: 25, trackIds: ["B1"] },
    { start: 0, end: 16, trackIds: ["ghost"] }, { start: 8, end: 11.2, trackIds: ["A1"] }, { start: 11.5, end: 16, trackIds: ["B1"] },
  ];
  assert.deepEqual(plan(a, 16).segments.map(s => s.targets), [["A0"], ["B0"], ["A1"], ["B1"]]);
  const b = structuredClone(a), c = structuredClone(a);
  b.audio.speakerSegments = []; delete c.audio.speakerSegments;
  assert.equal(JSON.stringify(planVideo(b)), JSON.stringify(planVideo(c)));
  // f.t = NaN is dropped; cleanFrom = NaN drops all frames.
  const nanT = video([[0, 4]], [track("P", 0, [0, 4], 1400, [[0, 4]])], 4);
  nanT.tracks[0].frames.unshift({ t: NaN, faceBox: box(100, 400, 170), eyes: null, personBox: null, asdScore: 0.9 });
  assert.equal(planVideo(nanT).segments[0].layout, "single");
  const nanClean = structuredClone(nanT); nanClean.shots[0].cleanFrom = NaN;
  assert.equal(planVideo(nanClean).segments[0].layout, "fit");
  // Missing/NaN audio.hop yields 0 VAD (no-speech), never rawVad[last].
  const badHop = two(6); badHop.audio = { vad: [0, 0, 1] };
  assert.equal(planVideo(badHop).segments[0].why, "no-speech");
  // shot.id = null still receives speakerSegments; shot.id = NaN matches no track (===).
  const nullShot = {
    width: 1920, height: 1080, shots: [{ id: null, start: 0, end: 8 }],
    tracks: [
      { id: "A", shot: null, kind: "person", score: 1, frames: Array.from({ length: 40 }, (_, i) => ({ t: i * 0.2, faceBox: i >= 10 && i < 30 ? null : box(400, 400, 200), personBox: { x: 250, y: 150, w: 300, h: 600 }, asdScore: 0.45 })) },
      { id: "A", shot: null, kind: "person", score: 1, frames: Array.from({ length: 40 }, (_, i) => ({ t: i * 0.2, faceBox: box(1500, 400, 140), personBox: { x: 1350, y: 150, w: 300, h: 600 }, asdScore: 0.05 })) },
      { id: "B", shot: null, kind: "person", score: 1, frames: Array.from({ length: 40 }, (_, i) => ({ t: i * 0.2, faceBox: box(960, 400, 140), personBox: { x: 900, y: 150, w: 300, h: 600 }, asdScore: i >= 10 && i < 30 ? 0.7 : 0.05 })) },
    ],
    audio: { hop: 0.04, vad: new Float32Array(200).fill(0.9), speakerSegments: [{ start: 0, end: 6, trackIds: ["A"] }] },
  };
  assert.deepEqual(planVideo(nullShot).segments.map(s => s.targets), [["A"]]);
  const nanShot = { width: 1920, height: 1080, shots: [{ id: NaN, start: 0, end: 4 }], tracks: [track("P", NaN, [0, 4], 900)], audio: { hop: 0.04, vad: new Float32Array(100).fill(0.9) } };
  assert.equal(planVideo(nanShot).segments[0].layout, "fit");
});

test("a zoomed crop uses the default eye line when omitted and preserves missing geometry", () => {
  const shot = prepare(video([[0, 4]], [track("A", 0, [0, 4], 500)], 4)).shots[0];
  const solve = (line, zoom = 1.5) => shot.solve(["A"], { w: 1080, h: 1920 }, zoom, line, 0, 10);
  assert.deepEqual(solve(undefined), solve(K.EYE));
  assert.ok(solve(NaN, 1).Y.every(Number.isNaN));
});

test("non-finite path samples preserve the integration window and pan classification", () => {
  assert.equal(pathAt([[0, 1], [1, 2]], NaN), 0);
  const x = new Float64Array(60).fill(Infinity, 0, 20);
  assert.deepEqual(solveAxis(x), {
    knots: [[0, NaN], [59 * K.DT, NaN]], kind: "pan", gear: 4, worst: NaN, lost: true,
  });
  const src = { x: 0, y: 0, w: NaN, h: 90 };
  const plan = { source: { width: 160, height: 90 }, out: { w: 90, h: 160 }, segments: [{ start: 0, views: [{ src }] }] };
  assert.ok(Number.isNaN(cameraAt(plan, 0).views[0].src.w));
});

test("missing scores, signed zero and iterable slope inputs preserve the original values", () => {
  const turns = resolveTurns({ S: [[-0, undefined]], vad: [1, 1], body: [[0, 0]], rank: [0], n: 2 });
  // Typed arrays compare their raw bytes, and Node 26 stores a NaN with other bits. Plain arrays compare the
  // values with Object.is, which still tells -0 from 0 and NaN from a number.
  assert.ok(turns[0].E[0] instanceof Float64Array);
  assert.deepEqual(Array.from(turns[0].E[0]), [0, NaN]);
  assert.deepEqual(slopeLimit(new Set([0, 10]), 1), new Float64Array([0, 10]));
  assert.deepEqual(solveAxis([NaN, NaN, 2, 1, 1, NaN, NaN]).knots, [[0, NaN], [0.24, NaN]]);
});

test("voice matches follow reused track IDs through shuffled tracks, duplicate shots and full-length segments", () => {
  const spans = Array.from({ length: 8 }, (_, i) => [2 * i, 2 * i + 2]);
  const tracks = spans.flatMap(([a, b], i) => ["A", "B"].map((id, j) => {
    const p = track(id, i, [a, b], j ? 1360 : 560, [], { size: j ? 150 : 180 });
    for (const f of p.frames) f.asdScore = 0.42;
    return p;
  })).reverse();
  const input = video(spans, tracks, 16);
  const targets = a => prepare(a).shots.map(s => s.turns[0].targets[0]);
  input.audio.speakerSegments = spans.map(([start, end], i) => ({ start, end, trackIds: [i % 2 ? "B" : "A"] }));
  assert.deepEqual(targets(input), ["A", "B", "A", "B", "A", "B", "A", "B"]);
  const dense = structuredClone(input);
  dense.audio.speakerSegments = spans.map(() => ({ start: 0, end: 16, trackIds: ["B"] }));
  assert.deepEqual(targets(dense), Array(8).fill("B"));
  const duplicate = structuredClone(input);
  duplicate.shots[7].id = 0;
  for (const t of duplicate.tracks) if (t.shot === 7) t.shot = 0;
  assert.deepEqual(targets(duplicate), targets(input));
});
