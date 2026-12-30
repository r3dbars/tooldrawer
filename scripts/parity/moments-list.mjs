// Reads the list Find Video Moments saves on a page: one row a moment, times in seconds.
import { adaptiveFps, formatChapters, sampleTimestamps } from "../../src/tools/find-moments/core.js";

export function momentsFromList(csv) {
  const [names, ...rows] = String(csv).trim().split("\n").map(line => line.split(","));
  if (names.join() !== "rank,start,end,peak_sec,score,confidence,reason") throw Error("not a list of moments");
  return rows.map(([rank, start, end, peakSec, score, confidence, reason]) =>
    ({ rank: +rank, start: +start, end: +end, peakSec: +peakSec, score: +score, confidence, reason }));
}

/** The same report the command line saves, to compare the two. Only the moments come from the list. */
export function reportFromList(csv, durationSec) {
  const moments = momentsFromList(csv);
  return {
    tool: "find-moments", mode: "highlights", durationSec: Math.round(durationSec * 100) / 100,
    sampledFrames: sampleTimestamps(durationSec, adaptiveFps(durationSec)).length, moments,
    chapters: formatChapters(moments.map(m => ({ ...m, hitSec: m.peakSec }))),
  };
}
