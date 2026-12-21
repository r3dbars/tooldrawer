// Shared with packages/tooldrawer (scripts/sync-cli-shared.mjs), so every
// surface hands the recognizer the same chunks. speechCuts is also serialized
// into the bench page: keep it self-contained.

// Cut near pauses so the recognizer rarely gets half a word. Keep at least
// two seconds for the final segment and prefer the latest equally quiet gap.
// Chunks run to 25 seconds by default and end within the last 4 (or the last
// half of a chunk under 8 seconds).
export function speechCuts(pcm, rate, seconds = 25) {
  const cuts = [0];
  const most = Math.round(seconds * rate), least = most - Math.round(Math.min(4, seconds / 2) * rate);
  let start = 0;
  while (pcm.length - start > most) {
    const limit = Math.min(start + most, pcm.length - 2 * rate);
    let best = Infinity;
    let cut = limit;
    for (let at = limit; at >= start + least; at -= rate / 50) {
      let energy = 0;
      for (let j = at - rate * .08; j < at + rate * .08; j += 4) {
        energy += pcm[j] * pcm[j];
      }
      if (energy < best) {
        best = energy;
        cut = at;
      }
    }
    cuts.push(cut);
    start = cut;
  }
  if (pcm.length) cuts.push(pcm.length);
  return cuts;
}
