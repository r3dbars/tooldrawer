// Reframe Video draws a dark horizontal rule between stacked panels. Look
// for a sustained, nearly uniform rule with picture above and below it.
// 10 grayscale samples per second, 8 rows by 64 columns at the center.
export function splitScenes(samples, duration) {
  const scenes = [];
  let first = -1, last = -1;
  const close = () => {
    if (last - first >= 2) scenes.push({ layout: "split", start: first / 10, end: Math.min(duration, (last + 1) / 10) });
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
  return scenes;
}
