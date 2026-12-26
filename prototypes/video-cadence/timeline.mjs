// Plan 2x playback cadence without changing speed. Inputs are presentation-order
// integer ticks. Only metadata lives here, so a renderer needs two pictures at once.
// A cut starts on its first new picture. Protect both edges of a mixed fade too.
export function doubleCadence({ timescale, frames, transitions = [] }) {
  if (!Number.isSafeInteger(timescale) || timescale <= 0 || !Number.isSafeInteger(timescale * 2))
    throw new RangeError("Expected a positive integer timescale that can be doubled.");
  if (!frames.length) throw new RangeError("Expected at least one frame.");

  const hold = new Set([frames.length - 1]);
  for (const { kind, start, end } of transitions) {
    if (!["cut", "fade"].includes(kind) || !Number.isInteger(start) || !Number.isInteger(end)
        || start < 0 || end < start || end >= frames.length || (kind === "cut" && start !== end))
      throw new RangeError("Invalid shot transition.");
    if (start > 0) hold.add(start - 1);
    if (kind === "fade") for (let i = start; i <= end; i++) hold.add(i);
  }

  const output = [];
  let next = frames[0].pts;
  for (const [i, { pts, duration }] of frames.entries()) {
    if (!Number.isSafeInteger(pts) || pts < 0 || pts !== next || !Number.isSafeInteger(duration)
        || duration <= 0 || !Number.isSafeInteger(2 * (pts + duration)))
      throw new RangeError(`Invalid or noncontiguous display interval at frame ${i}.`);
    // Doubling the clock makes odd durations divisible without rounding or drift.
    output.push({ pts: 2 * pts, duration, from: i, kind: "source" });
    const second = { pts: 2 * pts + duration, duration, from: i };
    output.push(hold.has(i) ? { ...second, kind: "hold" } : { ...second, kind: "midpoint", to: i + 1 });
    next = pts + duration;
  }
  return { timescale: 2 * timescale, frames: output };
}
