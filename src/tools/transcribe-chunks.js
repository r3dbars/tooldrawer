// Cut near pauses so the recognizer rarely gets half a word. Keep at least
// two seconds for the final segment and prefer the latest equally quiet gap.
export function speechCuts(pcm, rate) {
  const cuts = [0];
  let start = 0;
  while (pcm.length - start > 25 * rate) {
    const limit = Math.min(start + 25 * rate, pcm.length - 2 * rate);
    let best = Infinity;
    let cut = limit;
    for (let at = limit; at >= start + 21 * rate; at -= rate / 50) {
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
