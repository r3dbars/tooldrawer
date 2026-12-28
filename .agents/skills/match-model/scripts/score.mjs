// Judges a model's outputs against the original model's saved answers.
import { viewOf } from "./runner.js";

// Relative error is rms(difference) / rms(original). A healthy 32-bit copy is near 1e-6 on
// either backend. The allowance is wide enough for a card's own rounding and far below what
// a wrong layer gives.
export const LIMITS = Object.freeze({ exact: 1e-3 });

const numbers = t => viewOf(t.dtype, t.buffer);

export function distance(got, want) {
  if (got.dims.join() !== want.dims.join()) return { relative: Infinity, largest: Infinity, why: `shape ${got.dims} instead of ${want.dims}` };
  const a = numbers(got), b = numbers(want);
  let error = 0, scale = 0, largest = 0, bad = 0, zero = true;
  for (let i = 0; i < b.length; i++) {
    const x = Number(a[i]), y = Number(b[i]);
    if (!Number.isFinite(x)) { bad++; continue; }
    if (x !== 0) zero = false;
    error += (x - y) ** 2;
    scale += y * y;
    largest = Math.max(largest, Math.abs(x - y));
  }
  if (bad) return { relative: Infinity, largest: Infinity, why: `${bad} values are not numbers` };
  return { relative: b.length ? Math.sqrt(error / Math.max(scale, 1e-24)) : 0, largest, ...(zero && scale > 0 && { why: "all zeros" }) };
}

/** One backend's report against the originals. `scorer` judges a changed-weights copy by its task. */
export function judge(report, cases, { limit = LIMITS.exact, scorer } = {}) {
  if (report.error) return { pass: false, reason: report.error, cases: [] };
  const rows = [];
  for (const run of report.runs) {
    const original = cases.find(c => c.name === run.case);
    for (const [name, want] of Object.entries(original.outputs)) {
      const got = run.outputs[name];
      rows.push({ case: run.case, split: original.split, output: name, ms: Math.round(run.ms * 10) / 10,
        ...(got ? distance(got, want) : { relative: Infinity, largest: Infinity, why: "output missing" }) });
    }
  }
  if (!rows.length) return { pass: false, reason: "nothing ran", cases: [] };
  // A comparison that accepts another case's answer would accept anything.
  const control = cases.some((a, i) => cases.slice(i + 1).some(b => Object.keys(a.outputs).some(name =>
    a.outputs[name].dims.join() === b.outputs[name]?.dims.join() && distance(b.outputs[name], a.outputs[name]).relative > limit)));
  const unsteady = report.runs.some(run => run.turn > 0 && Object.entries(run.outputs).some(([name, t]) =>
    distance(t, report.runs.find(r => r.case === run.case && !r.turn).outputs[name]).relative > limit / 10));
  const worst = rows.reduce((a, b) => (b.relative > a.relative ? b : a));
  const result = { worst: { case: worst.case, output: worst.output, relative: worst.relative, largest: worst.largest, ...(worst.why && { why: worst.why }) }, cases: rows };
  if (!control) return { ...result, pass: false, reason: "the cases are too alike: another case's answer would pass" };
  if (unsteady) return { ...result, pass: false, reason: "two runs of one input differ" };
  if (rows.some(r => !Number.isFinite(r.relative) || r.why)) return { ...result, pass: false, reason: worst.why ?? rows.find(r => r.why).why };
  if (scorer) {
    const task = cases.map(c => ({ case: c.name, split: c.split, ...scorer({ name: c.name,
      got: values(report.runs.find(r => r.case === c.name).outputs), want: values(c.outputs) }) }));
    // The scorer must also turn away another case's answer.
    const strict = cases.some((a, i) => cases.some((b, j) => i !== j && sameShape(a, b) && !scorer({ name: a.name, got: values(b.outputs), want: values(a.outputs) }).pass));
    if (!strict) return { ...result, task, pass: false, reason: "the task scorer accepts another case's answer" };
    const missed = task.find(t => t.pass !== true);
    return { ...result, task, pass: !missed, ...(missed && { reason: "the task scorer rejects " + missed.case }) };
  }
  return { ...result, pass: worst.relative <= limit, ...(worst.relative > limit && { reason: "numbers differ from the original" }) };
}

const values = outputs => Object.fromEntries(Object.entries(outputs).map(([name, t]) => [name, { dims: t.dims, data: numbers(t) }]));
const sameShape = (a, b) => Object.keys(a.outputs).every(name => a.outputs[name].dims.join() === b.outputs[name]?.dims.join());

/** What to ship, and what this run did not prove. */
export function verdict({ cpu, gpu, host, software, wholeOnCard, changedWeights, scored }) {
  const gaps = [];
  if (host !== "chrome") gaps.push("Not run in a browser. Run it in Chrome on a computer.");
  if (gpu?.pass && software) gaps.push("The graphics card was imitated by the processor. Run it on a real one.");
  if (!gpu) gaps.push("WebGPU was not tried.");
  if (changedWeights && !scored) gaps.push("The weights changed and no task scorer judged the result.");
  gaps.push("No physical phone.");
  if (!cpu?.pass) return { verdict: "blocked", desktop: null, phone: null, gaps };
  // A card that fails is a slower tool, not a failed model. Phones stay on the processor.
  const desktop = gpu?.pass && wholeOnCard ? "webgpu" : "wasm";
  return { verdict: gaps.length > 1 ? "review" : "pass", desktop, phone: "wasm", gaps };
}

/** The first layer, in graph order, where the card leaves the processor. */
export function firstWrong(cpu, gpu, order, limit = LIMITS.exact) {
  const layers = order.map(name => ({ layer: name, ...distance(gpu.outputs[name], cpu.outputs[name]) }));
  const at = layers.findIndex(l => l.relative > limit);
  return { first: layers[at]?.layer ?? null, lastGood: at > 0 ? layers[at - 1].layer : null, layers };
}
