// Reframe Video's camera: who is on screen, where the crop sits and how it moves.
// Made-up tracks, scores and sound only, so this says nothing about real footage.
import test from "node:test";
import assert from "node:assert/strict";
import {
  K, ROUND, smoothScore, resolveTurns, banter, solveAxis, pathAt, cropSize, zoomFor, topFor, splitZoom, slopeLimit,
  prepare, planVideo, cameraAt, planMoves, facesAt, cutMarks, summarizePlan,
} from "../src/tools/reframe-video/planner.js";

const dt = K.DT, sec = s => Math.round(s / dt);
let seed = 7;
test.beforeEach(() => { seed = 7; }); // the same noise for a test alone as after the others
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
test("1.8 s of talking over each other makes a split of at least 2.5 s, in at least 85% of noisy takes", () => {
  const splits = Array.from({ length: 500 }, () => talk(12, [[[0, 6.8]], [[5, 12]]]).splits).filter(list => list.length);
  assert.ok(splits.length >= 425, `${splits.length} of 500`);
  for (const [split, ...others] of splits) {
    assert.deepEqual([split.why, others], ["crosstalk", []]);
    assert.ok((split.to - split.from) * dt >= K.T_SPLIT_MIN - 1e-9);
  }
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
      if (last?.segment === c.segment) assert.ok(Math.abs(src.x - last.views[i].src.x) <= K.V * 4 / 30 * src.w + 1e-6, "jump inside a part");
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
for (const [name, width, height, layout] of [["21:9", 2560, 1080, "single"], ["4:3", 1440, 1080, "single"], ["1:1", 1080, 1080, "single"], ["9:16", 1080, 1920, "whole"], ["9:20", 1080, 2400, "single"]])
  test(`a ${name} source`, () => {
    assert.deepEqual(layouts(plan({ ...video([[0, 5]], [track("A", 0, [0, 5], width * 0.6, [[0, 5]])], 5), width, height }, 5)), [layout]);
  });
test("a one-frame shot gets its own part", () => { assert.equal(plan(video([[0, 0.04], [0.04, 3]], [track("A", 1, [0.04, 3], 700, [[0, 3]])], 3), 3).segments.length, 2); });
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
  assert.equal(plan({ ...a, hasAudio: true, speakerChecked: false }, 20).segments[0].why, "not-heard");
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
  const src = t => cameraAt(p, t).views[0].src;
  for (const [outside, edge] of [[-1, 0], [99, 12]]) for (const key of ["x", "y", "w", "h"])
    assert.ok(Math.abs(src(outside)[key] - src(edge)[key]) < 1e-6, `${key} at ${outside} s`);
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
