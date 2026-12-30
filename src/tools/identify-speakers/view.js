// Small pieces of the Identify Speakers view: labels, keys and transcript checks.
import { button, el } from "../controls.js";
import { transcriptAdvice } from "../studio-recovery.js";
import { reportError } from "../../ui/metrics.js";
import { check } from "../../ui/components/controls.js";
import { markReported } from "../../telemetry/reported.js";
import { drawerDiagnostic } from "../../telemetry/vocab.js";
import { SPEAKER_PALETTE, parseTranscript } from "./core.js";
import { formatDurationShort } from "./player.js";

export const SAMPLE_MARK = '<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" aria-hidden="true"><path class="is-mark-play" d="M6 5a2 2 0 0 1 3-1.73l12 7a2 2 0 0 1 0 3.46l-12 7A2 2 0 0 1 6 19Z"/><rect class="is-mark-stop" x="5" y="5" width="14" height="14" rx="2"/></svg>';

// The stylesheet draws each speaker's colour, one for light and one for dark.
export function speakerColor(color) {
  const at = SPEAKER_PALETTE.indexOf(color);
  return at < 0 ? color || "var(--mute)" : `var(--is-speaker-${at + 1})`;
}

// The length between the two times on screen, so 0:00 – 0:01 never says 2s.
export function shownLength({ start, end, durationSec }) {
  const whole = (sec) => Math.floor(sec + 1e-6);
  return formatDurationShort(whole(end) - whole(start) || Math.min(durationSec, 0.4));
}

export const MOST_SPEAKERS = SPEAKER_PALETTE.length;

export function exportKey(icon, label, onClick, primary) {
  const key = button("", onClick, primary);
  const mark = el("span", "is-key-mark");
  mark.innerHTML = icon + check;
  key.append(mark, el("span", "is-key-label", label));
  return key;
}

// Other programs often round the last line up past the end of the recording.
const OVERRUN = 0.5;
export const endInside = (segments, durationSec) => segments.map(s => s.end > durationSec ? { ...s, end: durationSec } : s);

// Why these transcript lines cannot play in a recording of this length, or "".
export function timingIssue(segments, durationSec) {
  for (const { start, end } of segments) {
    if (start >= durationSec || end > durationSec + OVERRUN) {
      return "These timestamps go past the end of this recording. Choose a matching transcript.";
    }
    if (!(end > start)) return "Each transcript line needs an end time after its start.";
  }
  return "";
}

export async function readTranscript(ctx, transcriptFile) {
  const { signal } = ctx;
  ctx.status("Reading transcript…");
  let bytes;
  try {
    bytes = await transcriptFile.arrayBuffer();
  } catch (err) {
    signal.throwIfAborted();
    reportError("input_read", drawerDiagnostic(err), { tool: ctx.tool?.id });
    throw markReported(err);
  }
  signal.throwIfAborted();
  try {
    return parseTranscript(bytes, transcriptFile.name);
  } catch (err) {
    signal.throwIfAborted();
    reportError(
      "input_decode",
      Object.assign(new Error("Could not parse transcript"), { name: err?.name || "Error", code: "bad_format" }),
      { tool: ctx.tool?.id },
    );
    // JSON parser messages can quote the person's transcript.
    throw markReported(Object.assign(new Error(transcriptAdvice(err?.message)), { code: "bad_format" }));
  }
}
