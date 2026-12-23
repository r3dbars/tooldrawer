// Rounds an analysis to what a saved copy keeps: a millionth of a second, a tenth of
// a pixel and a ten-thousandth of a score. The panel and the command both plan from these
// numbers, fresh or saved. The same detections then give the same crop. The page
// owns the only copy, so it changes in place.
const TIME = 1e6, PLACE = 10, SCORE = 1e4;
const round = (value, unit) => Number.isFinite(value) ? Math.round(value * unit) / unit + 0 : null; // + 0 turns -0 into 0.
export function settle(analysis) {
  const { audio } = analysis;
  if (audio) {
    delete audio.rms; // Nothing reads it.
    if (audio.vad) audio.vad = Array.from(audio.vad, value => round(value, SCORE));
  }
  for (const { frames } of analysis.tracks) for (const frame of frames) {
    frame.t = round(frame.t, TIME);
    for (const place of [frame.faceBox, frame.personBox, ...frame.eyes ?? []]) {
      for (const key in place) if (typeof place[key] === "number") place[key] = round(place[key], PLACE);
    }
    if (frame.asdScore != null) frame.asdScore = round(frame.asdScore, SCORE);
  }
  // Without sound there was nothing to check, which is not the same as a check that failed.
  if (analysis.hasAudio === false) analysis.speakerChecked = null;
  return analysis;
}
