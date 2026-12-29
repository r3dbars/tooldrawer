// Reframe Video's corrections: pick a face, change a layout, nudge, undo.
// Made-up tracks and sound only.
import test from "node:test";
import assert from "node:assert/strict";
import { K, planVideo, cameraAt, cutMarks } from "../src/tools/reframe-video/planner.js";
import { createEdits, paint, START } from "../src/tools/reframe-video/edits.js";
import { buildScenes, describeScenes, planForAgent, resolveOverrides } from "../src/tools/reframe-video/agent-plan.js";

let seed = 11;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const during = (spans, t) => spans.some(([a, b]) => t >= a && t < b);
function track(id, shot, [from, to], x, says = []) {
  const frames = [], y = 400, s = 170;
  for (let t = from; t < to - 1e-9; t += 0.08) {
    const cx = (typeof x === "function" ? x(t) : x) + (rnd() - 0.5) * 6;
    frames.push({ t, faceBox: { x: cx - s / 2, y: y - s * 0.6, w: s, h: s * 1.25 }, eyes: null, personBox: { x: cx - 250, y: y - 120, w: 500, h: 800 }, asdScore: during(says, t) ? 0.92 : 0.06 });
  }
  return { id, shot, kind: "person", score: 0.9, frames };
}
const video = (shots, tracks, T) => ({
  width: 1920, height: 1080, tracks, shots: shots.map(([start, end], id) => ({ id, start, end })),
  audio: { hop: 0.032, vad: Array.from({ length: Math.ceil(T / 0.032) }, () => 0.95) },
});
// A speaks, then B, then A again. A third person appears only in the next shot.
const two = () => video([[0, 20]], [track("A", 0, [0, 20], 560, [[0, 6], [13, 20]]), track("B", 0, [0, 20], 1360, [[6.2, 12.8]])], 20);
const scenes = () => video([[0, 20], [20, 25]], [...two().tracks, track("C", 1, [20, 25], 900, [[20, 25]])], 25);
const ed = saved => createEdits(two(), saved);
const text = e => JSON.stringify(e.segments);
const left = (e, t, panel = 0) => cameraAt(e.plan, t).views[panel].src.x;
const targets = e => e.segments.map(s => s.targets.join("+"));
function sound(e, T = 20) {
  assert.equal(e.segments[0].start, 0);
  assert.equal(e.segments.at(-1).end, T);
  e.segments.forEach((s, i) => { if (i) assert.equal(s.start, e.segments[i - 1].end); });
  for (let t = 0; t < T; t += 0.1) for (const { src } of cameraAt(e.plan, t).views)
    assert.ok(src.x >= 0 && src.y >= 0 && src.x + src.w <= 1920 + 1e-6 && src.y + src.h <= 1080 + 1e-6);
}

test("pick a face, undo, redo, reset, undo the reset", () => {
  const e = ed(), before = text(e);
  assert.ok(e.pickFace(2, "B"));
  assert.deepEqual(e.at(2).targets, ["B"]);
  assert.equal(e.segments.length, 2, "it joins the part beside it that already shows B");
  const after = text(e);
  assert.ok(e.undo());
  assert.equal(text(e), before);
  assert.ok(e.redo());
  assert.equal(text(e), after);
  assert.ok(e.reset());
  assert.equal(text(e), before);
  assert.equal(e.changed, false);
  assert.ok(e.undo());
  assert.equal(text(e), after);
});
test("picking who is already framed does nothing", () => {
  const e = ed();
  assert.equal(e.pickFace(2, "A"), false);
  assert.equal(e.canUndo, false);
});
test("picking someone who is not in this scene does nothing", () => {
  const e = createEdits(scenes());
  assert.equal(e.pickFace(2, "C"), false);
  assert.equal(e.pickFace(2, "nobody"), false);
  assert.equal(e.changed, false);
});
test("a face pick changes only its own part", () => {
  const e = createEdits(scenes()), next = JSON.stringify(e.at(22));
  e.setMode("split");
  assert.ok(e.pickFace(2, "B"));
  assert.deepEqual(targets(e), ["B", "C"]);
  assert.equal(e.state.mode, "split");
  e.setMode("auto");
  assert.equal(JSON.stringify(e.at(22)), next);
});
test("a drag is one step, stops at the edge and answers at once on the way back", () => {
  const e = ed(), x0 = left(e, 2);
  assert.ok(e.startDrag(2));
  for (let i = 1; i <= 40; i++) e.drag(i * 0.1);
  assert.ok(Math.abs(left(e, 2)) < 0.1);
  e.endDrag();
  sound(e);
  assert.ok(e.startDrag(2));
  e.drag(-0.1);
  assert.ok(left(e, 2) > 50, "no dead travel after the edge");
  e.cancelDrag();
  assert.ok(Math.abs(left(e, 2)) < 0.1);
  e.undo();
  assert.equal(left(e, 2), x0);
  assert.equal(e.canUndo, false);
});
test("dragging out and back shows the start again and leaves no step", () => {
  const e = ed(), before = text(e);
  e.startDrag(2);
  assert.ok(e.drag(0.2));
  assert.notEqual(text(e), before);
  assert.ok(e.drag(0));
  assert.equal(text(e), before);
  e.endDrag();
  assert.deepEqual([e.canUndo, e.changed, e.drag(0.3)], [false, false, false]);
});
test("a new edit after undo clears redo, and a cancelled drag does not", () => {
  const e = ed();
  e.pickFace(2, "B");
  e.undo();
  e.startDrag(2); e.drag(0.2); e.cancelDrag();
  assert.equal(e.canRedo, true);
  e.startDrag(2); e.drag(0.2); e.endDrag();
  assert.equal(e.canRedo, false);
});
test("a nudge is one step, adds up, and 0 returns to automatic", () => {
  const e = ed(), x0 = left(e, 2), w = cameraAt(e.plan, 2).views[0].src.w;
  assert.ok(e.nudge(2, 0.1));
  assert.ok(Math.abs(left(e, 2) - x0 - 0.1 * w) < 0.1, "right is positive");
  assert.ok(e.nudge(2, 0.1));
  assert.ok(Math.abs(left(e, 2) - x0 - 0.2 * w) < 0.1);
  assert.ok(e.nudge(2, 0));
  assert.equal(left(e, 2), x0);
  assert.equal(e.changed, false);
  assert.equal(e.nudge(2, 0), false);
  e.undo();
  assert.ok(Math.abs(left(e, 2) - x0 - 0.2 * w) < 0.1);
  e.undo(); e.undo();
  assert.deepEqual([left(e, 2), e.canUndo], [x0, false]);
});
test("a nudge there and back is automatic again, without rounding dust", () => {
  const e = ed();
  for (const d of [0.1, 0.1, 0.1, -0.1, -0.1, -0.1]) assert.ok(e.nudge(2, d));
  assert.equal(e.changed, false);
});
test("a nudge stops at the edge and then changes nothing", () => {
  const e = ed();
  let steps = 0;
  while (e.nudge(2, -0.1)) assert.ok(++steps < 30);
  assert.ok(Math.abs(left(e, 2)) < 0.1);
  sound(e);
});
test("a nudge carries on after two parts have joined", () => {
  const e = ed();
  e.nudge(2, 0.2);
  e.setLayout(8, "fit");
  e.nudge(15, 0.2);
  e.pickFace(8, "A");
  e.nudge(8, 0.2); // now one part made of three overrides
  assert.equal(e.segments.length, 1);
  const x = left(e, 2), w = cameraAt(e.plan, 2).views[0].src.w;
  assert.ok(e.nudge(18, 0.1));
  assert.ok(Math.abs(left(e, 2) - x - 0.1 * w) < 0.1);
});
test("the whole picture has nothing to nudge or drag", () => {
  const e = ed();
  e.setMode("fit");
  assert.deepEqual([e.nudge(2, 0.1), e.startDrag(2), e.drag(0.1), e.nudge(2, 0.1, 1)], [false, false, false, false]);
});
test("hand-made parts survive a mode change", () => {
  const e = ed();
  e.pickFace(8, "A");
  e.setMode("fit");
  assert.equal(e.at(8).layout, "single");
  assert.equal(e.at(1).layout, "fit");
  e.setLayout(8, "auto");
  assert.deepEqual(e.segments.map(s => s.layout), ["fit"]);
});
test("a nudge survives a mode change and back", () => {
  const e = ed();
  e.nudge(8, 0.1);
  const before = text(e);
  e.setMode("fit");
  e.setMode("auto");
  assert.equal(text(e), before);
});
test("following again in one scene brings back every speaker turn", () => {
  const e = createEdits(scenes()), turns = targets(e).slice(0, 3);
  e.setMode("fit");
  assert.ok(e.setLayout(2, "follow"));
  assert.deepEqual(targets(e), [...turns, ""]);
  assert.equal(e.at(22).layout, "fit");
  assert.ok(e.segments.slice(0, 3).every(s => s.layout === "single" && s.edited));
});
test("the wide layout for one part leaves the others alone", () => {
  const e = ed();
  assert.ok(e.setLayout(8, "fit"));
  assert.deepEqual(e.segments.map(s => s.layout), ["single", "fit", "single"]);
  assert.deepEqual(cutMarks(e.plan).map(m => m.edited), [true, false]);
  assert.ok(e.setLayout(8, "split"));
  assert.deepEqual(e.at(8).targets, ["A", "B"]);
});
test("a split panel moves on its own", () => {
  const e = ed();
  e.setMode("split");
  const a = [left(e, 2), left(e, 2, 1)];
  e.startDrag(2, 1); e.drag(0.1); e.endDrag();
  assert.equal(left(e, 2), a[0]);
  assert.ok(left(e, 2, 1) < a[1]);
  assert.ok(e.nudge(2, 0.2));
  assert.ok(left(e, 2) > a[0] && left(e, 2, 1) < a[1]);
});
test("one part never moves another", () => {
  const e = ed(), rest = () => e.segments.filter(s => s.start > 6.5).map(s => JSON.stringify(s)), before = rest();
  e.startDrag(2); e.drag(0.1); e.endDrag();
  assert.deepEqual(rest(), before);
});
test("automatic split can be turned off for the whole video", () => {
  const e = createEdits(video([[0, 16]], [track("B", 0, [0, 16], 1360, [[0, 8]]), track("A", 0, [0, 16], 560, [[5, 16]])], 16));
  assert.ok(e.segments.some(s => s.layout === "split"));
  assert.ok(e.setAutoSplit(false));
  assert.ok(e.segments.every(s => s.layout === "single"));
  assert.equal(e.setAutoSplit(false), false);
});
test("an unknown layout is refused", () => {
  const e = ed();
  assert.throws(() => e.setMode("single"), RangeError);
  assert.throws(() => e.applyAll("single"), RangeError);
  assert.throws(() => e.setLayout(2, "whole"), RangeError);
  assert.equal(e.changed, false);
});
test("applyAll sets one layout across all sections, clears overrides, and undoes in one step", () => {
  const e = createEdits(scenes());
  assert.ok(e.pickFace(2, "B"));
  assert.ok(e.nudge(2, 0.1));
  assert.ok(e.setLayout(22, "fit"));
  const before = text(e), beforeState = e.state;
  assert.ok(beforeState.overrides.length > 0);

  // Applying split clears overrides so every eligible section uses split cleanly.
  assert.ok(e.applyAll("split"));
  assert.equal(e.state.mode, "split");
  assert.deepEqual(e.state.overrides, []);
  assert.equal(e.at(2).layout, "split");
  assert.equal(e.at(22).layout, "single");
  // Already matched with no overrides is a no-op.
  assert.equal(e.applyAll("split"), false);

  // Single undo restores all previous per-section overrides and nudges.
  assert.ok(e.undo());
  assert.equal(text(e), before);
  assert.deepEqual(e.state, beforeState);

  // Redo re-applies cleanly.
  assert.ok(e.redo());
  assert.equal(e.state.mode, "split");
  assert.deepEqual(e.state.overrides, []);

  // applyAll("fit") switches every section to whole picture.
  assert.ok(e.applyAll("fit"));
  assert.ok(e.segments.every(s => s.layout === "fit"));
  assert.equal(e.applyAll("fit"), false);

  // applyAll("auto") returns to automatic speaker following cleanly, even when overrides exist in auto mode.
  assert.ok(e.applyAll("auto"));
  assert.equal(e.changed, false);
  assert.equal(e.applyAll("auto"), false);
  assert.ok(e.setLayout(2, "fit"));
  assert.ok(e.applyAll("auto"));
  assert.deepEqual(e.state.overrides, []);
  assert.equal(e.at(2).layout, "single");
});
test("applyAll finishes any in-progress drag first", () => {
  const e = ed();
  assert.ok(e.startDrag(2));
  assert.ok(e.drag(0.15));
  const afterDrag = text(e);
  assert.ok(e.applyAll("fit"));
  assert.ok(e.segments.every(s => s.layout === "fit"));
  assert.ok(e.undo());
  assert.equal(text(e), afterDrag);
});
test("a video that is already vertical has nothing to edit", () => {
  const e = createEdits({ ...two(), width: 1080, height: 1920 });
  assert.deepEqual([e.pickFace(2, "B"), e.setLayout(2, "fit"), e.nudge(2, 0.1), e.changed], [false, false, false, false]);
});
test("saved work comes back, and damaged work starts fresh", () => {
  const a = two(), e = createEdits(a);
  e.pickFace(2, "B");
  e.setLayout(8, "fit");
  const f = createEdits(a, e.save());
  assert.equal(text(f), text(e));
  assert.equal(f.version, e.version);
  assert.equal(text(createEdits(a, JSON.parse(e.save()))), text(e));
  const bad = ["{oops", "null", '{"v":2}', { v: 1, mode: "wide", overrides: [] }, { v: 1, mode: "auto" },
    ...[null, { from: 3, to: 1, layout: "fit" }, { from: 1, to: 3, offsetX: "0.1" }].map(o => ({ v: 1, mode: "auto", overrides: [o] }))];
  for (const saved of bad) assert.equal(createEdits(a, saved).changed, false, JSON.stringify(saved));
});
test("version changes with every edit and returns with undo", () => {
  const e = ed(), first = e.version, seen = new Set([first]);
  const edits = [() => e.nudge(2, 0.1), () => e.pickFace(8, "A"), () => e.setMode("fit"), () => e.setLayout(2, "split"), () => e.setAutoSplit(false)];
  for (const edit of edits) { assert.ok(edit()); assert.ok(!seen.has(e.version)); seen.add(e.version); }
  assert.equal(typeof e.version, "string");
  for (const _ of edits) assert.ok(e.undo());
  assert.equal(e.version, first);
  assert.equal(ed().version, first);
});
test("a plan function can stand in for the analysis", () => {
  const states = [], analysis = two(), e = createEdits(state => { states.push(state); return planVideo(analysis, state); });
  assert.deepEqual(states, [START]);
  assert.ok(e.pickFace(2, "B"));
  assert.equal(states.at(-1), e.state);
  assert.equal(e.plan.segments, e.segments);
  assert.ok(Object.isFrozen(e.state) && Object.isFrozen(e.state.overrides) && Object.isFrozen(e.state.overrides[0]));
});
test("painted ranges split, merge, clear and never overlap", () => {
  const fit = { from: 2, to: 6, layout: "fit" };
  assert.deepEqual(paint([fit], 4, 8, { offsetX: 0.1 }), [{ from: 2, to: 4, layout: "fit" }, { from: 4, to: 6, layout: "fit", offsetX: 0.1 }, { from: 6, to: 8, offsetX: 0.1 }]);
  assert.deepEqual(paint([fit], 3, 4, { layout: null }), [{ from: 2, to: 3, layout: "fit" }, { from: 4, to: 6, layout: "fit" }]);
  assert.deepEqual(paint([fit], 6, 9, { layout: "fit" }), [{ from: 2, to: 9, layout: "fit" }]);
  assert.deepEqual(paint([fit, { from: 8, to: 9, layout: "split" }], 0, 10, { layout: "fit" }), [{ from: 0, to: 10, layout: "fit" }]);
  assert.deepEqual(paint([fit], 0, 1, { offsetX: 0 }), [fit]);
});
test("90 random edits, all undone, all redone", () => {
  const analysis = two(), e = createEdits(analysis), first = e.version, pick = list => list[Math.floor(rnd() * list.length)];
  for (let i = 0; i < 90; i++) {
    const t = rnd() * 20, r = rnd();
    if (r < 0.3) e.pickFace(t, pick(["A", "B"]));
    else if (r < 0.55) e.setLayout(t, pick(["auto", "split", "fit", "follow"]));
    else if (r < 0.65) e.setMode(pick(["auto", "split", "fit"]));
    else if (r < 0.8) e.nudge(t, pick([-0.1, 0, 0.1]), pick([0, 1]));
    else { e.startDrag(t); e.drag(rnd() - 0.5); e.endDrag(); }
    sound(e);
    assert.equal(text(e), JSON.stringify(planVideo(analysis, e.state).segments), "the plan on screen is the one the state describes");
    e.state.overrides.forEach((o, j, all) => { if (j) assert.ok(o.from >= all[j - 1].to - K.EPS); });
  }
  const last = e.version;
  let steps = 0;
  while (e.undo()) steps++;
  assert.ok(steps > 40);
  assert.equal(e.version, first);
  while (e.redo());
  assert.equal(e.version, last);
});

// ---------- sections with a flash or a fade inside ----------
// A and B in turn, a 0.28 s flash of F, then C, then 0.44 s with nobody.
const flashed = () => video([[0, 20], [20, 20.28], [20.28, 25], [25, 25.44]],
  [...two().tracks, track("F", 1, [20, 20.28], 1500), track("C", 2, [20.28, 25], 900, [[20.28, 25]])], 25.44);
const shot = (e, t) => { const { layout, views } = cameraAt(e.plan, t); return JSON.stringify([layout, views]); };
const range = e => e.segments.map(s => [s.start, s.end]);

test("every edit stops before the flash, and the flash stays as it was", () => {
  const e = createEdits(flashed()), flash = shot(e, 20.1), before = text(e), sections = range(e), last = 18;
  assert.equal(e.segments.length, 4);
  const edits = [() => e.nudge(last, 0.1), () => e.pickFace(last, "B"), () => e.setLayout(last, "split"), () => e.setLayout(last, "follow"),
    () => { e.startDrag(last); e.drag(0.2); e.endDrag(); return true; }];
  for (const edit of edits) {
    assert.ok(edit());
    sound(e, 25.44);
    assert.equal(e.state.overrides.at(-1).to, 20, "the choice covers the section's own picture only");
    assert.equal(shot(e, 20.1), flash);
    assert.equal(cameraAt(e.plan, 20.1).segment, e.at(last));
    assert.ok(e.segments.every(s => s.end - s.start >= K.FLASH), "no short section comes back");
  }
  while (e.undo());
  assert.equal(text(e), before);
  while (e.redo());
  assert.equal(shot(e, 20.1), flash);
  assert.ok(e.reset());
  assert.deepEqual([text(e), range(e)], [before, sections]);
});
test("an edit in a section that opens with a flash starts after the flash", () => {
  const e = createEdits(video([[0, 0.08], [0.08, 6]], [track("F", 0, [0, 0.08], 500), track("A", 1, [0.08, 6], 700, [[0.08, 6]]), track("B", 1, [0.08, 6], 1400)], 6));
  const flash = shot(e, 0.04);
  assert.equal(e.segments.length, 1);
  assert.ok(e.pickFace(3, "B"));
  assert.deepEqual([e.segments.length, e.state.overrides[0].from, e.at(0).targets], [1, 0.08, ["B"]]);
  assert.ok(e.nudge(3, 0.1) && e.nudge(3, 0.1));
  assert.ok(Math.abs(e.state.overrides[0].offsetX - 0.2) < 1e-9, "a second nudge adds to the first");
  assert.equal(shot(e, 0.04), flash);
});
test("an edit made while the flash is on screen goes to its section", () => {
  const a = flashed(), during = createEdits(a), before = createEdits(a);
  for (const [name, ...args] of [["nudge", 0.1], ["pickFace", "B"], ["setLayout", "fit"], ["setLayout", "auto"]]) {
    assert.equal(during[name](20.1, ...args), before[name](18, ...args), name);
    assert.equal(during.version, before.version, name);
  }
  assert.equal(during.pickFace(20.1, "F"), false, "someone from the flash is not in the section");
});
test("the whole picture covers the flash too, and automatic brings its framing back", () => {
  const e = createEdits(flashed()), flash = shot(e, 20.1);
  assert.ok(e.setLayout(18, "fit"));
  assert.equal(cameraAt(e.plan, 20.1).layout, "fit");
  assert.ok(e.setLayout(18, "auto"));
  assert.equal(shot(e, 20.1), flash);
  assert.equal(e.changed, false);
});
test("applyAll with a flash and a fade is one step there and back", () => {
  const e = createEdits(flashed()), before = text(e);
  e.nudge(18, 0.1);
  const nudged = text(e);
  for (const mode of ["fit", "split", "auto"]) {
    assert.ok(e.applyAll(mode));
    assert.ok(e.segments.every(s => s.end - s.start >= K.FLASH));
    sound(e, 25.44);
    if (mode === "auto") assert.equal(text(e), before);
    assert.ok(e.undo());
    assert.equal(text(e), nudged);
  }
});
test("a fade follows the edits of the scene before it", () => {
  const e = createEdits(flashed());
  assert.deepEqual([e.at(25.2), e.segments.at(-1).own, e.segments.at(-1).end], [e.segments.at(-1), 25, 25.44]);
  assert.ok(e.nudge(22, 0.2));
  assert.equal(shot(e, 25.3), shot(e, 22));
  assert.ok(e.setLayout(22, "fit"));
  assert.equal(shot(e, 25.3), shot(e, 22));
  assert.equal(e.segments.length, 4);
});
test("saved work with a flash comes back, also when the flash was framed before it joined", () => {
  const a = flashed(), e = createEdits(a);
  e.nudge(18, 0.1);
  assert.equal(text(createEdits(a, e.save())), text(e));
  const old = createEdits(a, { v: 1, mode: "auto", autoSplit: true, overrides: [{ from: 20, to: 20.28, layout: "fit" }] });
  assert.equal(old.segments.length, 5);
  assert.equal(cameraAt(old.plan, 20.1).layout, "fit");
  assert.ok(old.setLayout(20.1, "auto"));
  assert.deepEqual([old.changed, old.segments.length], [false, 4]);
});
test("an agent's scene choices match the same edits by hand, byte for byte", () => {
  const a = flashed(), base = planVideo(a);
  const cases = [
    [{ scene: 3, speaker: "right" }, (e, t) => e.pickFace(t, "B")], [{ scene: 3, speaker: "B" }, (e, t) => e.pickFace(t, "B")],
    [{ scene: 3, layout: "fit" }, (e, t) => e.setLayout(t, "fit")], [{ scene: 3, layout: "split" }, (e, t) => e.setLayout(t, "split")],
    [{ scene: 3, offsetX: 0.1 }, (e, t) => e.nudge(t, 0.1)], [{ scene: 4, offsetX: -0.1 }, (e, t) => e.nudge(t, -0.1)], [{ scene: 4, layout: "fit" }, (e, t) => e.setLayout(t, "fit")],
  ];
  for (const [override, edit] of cases) {
    const e = createEdits(a), overrides = resolveOverrides(a, { overrides: [override] }), name = JSON.stringify(override);
    assert.ok(edit(e, base.segments[override.scene - 1].start + 1), name);
    assert.equal(JSON.stringify(overrides), JSON.stringify(e.state.overrides), name);
    assert.equal(JSON.stringify(planVideo(a, { overrides }).segments), text(e), name);
    assert.equal(JSON.stringify(buildScenes(a, planVideo(a, { overrides }))), JSON.stringify(buildScenes(a, e.plan)), name);
  }
});
test("scenes are listed as sections, without gaps, and every side listed can be named", () => {
  const a = flashed(), { scenes, plan } = planForAgent(a);
  assert.deepEqual(scenes.map(s => [s.scene, s.end]), plan.segments.map((s, i) => [i + 1, Number(s.end.toFixed(3))]));
  scenes.forEach((s, i) => { if (i) assert.equal(s.start, scenes[i - 1].end); });
  assert.deepEqual(scenes.map(s => s.people.map(p => p.id).join()), ["A,B", "A,B", "A,B", "C"], "nobody from the flash");
  assert.equal(describeScenes, buildScenes);
  for (const { scene, people } of scenes) for (const { id, side } of people) for (const speaker of [id, side]) {
    const [o, ...more] = resolveOverrides(a, { overrides: [{ scene, speaker }] });
    assert.deepEqual([o.targetTrackId, o.from, o.to, more.length], [id, plan.segments[scene - 1].start, plan.segments[scene - 1].own ?? plan.segments[scene - 1].end, 0]);
  }
  // By time, an agent can still reach the flash itself.
  const own = planForAgent(a, { overrides: [{ start: 20, end: 20.28, speaker: "F", offsetX: 0.1 }] });
  assert.deepEqual(own.scenes.filter(s => s.edited).map(s => [s.start, s.end, s.people.map(p => p.id).join()]), [[20, 20.28, "F"]]);
});
test("30 minutes and 240 sections: 120 random edits, all undone, all redone", () => {
  const shots = [], tracks = [], flashes = [];
  let at = 0;
  const add = (len, people) => { const id = shots.length, end = Math.round((at + len) * 1000) / 1000; shots.push([at, end]); for (const [name, x] of people) tracks.push(track(name + id, id, [at, end], x, [[at, end]])); at = end; return id; };
  for (let i = 0; i < 240; i++) {
    add(7.2, i % 2 ? [["A", 500 + i % 7 * 100]] : [["A", 560], ["B", 1360]]);
    if (i % 4 === 0) flashes.push([at + 0.12, "F" + add(0.24, [["F", 1500]])]);
  }
  add(0.4, []);
  const T = at, analysis = video(shots, tracks, T), e = createEdits(analysis), first = e.version, before = text(e), pick = list => list[Math.floor(rnd() * list.length)];
  assert.ok(T > 1700 && T <= 1800, `${T} s`);
  assert.equal(e.segments.length, 240);
  for (let i = 0; i < 120; i++) {
    const t = rnd() < 0.3 ? pick(flashes)[0] : rnd() * T, r = rnd(), s = e.at(t), id = pick(["A", "B"]) + s.shot;
    if (r < 0.3) e.pickFace(t, id);
    else if (r < 0.6) e.setLayout(t, pick(["auto", "split", "fit", "follow"]));
    else if (r < 0.65) e.setMode(pick(["auto", "split", "fit"]));
    else if (r < 0.85) e.nudge(t, pick([-0.1, 0, 0.1]), pick([0, 1]));
    else { e.startDrag(t); e.drag(rnd() - 0.5); e.endDrag(); }
    assert.equal(e.segments.length, 240, "sections keep their numbers");
    e.segments.forEach((q, j, all) => { assert.ok(q.end - q.start >= K.FLASH); if (j) assert.equal(q.start, all[j - 1].end); });
    for (const [mid, who] of flashes) { const { segment, shown } = cameraAt(e.plan, mid); assert.ok(shown === segment ? segment.layout === "fit" : shown.layout === "fit" || shown.targets[0] === who); }
  }
  assert.equal(text(e), JSON.stringify(planVideo(analysis, e.state).segments));
  const last = e.version;
  while (e.undo());
  assert.deepEqual([e.version, text(e) === before], [first, true]);
  while (e.redo());
  assert.equal(e.version, last);
});
