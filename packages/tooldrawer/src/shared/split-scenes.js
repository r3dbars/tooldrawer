// Reframe Video draws a dark horizontal rule between stacked panels. Look
// for a sustained, nearly uniform rule with picture above and below it.
// 10 grayscale samples per second, 8 rows by 64 columns at the center.

// Keep scene clocks inside the video. Drop empty, inverted and out-of-bounds
// rows, and stop a later scene from starting inside the one before it.
export function clampScenes(scenes, duration) {
  if (!Number.isFinite(duration) || duration <= 0) return [];
  const rows = [];
  for (const scene of scenes ?? []) {
    if (!scene || !Number.isFinite(scene.start) || !Number.isFinite(scene.end)) continue;
    let start = scene.start, end = scene.end;
    if (start > end) [start, end] = [end, start];
    start = Math.max(0, start);
    end = Math.min(duration, end);
    if (!(end > start)) continue;
    rows.push({ ...scene, start, end });
  }
  rows.sort((a, b) => a.start - b.start || a.end - b.end);
  const out = [];
  for (const scene of rows) {
    let { start, end } = scene;
    const last = out.at(-1);
    if (last && start < last.end) start = last.end;
    if (!(end > start)) continue;
    out.push({ ...scene, start, end });
  }
  return out;
}

export function splitScenes(samples, duration) {
  const scenes = [];
  let first = -1, last = -1;
  const close = () => {
    if (last - first >= 2) scenes.push({ layout: "split", start: first / 10, end: (last + 1) / 10 });
    first = last = -1;
  };
  for (let n = 0; (n + 1) * 512 <= samples.length; n++) {
    let dark = 0, above = 0, below = 0;
    for (let x = 0; x < 64; x++) {
      const at = n * 512 + x;
      const mid = (samples[at + 192] + samples[at + 256]) / 2;
      if (mid < 26) dark++;
      above += Math.abs(samples[at] - mid);
      below += Math.abs(samples[at + 448] - mid);
    }
    if (dark >= 61 && above > 64 * 10 && below > 64 * 10) {
      if (first < 0) first = n;
      last = n;
    } else if (first >= 0 && (last - first < 2 || n - last >= 3)) close();
  }
  close();
  return clampScenes(scenes, duration);
}
