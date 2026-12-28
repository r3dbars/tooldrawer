import { classifyError } from "../telemetry/vocab.js";
import { speechCuts } from "./speech-cuts.js";
export { speechCuts, speechSpan } from "./speech-cuts.js";

// speechCuts for a whole recording, found a window at a time so an hour of
// audio never holds up the page. With `open`, pcm is only the beginning of a
// recording: stop at the last cut that no later audio can move.
export async function cutsInSteps(pcm, rate, pause, open = false) {
  const cuts = [0], window = 27 * rate;
  for (let at = 0; at < pcm.length; cuts.push(at)) {
    if (open && at + window > pcm.length) break;
    if (cuts.length % 32 === 0) await pause();
    at += speechCuts(pcm.subarray(at, at + window), rate)[1];
  }
  return cuts;
}

// Whether two decodes of a recording agree up to a cut.
export async function sameSamples(a, b, end, pause) {
  for (let i = 0; i < end; i++) {
    if (a[i] !== b[i]) return false;
    if (i % 2 ** 23 === 2 ** 23 - 1) await pause();
  }
  return true;
}

// First words wait for the first recognition run. A long opening chunk can
// preview its first seconds as a draft: end the preview at the quietest point
// between 4 and 8 seconds. Returns 0 when the chunk is too short to preview.
export function firstCut(pcm, rate, end) {
  if (!(end >= 12 * rate)) return 0;
  let best = Infinity;
  let cut = 0;
  for (let at = 8 * rate; at >= 4 * rate; at -= rate / 50) {
    let energy = 0;
    for (let j = at - rate * .15; j < at + rate * .15; j += 4) {
      energy += pcm[j] * pcm[j];
    }
    if (energy < best) {
      best = energy;
      cut = at;
    }
  }
  return cut;
}

// Telemetry helpers. They only map an error to fixed labels; nothing here
// reads audio, text or file names.
// A browser that cannot decode the audio says so in many ways. Keep the
// original name, status and message. Keep specific codes for a partial copy
// or an empty track, and group other decoder errors by format or decoding.
export function decodeFailure(err) {
  const code = classifyError(err);
  return {
    name: err?.name,
    message: typeof err === "string" ? err : err?.message,
    status: err?.status,
    code: code === "truncated" || code === "empty_input" ? code
      : code === "unsupported_format" || code === "not_supported" ? "unsupported_format" : "decode_failed",
  };
}
