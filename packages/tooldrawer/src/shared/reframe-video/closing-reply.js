// A clip can end before a reply earns a solo cut. Keep both faces only if
// speech restarts after a pause and the other face takes a late lead.
export function closingReply(host, guest, vad, vadEnd, hostVoice, K) {
  const n = vad.length, at = s => Math.round(s / K.DT);
  // smoothScore leaves half a kernel unscored at each edge. Count only
  // observed speech, never the hang time or a carried face.
  const end = n - (K.GAUSS.length >> 1);
  // Ordinary turns can hold the last VAD value past the audio. A new
  // split needs measured bins through end - 1, not the unscored tail.
  if (end < at(K.T_MIN_HOLD) || vadEnd < end) return null;
  for (let i = 1; i <= at(K.T_LOOKBACK); i++) {
    const k = end - i;
    if (!(vad[k] >= K.VAD_ON && guest[k] >= K.BOTH && host[k] >= K.ON)) return null;
    if (i <= at(K.T_SEEN) && guest[k] <= host[k]) return null;
    if (i <= at(K.T_LEAK) && guest[k] - host[k] < K.DELTA / 2) return null;
  }

  // Follow the reply back across gaps between syllables.
  let start = end - at(K.T_LOOKBACK);
  for (let k = start - 1; k >= 0 && start - k - 1 <= at(K.VAD_HANG); k--) {
    if (vad[k] >= K.VAD_ON) start = k;
    if (n - start > at(K.T_MIN_HOLD)) return null;
  }
  const from = start - at(K.T_LEAD_IN);
  if (from < at(K.T_MIN_HOLD) || n - from < at(K.T_TAIL)) return null;
  if (!(host[start] >= K.BOTH && guest[start] >= K.OFF)) return null;
  // The lead must change after speech resumes. A silent reaction or a
  // voice match to the original speaker makes the handoff ambiguous.
  if (!(host[start - 1] > guest[start - 1] && host[start] > guest[start])) return null;
  if (hostVoice?.includes(1, start)) return null;

  // Require a clear solo speaker before the pause. An isolated voice
  // detection inside the pause cannot establish who was speaking.
  const earliest = Math.max(0, start - at(K.T_MIN_HOLD));
  let voiced = 0;
  for (let k = start - 1; k >= earliest; k--) {
    voiced = vad[k] >= K.VAD_ON ? voiced + 1 : 0;
    if (voiced < at(K.T_LEAK)) continue;
    for (let i = k; i < k + voiced; i++) {
      if (!(host[i] >= K.BOTH && guest[i] < K.ON)) return null;
    }
    return { a: 0, b: 1, from, to: n, why: "reply" };
  }
  return null;
}
